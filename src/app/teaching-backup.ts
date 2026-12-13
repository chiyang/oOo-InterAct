import {get, ref, type Database} from 'firebase/database';
import {bankPath} from './activity-content';
import {databaseRoot} from './config';
import type {DriveSession} from './drive';
import {prepareAppFolder} from './drive-folders';

export async function backupTeachingData(db: Database, drive: DriveSession, projectId: string): Promise<string> {
  const account = drive.account;
  if (!account) throw new Error('請先授權 Google Drive。');
  const [courses, bank] = await Promise.all([get(ref(db, databaseRoot + '/courses')), get(ref(db, bankPath))]);
  if (!courses.exists() && !bank.exists()) throw new Error('目前沒有可備份的課程、題庫或題組。');
  const now = new Date();
  const timestamp = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23'
  }).format(now).replaceAll(':', '-');
  const contents = JSON.stringify({
    version: 1, projectId, createdAt: now.toISOString(), courses: courses.val() ?? {}, activityBank: bank.val() ?? {}
  }, null, 2);
  const folder = await prepareAppFolder(db, drive, account, projectId, 'backups');
  if (drive.account !== account) throw new Error('請重新確認 Google Drive 帳號。');
  await drive.createTeachingBackup(folder, projectId, '教學資料 ' + timestamp + '.json', contents);
  return folder;
}
