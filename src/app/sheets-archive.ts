import {get, ref, runTransaction, serverTimestamp, type Database} from 'firebase/database';
import {activityLabels, ratingMaximum, ratingUnit} from './activity-content';
import {activityQuestions, repliesToQuestion} from './activity-session';
import {findCourse} from './courses';
import {DriveError, DriveSession, type SheetTable} from './drive';
import {archiveIsCurrent, archiveLeaseDuration, readRoomRecords, readServerOffset, sheetArchivePath, type SheetArchive} from './rooms';

interface FolderReservation {
  fileId: string;
  account: string;
}

const timestamp = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Taipei', hourCycle: 'h23'
});

async function prepareFolder(db: Database, drive: DriveSession, account: string, projectId: string, key: string, name: string, parent?: string): Promise<string> {
  const entry = ref(db, 'classPulse/driveFolders/' + key);
  let folder = (await get(entry)).val() as FolderReservation | null;
  if (!folder) {
    const fileId = await drive.generateId();
    const reserved = await runTransaction(entry, current => current ? undefined : {fileId, account}, {applyLocally: false});
    folder = reserved.snapshot.val() as FolderReservation | null;
  }
  if (!folder) throw new Error('無法保留資料夾，請重新儲存。');
  if (folder.account !== account) throw new Error('請用原本授權這個資料夾的帳號繼續封存。');
  await drive.ensureFolder(folder.fileId, name, projectId, key, parent);
  return folder.fileId;
}

function formatTime(value?: number): string {
  return value === undefined ? '' : timestamp.format(value);
}

export function activityTables(source: Awaited<ReturnType<typeof readRoomRecords>>): SheetTable[] {
  const activities = Object.entries(source.published).sort((a, b) => a[1].openedAt - b[1].openedAt);
  if (!activities.length) return [];
  const agenda: SheetTable = {title: '活動題目', rows: [
    ['題序', '題型', '題目', '選項', '標準答案', '配分', '作答秒數', '發布時間（台北）', '停止時間（台北）', '回覆數', '表單', '最後重開時間（台北）']
  ]};
  const replies: SheetTable = {title: '活動回覆', rows: [
    ['題序', '顯示名稱', '重名識別碼', '回覆', '得分', '送出時間（台北）', 'Google 帳號（電子郵件）']
  ]};
  const members = new Map(source.members.map(member => [member.uid, member]));
  for (const [id, activity] of activities) {
    for (const item of activityQuestions(activity, id)) {
      const number = agenda.rows.length;
      const question = item.question;
      const settings = source.drafts[item.id]?.question;
      const responses = Object.entries(repliesToQuestion(source.replies[id] ?? {}, item.id));
      agenda.rows.push([
        number, activityLabels[question.kind], question.prompt,
        question.kind === 'rating' ? '1–' + ratingMaximum(question) + ' ' + ratingUnit(question)
          : Object.entries(question.options ?? {}).map(([key, label]) => key.toUpperCase() + '. ' + label).join('\n'),
        question.options?.[settings?.correct ?? ''] ?? '', settings?.points ?? '', activity.form?.seconds ?? question.seconds,
        formatTime(activity.openedAt), formatTime(activity.closedAt ?? source.state.endedAt), responses.length, activity.form?.title ?? '',
        formatTime(activity.resumedAt)
      ]);
      for (const [uid, response] of responses) {
        const member = members.get(uid);
        const selected = question.options?.[response.value];
        const value = question.kind === 'rating' && selected ? Number(selected) : selected ?? (question.kind === 'checkin' ? '已簽到' : response.value);
        const score = question.kind === 'quiz' && settings ? (response.value === settings.correct ? settings.points ?? 0 : 0) : '';
        replies.rows.push([number, member?.label ?? '', member?.displayCode ?? '', value, score, formatTime(response.receivedAt), member?.email ?? '']);
      }
    }
  }
  return [agenda, replies];
}

export async function saveRoomSpreadsheet(db: Database, drive: DriveSession, projectId: string, roomId: string): Promise<string> {
  const account = drive.account;
  if (!account) throw new Error('請先授權 Google Drive。');
  const source = await readRoomRecords(db, roomId);
  const endedAt = source.state.endedAt;
  if (endedAt === undefined) throw new Error('房間缺少結束時間，請重新整理再試。');
  const entry = ref(db, sheetArchivePath(roomId));
  const offset = await readServerOffset(db);
  const leaseId = crypto.randomUUID();
  const lease = {id: leaseId, startedAt: serverTimestamp(), endedAt};
  const claim = await runTransaction(entry, (current: SheetArchive | null) => {
    if (current && (current.account !== account || archiveIsCurrent(current, source.state))) return;
    if (current?.lease && current.lease.startedAt > Date.now() + offset - archiveLeaseDuration) return;
    return {...current, account, lease};
  }, {applyLocally: false});
  const archive = claim.snapshot.val() as SheetArchive | null;
  if (archive && archive.account !== account) throw new Error('請用原本授權此場次的帳號繼續封存。');
  if (archive?.fileId && archiveIsCurrent(archive, source.state)) return archive.fileId;
  if (!claim.committed || !archive) throw new Error('這個房間正在封存或核對前次結果。請稍後再試。');

  const updateLease = async (changes: {fileId?: string; savedAt?: object; savedEndedAt?: number; lease?: object | null}) => {
    const result = await runTransaction(entry, (current: SheetArchive | null) => {
      if (current?.lease?.id === leaseId && current.lease.endedAt === endedAt) return {...current, ...changes};
      return;
    }, {applyLocally: false});
    if (!result.committed) throw new Error('這次封存已逾時，請重新儲存。');
  };
  const verifyLease = async () => {
    if (drive.account !== account) throw new Error('請重新確認原 Google Drive 帳號的授權。');
    await updateLease({lease});
  };

  let release = true;
  try {
    const course = source.room.courseId ? await findCourse(db, source.room.courseId) : null;
    const courseName = course?.name ?? '未分類';
    let fileId = archive.fileId;
    if (!fileId) {
      fileId = await drive.findRoomSheet(projectId, roomId);
      if (!fileId) {
        const root = await prepareFolder(db, drive, account, projectId, 'root', '活動互動紀錄');
        const folderKey = course && source.room.courseId ? source.room.courseId : 'uncategorized';
        const folder = await prepareFolder(db, drive, account, projectId, folderKey, courseName, root);
        await verifyLease();
        // Drive assigns spreadsheet IDs. Leave the lease in place after an ambiguous creation response.
        release = false;
        try {
          fileId = await drive.createRoomSheet(folder, projectId, roomId, source.room.title);
        } catch (reason) {
          if (reason instanceof DriveError && reason.status >= 400 && reason.status < 500 && reason.status !== 408) {
            release = true;
          }
          throw reason;
        }
      }
      await updateLease({fileId});
      release = true;
    }

    await drive.writeRoomSheet(fileId, roomId, [
      ['欄位', '內容'],
      ['課程', courseName],
      ['房間', source.room.title],
      ['房間 ID', roomId],
      ['加入方式', source.room.mode === 'visitor' ? '匿名訪客' : 'Google 記名'],
      ['建立時間（台北）', formatTime(source.room.createdAt)],
      ['開始時間（台北）', formatTime(source.state.startedAt)],
      ['結束時間（台北）', formatTime(endedAt)],
      ['參與人數', source.participants.length],
      ['最近續開時間（台北）', formatTime(source.state.resumedAt)]
    ], [
      ['顯示名稱', '重名識別碼', '電子郵件', '加入時間（台北）'],
      ...source.participants.map(member => [member.label, member.displayCode ?? '', member.email ?? '', formatTime(member.joinedAt)])
    ], activityTables(source), {endedAt, verifyLease});
    await updateLease({savedAt: serverTimestamp(), savedEndedAt: endedAt, lease: null});
    release = false;
    return fileId;
  } finally {
    if (release) await updateLease({lease: null}).catch(() => undefined);
  }
}
