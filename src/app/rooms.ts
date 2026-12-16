import type {DisplayOptions} from './result-display';
import type {QuizReport} from './quiz-report';
import type {User} from 'firebase/auth';
import {bankPath, copySetDrafts, type RoomDrafts} from './activity-content';
import type {ActivityResponses, PublishedActivities, Replay, TeacherGrades} from './activity-session';
import {databaseRoot} from './config';
import {isPermissionDenied} from './firebase';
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
  analyticsVersion?: number;
  account: string;
  fileId?: string;
  savedAt?: number;
  savedEndedAt?: number;
  lease?: {id: string; startedAt: number; endedAt?: number};
}

export const roomPath = (id: string) => databaseRoot + '/rooms/' + id;
export const projectionScrollPath = (room: string) => databaseRoot + '/projectionScroll/' + room;
export const analysisPath = (room: string) => roomPath(room) + '/analysisProjection';
export async function clearAnalysisChanges(db: Database, room: string) {
  const path = analysisPath(room);
  return (await get(ref(db, path + '/run'))).exists() ? {[path]: null} : {};
}
export const showcasePath = (id: string) => roomPath(id) + '/answerShowcase';
export const aiAnswerPath=(room:string)=>roomPath(room)+'/aiAnswer';
const rosterPath=(room:string)=>roomPath(room)+'/projectRoster';
export function projectRoster(db:Database,room:string,visible:boolean) {
  return set(ref(db,rosterPath(room)),visible ? true : null);
}
export function watchProjectedRoster(db:Database,room:string,receive:(visible:boolean)=>void) {
  return onValue(ref(db,rosterPath(room)),snapshot=>receive(snapshot.val()===true),()=>receive(false));
}
const projectedQrPath = (room: string) => roomPath(room) + '/projectedQrUntil';

// Bind the switch to this invitation. A renewed invitation starts hidden.
export function setProjectedQr(db: Database, room: string, expiresAt: number | null) {
  return set(ref(db, projectedQrPath(room)), expiresAt);
}

export function watchProjectedQr(db: Database, room: string, receive: (expiresAt: number | null) => void) {
  return onValue(ref(db, projectedQrPath(room)), snapshot => receive(snapshot.val()), () => receive(null));
}

// Older rules reject even a null write to a field they don't recognize.
export async function clearShowcaseChanges(db: Database, room: string, resetRoster=false) {
  const path = showcasePath(room);
  const replay = roomPath(room) + '/feedbackReplay';
  const qr = projectedQrPath(room);
  const floor=roomPath(room)+'/questionFloor';
  const [display,review,invite,asking,roster,answer,analysis] = await Promise.all([
    get(ref(db,path + '/id')),get(ref(db,replay)),get(ref(db,qr)),get(ref(db,floor)),resetRoster ? get(ref(db,rosterPath(room))) : null,
    get(ref(db,aiAnswerPath(room)+'/id')), clearAnalysisChanges(db,room)
  ]);
  return {...analysis, ...(display.exists() ? {[path]:null} : {}), ...(review.exists() ? {[replay]:null} : {}),
    ...(invite.exists() ? {[qr]:null} : {}), ...(asking.exists() ? {[floor]:null} : {}),
    ...(answer.exists() ? {[aiAnswerPath(room)]:null} : {}), ...(roster?.exists() ? {[rosterPath(room)]:null} : {})};
}
export const roomMemberCountPath = (id: string) => roomPath(id) + '/memberCount';
const indexPath = (id: string) => databaseRoot + '/roomIndex/' + id;
const invitePath = (token: string) => databaseRoot + '/invites/' + token;
const deletedRoomPath = (id: string) => databaseRoot + '/deletedRooms/' + id;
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
    return (await get(ref(db, databaseRoot + '/ownerUid'))).val() === uid;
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
    const courseInstructions = courseId && questionSetId
      ? (await get(ref(db,databaseRoot+'/courses/'+courseId+'/instructions'))).val() ?? undefined : undefined;
    const drafts = questionSetId ? copySetDrafts((await get(ref(db, bankPath))).val() ?? {}, questionSetId, courseInstructions) : undefined;
    await update(ref(db), {
      [path]: {info, state: {phase: 'waiting'}, token: identity.token, progressMemberBaseline: 0, ...(drafts ? {drafts} : {})},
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
  // Projects using earlier rules have no scroll state and reject writes to this path.
  const scroll = projectionScrollPath(id);
  const clearScroll = await get(ref(db, scroll)).then(() => ({[scroll]: null}), error => {
    if (isPermissionDenied(error)) return {};
    throw error;
  });
  try {
    await update(ref(db), {
      ...clearScroll,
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
  return onValue(ref(db, databaseRoot + '/roomIndex'), snap => receive(snap.val() ?? {}), error);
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
  try {
    if (phase === 'ended') {
      const path = roomPath(id) + '/state/';
      await update(ref(db), {[path + 'phase']: phase, [path + 'endedAt']: serverTimestamp(), ...await clearShowcaseChanges(db, id,true)});
    } else await update(state, {phase, startedAt: serverTimestamp()});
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
    ...await clearShowcaseChanges(db, id,true),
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

function roomSnapshot(snap: import('firebase/database').DataSnapshot) {
  const room = snap.val();
  if (!room?.state) throw new Error('找不到這個房間。');
  const members = displayRoomMembers(room.members ?? {});
  return {
    room: room.info as RoomInfo,
    state: room.state as RoomState,
    participants: members.map(({label, email, joinedAt, displayCode}) => ({label, email, joinedAt, displayCode})),
    members,
    drafts: (room.drafts ?? {}) as RoomDrafts,
    published: (room.published ?? {}) as PublishedActivities,
    replies: (room.replies ?? {}) as Record<string, ActivityResponses>,
    ...(room.teacherGrades ? {teacherGrades: room.teacherGrades as Record<string, TeacherGrades>} : {}),
    ...(room.speedGrades ? {speedGrades: room.speedGrades as Record<string, Record<string, number>>} : {}),
    speedAutoFor: (room.speedAutoFor ?? null) as string | null,
    quizReports: (room.quizReports ?? {}) as Record<string, Record<string, QuizReport>>,
    sheetArchive: (room.sheetArchive ?? null) as SheetArchive | null,
    replay: room.feedbackReplay as Replay | undefined,
    resultDisplay: room.resultDisplay as DisplayOptions | undefined,
    currentActivityId: (room.currentActivityId ?? null) as string | null
  };
}

export async function readRoomSnapshot(db: Database, id: string) {
  return roomSnapshot(await get(ref(db, roomPath(id))));
}

export function watchRoomSnapshot(
  db: Database, id: string, receive: (records: ReturnType<typeof roomSnapshot>) => void, error: (reason: Error) => void
) {
  return onValue(ref(db, roomPath(id)), snap => {
    if (snap.hasChild('state')) receive(roomSnapshot(snap));
    else error(new Error('找不到這個房間。'));
  }, error);
}

export async function readRoomRecords(db: Database, id: string) {
  const {currentActivityId, sheetArchive, speedAutoFor, quizReports, ...records} = await readRoomSnapshot(db, id);
  if (records.state.phase !== 'ended') throw new Error('請先結束房間。');
  return records;
}
