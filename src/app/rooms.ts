import type {User} from 'firebase/auth';
import {bankPath, copySetDrafts, type RoomDrafts} from './activity-content';
import type {ActivityResponses, PublishedActivities} from './activity-session';
import {
  get,
  increment,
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
export type OnlineCountScreen = 'projection' | 'waiting';
export type OnlineCountVisibility = Partial<Record<OnlineCountScreen, boolean>>;

export interface RoomInfo {
  title: string;
  mode: AccessMode;
  createdAt: number;
  courseId?: string;
}

export interface RoomState {
  phase: Phase;
  startedAt?: number;
  resumedAt?: number;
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
  questionSetId?: string;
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
  progressCounted?: true;
}

export interface DisplayMember extends Member {
  uid: string;
  displayCode?: string;
}

export interface SheetArchive {
  account: string;
  fileId?: string;
  savedAt?: number;
  savedEndedAt?: number;
  lease?: {id: string; startedAt: number; endedAt?: number};
}

const root = 'classPulse';
export const roomPath = (id: string) => root + '/rooms/' + id;
export const roomMemberCountPath = (id: string) => roomPath(id) + '/memberCount';
const indexPath = (id: string) => root + '/roomIndex/' + id;
const invitePath = (token: string) => root + '/invites/' + token;
const deletedRoomPath = (id: string) => root + '/deletedRooms/' + id;
export const memberLabelMaxLength = 120;
export const sheetArchivePath = (id: string) => roomPath(id) + '/sheetArchive';
export const archiveLeaseDuration = 120_000;
const invitationDuration = 24 * 60 * 60 * 1000;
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

export async function createRoom(db: Database, {identity, title, mode, courseId, questionSetId}: RoomRequest): Promise<void> {
  const path = roomPath(identity.id);
  const token = ref(db, path + '/token');
  if ((await get(token)).val() === identity.token) return;
  const info = {title, mode, createdAt: serverTimestamp(), ...(courseId ? {courseId} : {})};
  const expiresAt = Date.now() + invitationDuration;
  try {
    const drafts = questionSetId ? copySetDrafts((await get(ref(db, bankPath))).val() ?? {}, questionSetId) : undefined;
    await update(ref(db), {
      [path]: {info, state: {phase: 'waiting'}, token: identity.token, ...(drafts ? {drafts} : {})},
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
  return onValue(ref(db, roomPath(id) + '/onlineSeats'), snap => receive(snap.size), error);
}

export function watchOnlineVisibility(db: Database, id: string, receive: (value: OnlineCountVisibility) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, roomPath(id) + '/onlineVisibility'), snap => receive(snap.val() ?? {}), error);
}

export function setOnlineVisibility(db: Database, id: string, screen: OnlineCountScreen, visible: boolean): Promise<void> {
  return set(ref(db, roomPath(id) + '/onlineVisibility/' + screen), visible);
}

export function watchSheetArchive(db: Database, id: string, receive: (value: SheetArchive | null) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, sheetArchivePath(id)), snap => receive(snap.val()), error);
}

export function archiveIsCurrent(archive: SheetArchive | null, state: RoomState | null): boolean {
  if (!archive?.fileId || !archive.savedAt || state?.phase !== 'ended' || state.endedAt === undefined) return false;
  if (archive.savedEndedAt !== undefined) return archive.savedEndedAt === state.endedAt;
  return state.resumedAt === undefined && archive.savedAt >= state.endedAt;
}

export function readServerOffset(db: Database): Promise<number> {
  return new Promise(resolve => {
    onValue(ref(db, '.info/serverTimeOffset'), snapshot => resolve(snapshot.val() ?? 0), () => resolve(0), {onlyOnce: true});
  });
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

export async function reopenRoom(db: Database, id: string): Promise<void> {
  const path = roomPath(id);
  const stateRef = ref(db, path + '/state');
  const archiveRef = ref(db, sheetArchivePath(id));
  const [state, token, round, archive, offset] = await Promise.all([
    get(stateRef), roomToken(db, id), get(ref(db, path + '/currentActivityId')), get(archiveRef), readServerOffset(db)
  ]);
  const current = state.val() as RoomState | null;
  if (current?.phase === 'active' && current.resumedAt !== undefined) return;
  if (current?.phase !== 'ended' || current.endedAt === undefined) throw new Error('只能重新開放已結束的房間。');
  const checkingArchive = (snapshot: typeof archive) => {
    const startedAt = snapshot.child('lease/startedAt').val();
    return typeof startedAt === 'number' && startedAt > Date.now() + offset - archiveLeaseDuration;
  };
  if (checkingArchive(archive)) throw new Error('目前正在更新 Google Sheets，請等封存完成後再續開。');

  const changes: Record<string, unknown> = {
    [path + '/state']: {phase: 'active', startedAt: current.startedAt ?? serverTimestamp(), resumedAt: serverTimestamp()},
    [invitePath(token) + '/expiresAt']: Date.now() + offset + invitationDuration
  };
  const roundId = round.val();
  const closePath = typeof roundId === 'string' ? path + '/published/' + roundId + '/closedAt' : undefined;
  if (closePath && !(await get(ref(db, closePath))).exists()) changes[closePath] = current.endedAt;
  try {
    await update(ref(db), changes);
  } catch (error) {
    const [saved, latestArchive] = await Promise.all([get(stateRef), get(archiveRef)]);
    const latest = saved.val() as RoomState | null;
    if (latest?.phase === 'active' && (latest.resumedAt ?? 0) > current.endedAt) return;
    if (checkingArchive(latestArchive)) throw new Error('目前正在更新 Google Sheets，請等封存完成後再續開。');
    if (closePath && closePath in changes && latest?.endedAt === current.endedAt && (await get(ref(db, closePath))).exists()) {
      delete changes[closePath];
      await update(ref(db), changes);
      return;
    }
    throw error;
  }
}

export async function readInvite(db: Database, token: string): Promise<Invite> {
  const reply = await get(ref(db, invitePath(token)));
  if (!reply.exists()) throw new Error('這組房間邀請已失效。請向活動管理者確認。');
  return reply.val();
}

export function watchInvite(db: Database, token: string, receive: (invite: Invite | null) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, invitePath(token)), snap => receive(snap.val()), error);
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
    await update(ref(db), {
      [roomPath(invite.roomId) + '/members/' + user.uid]: {
        label, joinedAt: serverTimestamp(), invite: token, progressCounted: true, ...(guest ? {} : {email: user.email})
      },
      [roomMemberCountPath(invite.roomId)]: increment(1)
    });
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

// Give all connections for one member the same room-specific key without putting their UID on the shared presence list.
async function getPresenceKey(db: Database, id: string, uid: string): Promise<string> {
  const room = ref(db, roomPath(id));
  const binding = ref(db, roomPath(id) + '/presenceKeys/' + uid);
  const existing = await get(binding);
  if (existing.exists()) return existing.val();
  const key = crypto.randomUUID().replaceAll('-', '');
  try {
    await update(room, {['presenceKeys/' + uid]: key, ['presenceOwners/' + key]: uid});
    return key;
  } catch (reason) {
    // A second device may have claimed the seat after our first read.
    const saved = await get(binding);
    if (saved.exists()) return saved.val();
    throw reason;
  }
}

export function trackPresence(db: Database, id: string, uid: string, error: (reason: unknown) => void): () => void {
  let stopped = false;
  let epoch = 0;
  let key: string | undefined;
  let entry: ReturnType<typeof push> | undefined;
  const unsubscribe = watchConnection(db, async connected => {
    const current = ++epoch;
    if (!connected || stopped) return;
    try {
      key ??= await getPresenceKey(db, id, uid);
      if (stopped || current !== epoch) return;
      const connection = push(ref(db, roomPath(id) + '/onlineSeats/' + key));
      entry = connection;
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
    participants: members.map(({label, email, joinedAt, displayCode}) => ({label, email, joinedAt, displayCode})),
    members,
    drafts: (room.drafts ?? {}) as RoomDrafts,
    published: (room.published ?? {}) as PublishedActivities,
    replies: (room.replies ?? {}) as Record<string, ActivityResponses>
  };
}
