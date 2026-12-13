import {answerText, grade, keyText} from './question-formats';
import {get, onValue, ref, runTransaction, serverTimestamp, type Database} from 'firebase/database';
import {activityLabels, ratingMaximum, ratingUnit} from './activity-content';
import {activityQuestions, repliesToQuestion, replyDetails} from './activity-session';
import {prepareCourseFolder} from './drive-folders';
import {findCourse} from './courses';
import {DriveError, DriveSession, type SheetTable} from './drive';
import {roomReport, speedStandings} from './room-report';
import {analyticsTables} from './report-export';
import {archiveIsCurrent, archiveLeaseDuration, readRoomRecords, readServerOffset, sheetArchivePath, type SheetArchive} from './rooms';
import {quizMaximum, speedQuizPoints} from './speed-quiz';

const timestamp = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Taipei', hourCycle: 'h23'
});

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
  const extras: SheetTable = {title: '作答補充', rows: [['題序','顯示名稱','重名識別碼','作答補充']]};
  const members = new Map(source.members.map(member => [member.uid, member]));
  for (const [id, activity] of activities) {
    for (const item of activityQuestions(activity, id)) {
      const number = agenda.rows.length;
      const question = item.question;
      const settings = source.drafts[item.id]?.question;
      const responses = Object.entries(repliesToQuestion(source.replies[id] ?? {}, item.id, question));
      agenda.rows.push([
        number, activity.speedScoring ? '限時競答' : activityLabels[question.kind], question.prompt,
        question.kind === 'rating' ? '1–' + ratingMaximum(question) + ' ' + ratingUnit(question)
          : question.spec ? [...(question.spec.items ?? []),...(question.spec.columns ?? [])].join('\n')
          : Object.entries(question.options ?? {}).map(([key, label]) => key.toUpperCase() + '. ' + label).join('\n'),
        settings?.correct ? keyText(question,settings.correct) : '', activity.speedScoring ? quizMaximum(activity.quizSettings) : settings?.points ?? settings?.manualPoints ?? '', activity.form?.seconds ?? question.seconds,
        formatTime(activity.openedAt), formatTime(activity.closedAt ?? source.state.endedAt), responses.length, activity.form?.title ?? '',
        formatTime(activity.resumedAt)
      ]);
      for (const [uid, response] of responses) {
        const member = members.get(uid);
        const selected = question.options?.[response.value];
        const value = question.kind === 'rating' && selected ? Number(selected) : answerText(question,response.value);
        const manual = source.teacherGrades?.[id]?.[item.id]?.[uid];
        const score = activity.quizSettings?.mode === 'none' ? '' : activity.speedScoring && settings?.correct
          ? source.speedGrades?.[id]?.[uid] ?? speedQuizPoints(settings.correct, response, activity.openedAt, question, activity.closedAt ?? source.state.endedAt, activity.quizSettings)
          : settings?.correct ? grade(question,response.value,settings.correct,settings.points!)
          : manual && manual.receivedAt === response.receivedAt ? manual.score : '';
        const details = replyDetails(question,response);
        if (details) extras.rows.push([number,member?.label ?? '',member?.displayCode ?? '',details.slice(3)]);
        replies.rows.push([number, member?.label ?? '', member?.displayCode ?? '', value, score, formatTime(response.receivedAt), member?.email ?? '']);
      }
    }
  }
  const speed = speedStandings(source);
  const tables = [agenda,replies];
  if (extras.rows.length > 1) tables.push(extras);
  return speed.rounds ? [...tables, {title: '競答排名', rows: [
    ['名次', '顯示名稱', '總分', '答對題數', '已答題數'],
    ...speed.entries.map(({rank, label, score, correct, answered}) => [rank, label, score, correct, answered])
  ]}] : tables;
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
  const transact = async (change: (current: SheetArchive | null) => unknown) => {
    // A transaction can start with an empty local cache in a freshly opened report tab.
    const stop = onValue(entry, () => {});
    try {
      await get(entry);
      return await runTransaction(entry, change, {applyLocally: false});
    } finally { stop(); }
  };
  const claim = await transact(current => {
    if (current && (current.account !== account || (current.analyticsVersion === 1 && archiveIsCurrent(current, source.state)))) return;
    if (current?.lease && current.lease.startedAt > Date.now() + offset - archiveLeaseDuration) return;
    return {...current, account, lease};
  });
  const archive = claim.snapshot.val() as SheetArchive | null;
  if (archive && archive.account !== account) throw new Error('請用原本授權此場次的帳號繼續封存。');
  if (archive?.fileId && archive.analyticsVersion === 1 && archiveIsCurrent(archive, source.state)) return archive.fileId;
  if (!claim.committed || !archive) throw new Error('這個房間正在封存或核對前次結果。請稍後再試。');

  const updateLease = async (changes: {fileId?: string; savedAt?: object; savedEndedAt?: number; analyticsVersion?: number; lease?: object | null}) => {
    const result = await transact(current => {
      if (current?.lease?.id === leaseId && current.lease.endedAt === endedAt) return {...current, ...changes};
      return;
    });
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
    const folder = await prepareCourseFolder(db, drive, account, projectId, course ? source.room.courseId : undefined, courseName);
    let fileId = archive.fileId;
    if (fileId) {
      await drive.checkRoomSheet(fileId, projectId, roomId, folder);
    } else {
      fileId = await drive.findRoomSheet(projectId, roomId, folder);
      if (!fileId) {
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
    ], [...activityTables(source), ...analyticsTables(roomReport(source)).filter(t => t.title !== '競答排名')], {endedAt, verifyLease});
    await updateLease({savedAt: serverTimestamp(), savedEndedAt: endedAt, analyticsVersion: 1, lease: null});
    release = false;
    return fileId;
  } finally {
    if (release) await updateLease({lease: null}).catch(() => undefined);
  }
}
