import {get, onValue, ref, runTransaction, serverTimestamp, type Database} from 'firebase/database';
import {findCourse} from './courses';
import {DriveError, DriveSession} from './drive';
import {readRoomRecords, sheetArchivePath, type SheetArchive} from './rooms';

interface FolderReservation {
  fileId: string;
  account: string;
}

const leaseDuration = 120_000;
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

export async function saveRoomSpreadsheet(db: Database, drive: DriveSession, projectId: string, roomId: string): Promise<string> {
  const account = drive.account;
  if (!account) throw new Error('請先授權 Google Drive。');
  const source = await readRoomRecords(db, roomId);
  const entry = ref(db, sheetArchivePath(roomId));
  const offset = await new Promise<number>(resolve => {
    onValue(ref(db, '.info/serverTimeOffset'), snapshot => resolve(snapshot.val() ?? 0), () => resolve(0), {onlyOnce: true});
  });
  const leaseId = crypto.randomUUID();
  const claim = await runTransaction(entry, (current: SheetArchive | null) => {
    if (current && (current.account !== account || current.savedAt)) return;
    if (current?.lease && current.lease.startedAt > Date.now() + offset - leaseDuration) return;
    return {...current, account, lease: {id: leaseId, startedAt: serverTimestamp()}};
  }, {applyLocally: false});
  const archive = claim.snapshot.val() as SheetArchive | null;
  if (archive && archive.account !== account) throw new Error('請用原本授權此場次的帳號繼續封存。');
  if (archive?.fileId && archive.savedAt) return archive.fileId;
  if (!claim.committed || !archive) throw new Error('這個房間正在封存或核對前次結果。請稍後再試。');

  const updateLease = async (changes: {fileId?: string; savedAt?: object; lease?: object | null}) => {
    const result = await runTransaction(entry, (current: SheetArchive | null) => {
      if (current?.lease?.id === leaseId) return {...current, ...changes};
      return;
    }, {applyLocally: false});
    if (!result.committed) throw new Error('這次封存已逾時，請重新儲存。');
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
        await updateLease({lease: {id: leaseId, startedAt: serverTimestamp()}});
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
      ['結束時間（台北）', formatTime(source.state.endedAt)],
      ['參與人數', source.participants.length]
    ], [
      ['顯示名稱', '重名識別碼', '電子郵件', '加入時間（台北）'],
      ...source.participants.map(member => [member.label, member.displayCode ?? '', member.email ?? '', formatTime(member.joinedAt)])
    ]);
    await updateLease({savedAt: serverTimestamp(), lease: null});
    release = false;
    return fileId;
  } finally {
    if (release) await updateLease({lease: null}).catch(() => undefined);
  }
}
