import {get, ref, runTransaction, type Database} from 'firebase/database';
import {databaseRoot} from './config';
import {DriveError, type DriveSession} from './drive';
import {isPermissionDenied} from './firebase';
import {checkOwner} from './rooms';

interface FolderReservation {
  fileId: string;
  account: string;
}

async function prepareFolder(db: Database, drive: DriveSession, account: string, projectId: string, key: string, name: string, parent?: string): Promise<string> {
  if (drive.account !== account) throw new Error('請重新確認 Google Drive 帳號。');
  const entry = ref(db, databaseRoot + '/driveDirectories/' + key);
  let folder = (await get(entry)).val() as FolderReservation | null;
  if (!folder) {
    const fileId = await drive.generateId();
    const reserved = await runTransaction(entry, current => current ? undefined : {fileId, account}, {applyLocally: false});
    folder = reserved.snapshot.val() as FolderReservation | null;
  }
  if (!folder) throw new Error('無法保留資料夾，請重新儲存。');
  if (folder.account !== account || drive.account !== account) throw new Error('請用原本授權這個資料夾的帳號繼續操作。');
  await drive.ensureFolder(folder.fileId, name, projectId, key, parent);
  return folder.fileId;
}

const sections = {images: '題目圖片', archives: '活動互動紀錄', backups: '教學資料備份'} as const;

export async function prepareAppFolder(
  db: Database, drive: DriveSession, account: string, projectId: string, section: keyof typeof sections
): Promise<string> {
  const home = await prepareFolder(db, drive, account, projectId, 'home', 'oOo InterAct');
  return prepareFolder(db, drive, account, projectId, section, sections[section], home);
}

export async function prepareCourseFolder(
  db: Database, drive: DriveSession, account: string, projectId: string, courseId: string | undefined, courseName: string
): Promise<string> {
  const archives = await prepareAppFolder(db, drive, account, projectId, 'archives');
  return prepareFolder(db, drive, account, projectId, courseId ?? 'uncategorized', courseName, archives);
}

export class ImageFolderRulesError extends Error {
  constructor(readonly projectId: string, readonly databaseURL?: string) {
    super('Firebase 拒絕登記圖片資料夾，圖片尚未上傳。');
  }
}

export async function prepareImageFolder(db: Database, drive: DriveSession, account: string, projectId: string, uid: string): Promise<string> {
  try {
    return await prepareAppFolder(db, drive, account, projectId, 'images');
  } catch (error) {
    if (error instanceof DriveError || !isPermissionDenied(error)) throw error;
    if (!await checkOwner(db, uid)) {
      throw new Error('Firebase 無法確認房主權限，圖片尚未上傳。請確認專案與房主帳號，並在工作台重新檢查權限。');
    }
    throw new ImageFolderRulesError(projectId, db.app.options.databaseURL);
  }
}
