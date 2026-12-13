import type {RoomRequest} from './rooms';

export interface FirebaseSettings {
  apiKey: string;
  authDomain: string;
  projectId: string;
  databaseURL: string;
  appId: string;
}

export interface TeacherSettings {
  firebase: FirebaseSettings;
}

export interface InvitationKey {
  firebase: FirebaseSettings;
  invite: string;
}

export interface WorkspaceTab {
  roomId?: string;
  pendingRoom?: RoomRequest;
}

export const databaseRoot = 'oOoInterAct';
const fields = ['apiKey', 'authDomain', 'projectId', 'databaseURL', 'appId'] as const;
const keyPrefix = 'TCP1.';
const storageKey = 'classpulse.teacher.v1';
const workspaceTabKey = 'classpulse.workspace.v1:';
const hiddenRoomsKey = 'classpulse.hiddenRooms.v1:';
const roomIdentifier = /^[a-f0-9]{32}$/;
const courseIdentifier = /^[a-f0-9]{64}$/;

export function validateFirebase(value: unknown): FirebaseSettings {
  if (!value || typeof value !== 'object') throw new Error('請填入 Firebase Web App 公開設定。');
  const source = value as Record<string, unknown>;
  const config = {} as FirebaseSettings;
  for (const field of fields) {
    const entry = source[field];
    if (typeof entry !== 'string' || !entry.trim() || entry.length > 500) {
      if (field === 'databaseURL') throw new Error('請將 Firebase 的 Realtime Database → Data 頁面顯示的網址填入 databaseURL。');
      throw new Error('Firebase 設定缺少或無法讀取 ' + field + '。');
    }
    config[field] = entry.trim();
  }

  if (!/^[a-z][a-z0-9-]{4,62}$/.test(config.projectId)) {
    throw new Error('Firebase projectId 格式無效。');
  }
  const allowedAuthDomains = [config.projectId + '.firebaseapp.com', config.projectId + '.web.app'];
  if (!allowedAuthDomains.includes(config.authDomain)) {
    throw new Error('請使用這個專案預設的 Firebase authDomain。');
  }
  let database: URL;
  try {
    database = new URL(config.databaseURL);
  } catch {
    throw new Error('請使用 Firebase Console 提供的 Realtime Database HTTPS 網址。');
  }
  if (database.protocol !== 'https:' || database.port || database.username || database.password ||
      database.search || database.hash || database.pathname !== '/' ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.(?:firebaseio\.com|firebasedatabase\.app)$/.test(database.hostname)) {
    throw new Error('請使用 Firebase Console 提供的 Realtime Database HTTPS 網址。');
  }
  config.databaseURL = database.origin;
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(config.apiKey) || !/^\d+:\d+:web:[a-f0-9]+$/i.test(config.appId)) {
    throw new Error('請確認使用 Firebase Web App 的 apiKey 和 appId。');
  }
  return config;
}

export function firebaseRulesUrl({projectId, databaseURL}: {projectId: string; databaseURL?: string}): string {
  const base = 'https://console.firebase.google.com/project/' + encodeURIComponent(projectId) + '/database';
  if (!databaseURL) return base;
  const instance = new URL(databaseURL).hostname.split('.')[0];
  return base + '/' + encodeURIComponent(instance) + '/rules';
}

export function parseFirebase(text: string): FirebaseSettings {
  if (text.length > 12000) throw new Error('Firebase 設定過長。');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    const entries: Record<string, string> = {};
    const object = text.match(/\bfirebaseConfig\s*=\s*(\{[^{}]*\})/)?.[1] ?? text.match(/\{[^{}]*\}/)?.[0];
    if (object) {
      const pattern = /(?:[{,]\s*)['"]?(apiKey|authDomain|projectId|databaseURL|appId)['"]?\s*:\s*(?:"([^"]+)"|'([^']+)')/g;
      for (const match of object.matchAll(pattern)) entries[match[1]] = match[2] ?? match[3];
    }
    value = entries;
  }
  return validateFirebase(value);
}

export function makeRoomKey(firebase: FirebaseSettings, invite: string): string {
  return keyPrefix + btoa(JSON.stringify({firebase: validateFirebase(firebase), invite}))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function readRoomKey(input: string): InvitationKey {
  const key = input.trim();
  if (!key.startsWith(keyPrefix) || key.length > 2200 || !/^[A-Za-z0-9_-]+$/.test(key.slice(keyPrefix.length))) {
    throw new Error('房間 Key 格式不正確。請貼上活動管理者提供的完整 Key。');
  }
  try {
    const value = JSON.parse(atob(key.slice(keyPrefix.length).replaceAll('-', '+').replaceAll('_', '/')));
    if (typeof value?.invite !== 'string' || !roomIdentifier.test(value.invite)) throw new Error();
    return {firebase: validateFirebase(value.firebase), invite: value.invite};
  } catch {
    throw new Error('無法讀取這組房間 Key。請向活動管理者確認邀請。');
  }
}

export function loadSettings(): TeacherSettings | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    return {firebase: validateFirebase(saved.firebase)};
  } catch {
    return null;
  }
}

export function saveSettings(settings: TeacherSettings): boolean {
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function loadWorkspaceTab(scope: string): WorkspaceTab {
  try {
    const raw = sessionStorage.getItem(workspaceTabKey + scope);
    if (!raw) return {};
    const saved = JSON.parse(raw);
    const tab: WorkspaceTab = {};
    if (typeof saved?.roomId === 'string' && roomIdentifier.test(saved.roomId)) tab.roomId = saved.roomId;
    const request = saved?.pendingRoom;
    if (typeof request?.identity?.id === 'string' && roomIdentifier.test(request.identity.id) &&
        typeof request.identity.token === 'string' && roomIdentifier.test(request.identity.token) &&
        typeof request.title === 'string' && request.title.length > 0 && request.title.length <= 100 &&
        (request.mode === 'visitor' || request.mode === 'google') &&
        (request.courseId === undefined || (typeof request.courseId === 'string' && courseIdentifier.test(request.courseId))) &&
        (request.questionSetId === undefined || (typeof request.questionSetId === 'string' && roomIdentifier.test(request.questionSetId)))) {
      tab.pendingRoom = request;
    }
    return tab;
  } catch {
    return {};
  }
}

export function saveWorkspaceTab(scope: string, tab: WorkspaceTab): void {
  try {
    sessionStorage.setItem(workspaceTabKey + scope, JSON.stringify(tab));
  } catch {
    // The current tab can continue using its in-memory state.
  }
}

export function roomVisibilityPrefix(scope: string): string {
  return hiddenRoomsKey + scope + ':';
}

export function loadHiddenRoomIds(scope: string): Set<string> {
  const hidden = new Set<string>();
  const prefix = roomVisibilityPrefix(scope);
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      if (roomIdentifier.test(id) && localStorage.getItem(key) === '1') hidden.add(id);
    }
  } catch {
    // The list can still be used if browser storage is unavailable.
  }
  return hidden;
}

export function saveRoomVisibility(scope: string, id: string, hidden: boolean): boolean {
  const key = roomVisibilityPrefix(scope) + id;
  try {
    if (hidden) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
