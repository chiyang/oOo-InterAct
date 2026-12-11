import type {User} from 'firebase/auth';
import {
  get,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  serverTimestamp,
  set,
  update,
  type Database,
  type Unsubscribe
} from 'firebase/database';

export type AccessMode = 'visitor' | 'google';
export type Phase = 'waiting' | 'active' | 'ended';

export interface RoomInfo {
  title: string;
  mode: AccessMode;
  createdAt: number;
  courseId?: string;
}

export interface RoomState {
  phase: Phase;
  startedAt?: number;
  endedAt?: number;
}

export interface RoomIdentity {
  id: string;
  token: string;
}

export interface RoomRequest {
  identity: RoomIdentity;
  title: string;
  mode: AccessMode;
  courseId?: string;
}

export interface Invite {
  roomId: string;
  title: string;
  mode: AccessMode;
  expiresAt: number;
}

export interface Member {
  label: string;
  email?: string;
  joinedAt: number;
}

export interface DisplayMember extends Member {
  uid: string;
  displayCode?: string;
}

export interface SheetArchive {
  account: string;
  fileId?: string;
  savedAt?: number;
  lease?: {id: string; startedAt: number};
}

const root = 'classPulse';
const roomPath = (id: string) => root + '/rooms/' + id;
const indexPath = (id: string) => root + '/roomIndex/' + id;
const invitePath = (token: string) => root + '/invites/' + token;
const deletedRoomPath = (id: string) => root + '/deletedRooms/' + id;
export const memberLabelMaxLength = 120;
export const sheetArchivePath = (id: string) => roomPath(id) + '/sheetArchive';
export const phaseLabel: Record<Phase, string> = {waiting: '等候中', active: '進行中', ended: '已結束'};

export function newRoomIdentity(): RoomIdentity {
  return {id: crypto.randomUUID().replaceAll('-', ''), token: crypto.randomUUID().replaceAll('-', '')};
}

export class DeletedRoomRequestError extends Error {}

export async function checkOwner(db: Database, uid: string): Promise<boolean> {
  try {
    return (await get(ref(db, root + '/ownerUid'))).val() === uid;
  } catch (error) {
    if (/permission.denied/i.test(String(error))) return false;
    throw error;
  }
}

export async function createRoom(db: Database, {identity, title, mode, courseId}: RoomRequest): Promise<void> {
  const path = roomPath(identity.id);
  const token = ref(db, path + '/token');
  if ((await get(token)).val() === identity.token) return;
  const info = {title, mode, createdAt: serverTimestamp(), ...(courseId ? {courseId} : {})};
  const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  try {
    await update(ref(db), {
      [path]: {info, state: {phase: 'waiting'}, token: identity.token},
      [indexPath(identity.id)]: info,
      [invitePath(identity.token)]: {roomId: identity.id, title, mode, expiresAt}
    });
  } catch (reason) {
    const savedToken = await get(token).catch(() => undefined);
    if (savedToken?.val() === identity.token) return;
    const deleted = await get(ref(db, deletedRoomPath(identity.id))).catch(() => undefined);
    if (deleted?.val() === true) throw new DeletedRoomRequestError('這筆請求的房間已刪除，請再按一次開房以建立新房間。');
    throw reason;
  }
}

export async function deleteRoom(db: Database, id: string): Promise<void> {
  const token = (await get(ref(db, roomPath(id) + '/token'))).val();
  if (typeof token !== 'string') {
    if (!(await get(ref(db, indexPath(id)))).exists()) return;
    throw new Error('找不到這個房間的邀請資料。請在 Firebase 核對場次資料。');
  }
  const deletedPath = deletedRoomPath(id);
  try {
    await update(ref(db), {
      [roomPath(id)]: null,
      [indexPath(id)]: null,
      [invitePath(token)]: null,
      [deletedPath]: true
    });
  } catch (reason) {
    const marker = await get(ref(db, deletedPath)).catch(() => undefined);
    if (marker?.val() !== true) throw reason;
  }
}

export function watchRoomIndex(db: Database, receive: (value: Record<string, RoomInfo>) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, root + '/roomIndex'), snap => receive(snap.val() ?? {}), error);
}

export async function roomToken(db: Database, id: string): Promise<string> {
  const token = (await get(ref(db, roomPath(id) + '/token'))).val();
  if (typeof token !== 'string') throw new Error('找不到這個房間。');
  return token;
}

export function watchRoomState(db: Database, id: string, receive: (value: RoomState | null) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, roomPath(id) + '/state'), snap => receive(snap.val()), error);
}

export function watchMembers(db: Database, id: string, receive: (members: Record<string, Member>) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, roomPath(id) + '/members'), snap => receive(snap.val() ?? {}), error);
}

export function displayRoomMembers(members: Record<string, Member>): DisplayMember[] {
  const groups = new Map<string, string[]>();
  const entries = Object.entries(members).map(([uid, member]) => {
    const key = member.label.trim().normalize('NFKC').toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(uid);
    groups.set(key, group);
    return {uid, member, group};
  });
  return entries.map(({uid, member, group}) => {
    if (group.length === 1) return {...member, uid};
    let length = 6;
    while (group.some(other => other !== uid && other.slice(-length) === uid.slice(-length))) length++;
    return {...member, uid, displayCode: uid.slice(-length)};
  });
}

export function watchOnline(db: Database, id: string, receive: (count: number) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, roomPath(id) + '/presence'), snap => receive(snap.size), error);
}

export function watchSheetArchive(db: Database, id: string, receive: (value: SheetArchive | null) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, sheetArchivePath(id)), snap => receive(snap.val()), error);
}

export async function changePhase(db: Database, id: string, phase: 'active' | 'ended'): Promise<void> {
  const state = ref(db, roomPath(id) + '/state');
  const current: RoomState | null = (await get(state)).val();
  if (current?.phase === phase) return;
  const times = phase === 'active' ? {startedAt: serverTimestamp()} : {endedAt: serverTimestamp()};
  try {
    await update(state, {phase, ...times});
  } catch (error) {
    if ((await get(state)).child('phase').val() !== phase) throw error;
  }
}

export async function readInvite(db: Database, token: string): Promise<Invite> {
  const reply = await get(ref(db, invitePath(token)));
  if (!reply.exists()) throw new Error('這組房間邀請已失效。請向活動管理者確認。');
  return reply.val();
}

export async function findMember(db: Database, id: string, uid: string): Promise<Member | null> {
  return (await get(ref(db, roomPath(id) + '/members/' + uid))).val();
}

export async function joinRoom(db: Database, invite: Invite, token: string, user: User, visitorName?: string): Promise<Member> {
  const seat = ref(db, roomPath(invite.roomId) + '/members/' + user.uid);
  const existing = (await get(seat)).val();
  if (existing) return existing;
  const guest = invite.mode === 'visitor';
  if (!guest && !user.email) throw new Error('這個房間需要可辨識電子郵件的 Google 帳號。');
  const name = guest ? visitorName?.trim() || '訪客 ' + user.uid.slice(-6) : user.displayName || user.email || '同學';
  const label = name.slice(0, memberLabelMaxLength);
  try {
    await set(seat, {label, joinedAt: serverTimestamp(), invite: token, ...(guest ? {} : {email: user.email})});
  } catch (error) {
    const recovered = (await get(seat)).val();
    if (recovered) return recovered;
    throw error;
  }
  return (await get(seat)).val();
}

export function watchConnection(db: Database, receive: (connected: boolean) => void): Unsubscribe {
  return onValue(ref(db, '.info/connected'), snap => receive(snap.val() === true));
}

export function trackPresence(db: Database, id: string, uid: string, error: (reason: unknown) => void): () => void {
  let stopped = false;
  let epoch = 0;
  const parent = ref(db, roomPath(id) + '/presence/' + uid);
  let entry: ReturnType<typeof push> | undefined;
  const unsubscribe = watchConnection(db, async connected => {
    const current = ++epoch;
    if (!connected || stopped) return;
    const connection = push(parent);
    entry = connection;
    try {
      await onDisconnect(connection).remove();
      if (!stopped && current === epoch) {
        await set(connection, true);
        if (stopped || current !== epoch) void remove(connection).catch(() => undefined);
      } else {
        void onDisconnect(connection).cancel().catch(() => undefined);
      }
    } catch (reason) {
      if (!stopped && current === epoch) error(reason);
    }
  });
  return () => {
    stopped = true;
    unsubscribe();
    if (entry) {
      const connection = entry;
      // Keep onDisconnect armed until a deletion has been acknowledged.
      void remove(connection).then(() => onDisconnect(connection).cancel()).catch(() => undefined);
    }
  };
}

export async function readRoomRecords(db: Database, id: string) {
  const snap = await get(ref(db, roomPath(id)));
  const room = snap.val();
  if (room?.state?.phase !== 'ended') throw new Error('請先結束房間。');
  const members = displayRoomMembers(room.members ?? {});
  return {
    room: room.info as RoomInfo,
    state: room.state as RoomState,
    participants: members.map(({label, email, joinedAt, displayCode}) => ({label, email, joinedAt, displayCode}))
  };
}
