import {getApps, initializeApp} from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  reauthenticateWithPopup,
  signInAnonymously,
  signInWithPopup,
  type Auth,
  type User
} from 'firebase/auth';
import {connectDatabaseEmulator, getDatabase, type Database} from 'firebase/database';
import type {FirebaseSettings} from './config';
import {useEmulators} from './environment';

export interface ProjectSession {
  auth: Auth;
  db: Database;
}

export function connectProject(config: FirebaseSettings, scope: 'teacher' | 'visitor' | 'student-google'): ProjectSession {
  // The hosted Auth popup relay splits its apiKey:appName lookup key on colons.
  const name = [scope, config.projectId, config.appId, config.apiKey, config.databaseURL, config.authDomain]
    .map(encodeURIComponent)
    .join('|');
  const current = getApps().find(candidate => candidate.name === name);
  const app = current ?? initializeApp(config, name);
  const auth = getAuth(app);
  const db = getDatabase(app);
  if (!current && useEmulators) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', {disableWarnings: true});
    connectDatabaseEmulator(db, '127.0.0.1', 9000);
  }
  return {auth, db};
}

export async function signInGoogle(auth: Auth): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({prompt: 'select_account'});
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signInTeacherGoogle(auth: Auth): Promise<{user: User; driveToken: string | undefined}> {
  const provider = new GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/drive.file');
  const current = auth.currentUser;
  if (current?.email) provider.setCustomParameters({login_hint: current.email});
  else provider.setCustomParameters({prompt: 'select_account'});
  const result = current ? await reauthenticateWithPopup(current, provider) : await signInWithPopup(auth, provider);
  return {user: result.user, driveToken: GoogleAuthProvider.credentialFromResult(result)?.accessToken};
}

export async function visitorUser(auth: Auth): Promise<User> {
  await auth.authStateReady();
  return auth.currentUser ?? (await signInAnonymously(auth)).user;
}

export function errorText(reason: unknown): string {
  const code = (reason as {code?: string} | null)?.code?.toLowerCase();
  switch (code) {
    case 'auth/unauthorized-domain':
      return '這個網站尚未加入 Firebase Authentication 的授權網域。';
    case 'auth/popup-blocked':
      return '瀏覽器封鎖了登入視窗。請允許彈出視窗後重試。';
    case 'auth/popup-closed-by-user':
      return '尚未收到 Google 登入結果。請重新整理後，再用原登入按鈕重試。';
    case 'auth/cancelled-popup-request':
      return '已中止這次的 Google 登入，請重新登入。';
    case 'auth/operation-not-allowed':
      return '請在該 Firebase 專案啟用此登入方式。';
    case 'auth/invalid-api-key':
    case 'auth/configuration-not-found':
      return 'Firebase Authentication 設定無法使用，請核對專案設定。';
    case 'auth/network-request-failed':
      return '目前無法連線到 Google，請稍後重試。';
    case 'permission_denied':
    case 'permission-denied':
      return '目前無法操作。請確認管理權限、資料庫規則或邀請是否有效。';
  }
  return reason instanceof Error ? reason.message : '暫時無法完成操作，請稍後重試。';
}
