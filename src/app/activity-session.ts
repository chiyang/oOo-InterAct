import {floorPath,sameFloor} from './question-floor';
import {returnToClass} from './analysis-link';
import {buildShowcase, type ShowcaseSelection} from './answer-showcase';
import {parseWordEdits, summarizeFormat, type WordEdits} from './format-summary';
import {answerProblem, decodeFields, splitSelection} from './question-formats';
import {get, increment, onValue, ref, remove, runTransaction, serverTimestamp, set, update, type Database, type DataSnapshot} from 'firebase/database';
import {responseVersions, scoreDistribution, type ScoreDistribution} from './score-distribution';
import {
  cleanName, cleanQuestion, optionKeys, maxSetQuestions, newActivityId, orderedDrafts, publicQuestion,
  type PublicQuestion, type Question, type RoomDraft, type RoomDrafts
} from './activity-content';
import {databaseRoot} from './config';
import type {SharedAnswer} from './ai-answer';
import {aiAnswerPath, clearShowcaseChanges, roomMemberCountPath, roomPath, showcasePath, type Member} from './rooms';
import {defaultQuizSettings, quizAdvanceSeconds, quizMaximum, validQuizSettings, type QuizSettings} from './speed-quiz';
import {isQuizQuestion, type QuizGroup, type QuizGroupRound} from './quiz-group';
import {isPermissionDenied} from './firebase';
import {defaultDisplay, type DisplayOptions} from './result-display';

export interface ResponseExtras {
  reason?: string;
  confidence?: number;
  other?: string;
}

export function needsOtherText(q: PublicQuestion, value = ''): boolean {
  if (!q.otherOption) return false;
  return q.kind === 'multi' ? splitSelection(decodeFields(value)[0]).includes(q.otherOption) : q.otherOption === value;
}

function extraFields(data?: ResponseExtras): ResponseExtras {
  return {...(data?.reason?.trim() ? {reason: data.reason.trim()} : {}),
    ...(data?.other?.trim() ? {other: data.other.trim()} : {}),
    ...(data?.confidence !== undefined ? {confidence: data.confidence} : {})};
}

function savedReplyMatches(snapshot: DataSnapshot, value: string, extras?: ResponseExtras): boolean {
  const saved: QuestionReply | null = snapshot.val();
  const {reason, confidence, other} = extraFields(extras);
  return saved?.value === value && saved.reason === reason && saved.confidence === confidence && saved.other === other;
}

export interface QuestionReply extends ResponseExtras {
  windowOpenedAt?: number;
  engagedMs?: number;
  value: string;
  receivedAt: number;
}

export type ActivityResponse = QuestionReply | {answers: Record<string, QuestionReply>; receivedAt: number};
export type ActivityResponses = Record<string, ActivityResponse>;
export type ActivityOptionCounts = Record<string, Record<string, number>>;

// Keep rankings outside member-readable questions, including during replays.
export const resultLeadersPath = (room: string, round: string) => roomPath(room) + '/quizLeaders/' + round;
export interface ActivityResult {
  advanceStartedAt?: number;
  reference?: string;
  scoreDistribution?: ScoreDistribution;
  summary?: string;
  total: number;
  audience?: number;
  counts?: Record<string, number>;
  correct?: string;
  points?: number;
}

export interface PublishedForm {
  title: string;
  seconds: number;
  questions: Record<string, {order: number; question: PublicQuestion}>;
}

interface FormResult {
  total: number;
  questions: Record<string, ActivityResult>;
}

interface RoundTime {
  quizGroup?: QuizGroupRound;
  openedAt: number;
  resumedAt?: number;
  closedAt?: number;
  hiddenResultForClose?: number;
  reissuedFrom?: string;
  trackResponses?: true;
  trackOptions?: true;
  trackReplyTiming?: true;
}

export type PublishedActivity = RoundTime & ({
  question: PublicQuestion;
  speedScoring?: true;
  quizSettings?: QuizSettings;
  result?: ActivityResult;
  form?: never;
  formResult?: never;
} | {
  form: PublishedForm;
  speedScoring?: never;
  quizSettings?: never;
  formResult?: FormResult;
  question?: never;
  result?: never;
});

export type PublishedActivities = Record<string, PublishedActivity>;

const draftPath = (roomId: string, id: string) => roomPath(roomId) + '/drafts/' + id;
const publishedPath = (roomId: string, id: string) => roomPath(roomId) + '/published/' + id;
export const repliesPath = (roomId: string, id: string) => roomPath(roomId) + '/replies/' + id;
const currentPath = (roomId: string) => roomPath(roomId) + '/currentActivityId';
const assignmentPath = (roomId: string, id: string) => roomPath(roomId) + '/formAssignments/' + id;
const progressBaselinePath = (id: string) => roomPath(id) + '/progressMemberBaseline';
const optionVisibilityPath = (id: string) => roomPath(id) + '/showOptionCounts';
const resultVisibilityPath = (id: string) => roomPath(id) + '/resultDisplay';
const responseCountPath = (roomId: string, id: string) => roomPath(roomId) + '/responseCounts/' + id;
const optionCountsPath = (roomId: string, id: string) => roomPath(roomId) + '/optionCounts/' + id;
const groupsPath = (roomId: string) => roomPath(roomId) + '/quizGroups';

export function watchQuizGroups(db: Database, roomId: string, receive: (groups: Record<string, QuizGroup>) => void, error: (reason: Error) => void) {
  return onValue(ref(db, groupsPath(roomId)), snap => receive(snap.val() ?? {}), error);
}

export async function saveQuizGroup(db: Database, roomId: string, id: string, group: QuizGroup): Promise<void> {
  const target = ref(db, groupsPath(roomId) + '/' + id);
  const previous: QuizGroup | null = group.revision > 1 ? (await get(target)).val() : null;
  const afterOrder = previous?.afterOrder ?? (orderedDrafts((await get(ref(db, roomPath(roomId) + '/drafts'))).val() ?? {}).at(-1)?.order ?? -1);
  try { await set(target, {...group, afterOrder, createdAt: previous?.createdAt ?? serverTimestamp()}); } catch (reason) {
    if ((await get(target)).child('saveId').val() !== group.saveId) throw reason;
  }
}

export async function deleteQuizGroup(db: Database, roomId: string, id: string, saveId: string): Promise<void> {
  const target = ref(db, groupsPath(roomId) + '/' + id);
  // A concurrent edit changes saveId. The database separately guards against a concurrent start.
  const result = await runTransaction(target, (current: QuizGroup | null) =>
    !current || current.saveId === saveId ? null : undefined, {applyLocally: false});
  if (!result.committed) throw new Error('這組競答已更新，請重新確認移除。');
}

export async function publishQuizGroupItem(db: Database, roomId: string, groupId: string, group: QuizGroup, id: string, autoAfter?: string): Promise<void> {
  const item = group.items[id];
  if (!item || !isQuizQuestion(item.question)) throw new Error('找不到這組競答的題目。');
  const drafts: RoomDrafts = (await get(ref(db, roomPath(roomId) + '/drafts'))).val() ?? {};
  const draft = {order: (orderedDrafts(drafts).at(-1)?.order ?? -1) + 1, question: item.question};
  const quizGroup = {id: groupId, title: group.title, number: item.order + 1, total: group.total, revision: group.revision};
  await writeRound(db, roomId, [{...draft, id}], {speedScoring: true, quizGroup, autoAfter,
    quizSettings: {...group.settings, ...item.scoring, seconds: item.question.seconds || group.settings.seconds}, additions: {[draftPath(roomId, id)]: draft}});
}

export function watchRoomDrafts(db: Database, roomId: string, receive: (drafts: RoomDrafts) => void, error: (reason: Error) => void) {
  return onValue(ref(db, roomPath(roomId) + '/drafts'), snap => receive(snap.val() ?? {}), error);
}

export function watchPublishedActivities(db: Database, roomId: string, receive: (activities: PublishedActivities) => void, error: (reason: Error) => void) {
  return onValue(ref(db, roomPath(roomId) + '/published'), snap => receive(snap.val() ?? {}), error);
}

export function watchCurrentActivityId(db: Database, roomId: string, receive: (id: string | null) => void, error: (reason: Error) => void) {
  return onValue(ref(db, currentPath(roomId)), snap => receive(snap.val()), error);
}

export function watchPublishedActivity(db: Database, roomId: string, id: string, receive: (value: PublishedActivity | null) => void, error: (reason: Error) => void) {
  return onValue(ref(db, publishedPath(roomId, id)), snap => receive(snap.val()), error);
}

export function watchReplies(db: Database, roomId: string, id: string, receive: (value: ActivityResponses) => void, error: (reason: Error) => void) {
  return onValue(ref(db, repliesPath(roomId, id)), snap => receive(snap.val() ?? {}), error);
}

export function watchOwnReply(db: Database, roomId: string, id: string, uid: string, receive: (response: ActivityResponse | null) => void, error: (reason: Error) => void) {
  return onValue(ref(db, repliesPath(roomId, id) + '/' + uid), snap => receive(snap.val()), error);
}

export function watchProgressBaseline(db: Database, roomId: string, receive: (baseline: number | null) => void, error: (reason: Error) => void) {
  return onValue(ref(db, progressBaselinePath(roomId)), snap => receive(snap.val()), error);
}

export function watchOptionVisibility(db: Database, roomId: string, receive: (visible: boolean) => void, error: (reason: Error) => void) {
  return onValue(ref(db, optionVisibilityPath(roomId)), snap => receive(snap.val() === true), error);
}

export function watchProgressMemberCount(db: Database, roomId: string, receive: (count: number | null) => void) {
  return onValue(ref(db, roomMemberCountPath(roomId)), snap => receive(snap.val() ?? 0), () => receive(null));
}

export function watchResponseCount(db: Database, roomId: string, id: string, receive: (count: number | null) => void) {
  return onValue(ref(db, responseCountPath(roomId, id)), snap => receive(snap.val() ?? 0), () => receive(null));
}

export function watchOptionCounts(db: Database, roomId: string, id: string, receive: (counts: ActivityOptionCounts | null) => void) {
  return onValue(ref(db, optionCountsPath(roomId, id)), snap => receive(snap.val() ?? {}), () => receive(null));
}

export function watchResultVisibility(db: Database, roomId: string, receive: (value: DisplayOptions) => void) {
  return onValue(ref(db,resultVisibilityPath(roomId)), snap => receive(snap.val() ?? defaultDisplay),
    () => receive(defaultDisplay));
}

export interface RoomDisplay {
  submissions: boolean;
  optionCounts: boolean;
  online: {projection: boolean; waiting: boolean};
  results: DisplayOptions;
}

export async function readRoomDisplay(db: Database, roomId: string): Promise<RoomDisplay> {
  const [baseline, options, online, results] = await Promise.all([
    get(ref(db,progressBaselinePath(roomId))), get(ref(db,optionVisibilityPath(roomId))),
    get(ref(db,roomPath(roomId)+'/onlineVisibility')), get(ref(db,resultVisibilityPath(roomId)))
  ]);
  return {
    submissions: baseline.exists(), optionCounts: options.val() === true,
    online: {projection: online.child('projection').val() === true, waiting: online.child('waiting').val() === true},
    results: {...defaultDisplay,...results.val()}
  };
}

export async function setProgressVisibility(db: Database, roomId: string, settings: Partial<RoomDisplay>): Promise<void> {
  const changes: Record<string,unknown> = {};
  let baseline: number | null = null;
  if (settings.submissions) {
    const members = (await get(ref(db, roomPath(roomId) + '/members'))).val() as Record<string, Member> | null;
    baseline = Object.values(members ?? {}).filter(member => !member.progressCounted).length;
  }
  if (settings.submissions !== undefined) changes[progressBaselinePath(roomId)] = baseline;
  if (settings.optionCounts !== undefined) changes[optionVisibilityPath(roomId)] = settings.optionCounts;
  if (settings.online) {
    for (const [key,value] of Object.entries(settings.online)) changes[roomPath(roomId)+'/onlineVisibility/'+key] = value;
  }
  if (settings.results) changes[resultVisibilityPath(roomId)] = settings.results;
  try {
    if (Object.keys(changes).length) await update(ref(db), changes);
  } catch (error) {
    if (isPermissionDenied(error)) throw new Error('無法儲存顯示設定。請確認房間管理權限，並在 Firebase 發布最新版資料庫規則。');
    throw error;
  }
}

export function watchServerOffset(db: Database, receive: (offset: number) => void) {
  return onValue(ref(db, '.info/serverTimeOffset'), snap => receive(snap.val() ?? 0));
}

export function activityQuestions(activity: PublishedActivity, id: string): Array<{id: string; question: PublicQuestion}> {
  if (!activity.form) return [{id, question: activity.question}];
  return Object.entries(activity.form.questions).map(([id, item]) => ({id, ...item})).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

// Preserve private settings. Only the published list can gain options during a round.
export function questionWithLiveOptions(draft: Question, live: PublicQuestion): Question {
  if (!live.allowNewOptions) return draft;
  return live.kind === 'multi' ? {...draft, spec:live.spec} : {...draft, options:live.options};
}

export function hasOptionSpace(question: PublicQuestion) {
  return !!question.allowNewOptions && (question.kind === 'poll' ? Object.keys(question.options ?? {}).length < optionKeys.length :
    question.kind === 'multi' && (question.spec?.items?.length ?? 0) < 20);
}

// Claim just the next empty slot. Simultaneous additions retry against the new list,
// without ever rewriting the question, other learners' options or the teacher's draft.
export async function addSharedOption(db: Database, room: string, id: string, item: string, raw: string) {
  const label = raw.trim();
  if (!label || label.length > 180) throw new Error('請輸入 1 至 180 個字元的選項。');
  const path = publishedPath(room, id) + (item === id ? '/question' : '/form/questions/' + item + '/question');
  for (let attempt = 0; attempt < 20; attempt++) {
    const question: PublicQuestion | null = (await get(ref(db, path))).val();
    if (!question?.allowNewOptions) throw new Error('本題未開放新增選項。');
    const multi = question.kind === 'multi';
    const values = multi ? question.spec!.items! : Object.values(question.options!);
    const index = values.findIndex(value => value.trim().toLowerCase() === label.toLowerCase());
    const key = (i: number) => multi ? String(i + 1) : optionKeys[i];
    if (index !== -1) return key(index);
    if (!hasOptionSpace(question)) throw new Error('選項已滿。');
    const n = values.length;
    const slot = ref(db, path + (multi ? '/spec/items/' + n : '/options/' + key(n)));
    const result = await runTransaction(slot, current => current == null ? label : undefined, {applyLocally: false});
    if (result.committed) return key(n);
  }
  throw new Error('選項已變更，請再試一次。');
}

export function publishedInOrder(activities: PublishedActivities) {
  return Object.entries(activities).sort(([aId, a], [bId, b]) => a.openedAt - b.openedAt || aId.localeCompare(bId));
}

export function usedDraftIds(activities: PublishedActivities): Set<string> {
  return new Set(Object.entries(activities).flatMap(([id, activity]) => activity.form ? Object.keys(activity.form.questions) : [id]));
}

export function questionResponse(response: ActivityResponse, questionId: string): QuestionReply | undefined {
  if ('value' in response) return response;
  return response.answers[questionId];
}

export function activityStartedAt(activity: PublishedActivity): number {
  return activity.resumedAt ?? activity.openedAt;
}

export function repliesToQuestion(replies: ActivityResponses, id: string, question?: PublicQuestion): Record<string, QuestionReply> {
  const rows: Record<string, QuestionReply> = {};
  for (const [uid, response] of Object.entries(replies)) {
    const answer = questionResponse(response, id);
    if (!answer || (question?.spec && answerProblem(question, decodeFields(answer.value)))) continue;
    if (question && needsOtherText(question, answer.value) && !answer.other?.trim()) continue;
    rows[uid] = answer;
  }
  return rows;
}

export async function saveRoomDraft(db: Database, roomId: string, {order, question}: RoomDraft, id = newActivityId()): Promise<void> {
  await set(ref(db, draftPath(roomId, id)), {order, question: cleanQuestion(question)});
}

export async function bringQuestionsIntoRoom(db: Database, roomId: string, questions: Question[]): Promise<void> {
  const [drafts, published] = await Promise.all([
    get(ref(db, roomPath(roomId) + '/drafts')), get(ref(db, roomPath(roomId) + '/published'))
  ]);
  const existing = orderedDrafts(drafts.val() ?? {});
  const used = usedDraftIds(published.val() ?? {});
  if (!questions.length || existing.filter(item => !used.has(item.id)).length + questions.length > maxSetQuestions) {
    throw new Error('待發布清單最多可放 60 題。');
  }
  const start = (existing.at(-1)?.order ?? -1) + 1;
  const additions = Object.fromEntries(questions.map((question, index) => [
    draftPath(roomId, newActivityId()), {order: start + index, question: cleanQuestion(question)}
  ]));
  await update(ref(db), additions);
}

export function deleteRoomDraft(db: Database, roomId: string, id: string): Promise<void> {
  return remove(ref(db, draftPath(roomId, id)));
}

export function reorderRoomDrafts(db: Database, roomId: string, drafts: Array<RoomDraft & {id: string}>, startOrder: number): Promise<void> {
  const changes = Object.fromEntries(drafts.map(({id}, index) => [draftPath(roomId, id) + '/order', startOrder + index]));
  return update(ref(db), changes);
}

type FormSettings = {title: string; seconds: number};

async function supportsRules(db: Database, capability:'replyTiming'|'feedback'): Promise<boolean> {
  // The reader permission identifies the rules version, including when the capability path is empty.
  try {
    await get(ref(db, databaseRoot + '/capabilities/' + capability));
    return true;
  } catch (error) {
    if (isPermissionDenied(error)) return false;
    throw error;
  }
}

async function writeRound(
  db: Database, roomId: string, drafts: Array<RoomDraft & {id: string}>,
  {form, additions = {}, reissuedFrom, speedScoring = false, quizSettings, autoAfter, quizGroup}: {
    quizGroup?: QuizGroupRound;
    form?: FormSettings; additions?: Record<string, RoomDraft>; reissuedFrom?: string; speedScoring?: boolean; quizSettings?: QuizSettings; autoAfter?: string;
  } = {}
): Promise<void> {
  if (!drafts.length || (form && drafts.length < 2)) throw new Error('一張表單至少要選兩題。');
  const id = form ? newActivityId() : drafts[0].id;
  const question = publicQuestion(drafts[0].question);
  if (speedScoring && !isQuizQuestion(drafts[0].question)) throw new Error('限時競答需要有正解的單選題或多選題。');
  if (speedScoring) {
    delete question.otherOption;
    delete question.reason;
    delete question.confidence;
  }
  if (quizSettings && !validQuizSettings(quizSettings)) throw new Error('請確認競答的秒數、配分和速度權重。');
  const snapshot = form ? {
    form: {...form, questions: Object.fromEntries(drafts.map(({id, question}, order) => [id, {order, question: publicQuestion(question)}]))}
  } : speedScoring ? {speedScoring: true, ...(quizSettings ? {quizSettings} : {}), question: {...question, seconds: quizSettings?.seconds ?? (question.seconds || defaultQuizSettings.seconds)}} : {question};
  const assignments = form ? Object.fromEntries(drafts.map(draft => [assignmentPath(roomId, draft.id), id])) : {};
  const [trackReplyTiming, clearDisplay] = await Promise.all([supportsRules(db,'replyTiming'), clearShowcaseChanges(db, roomId)]);
  try {
    await update(ref(db), {
      ...additions,
      ...assignments,
      ...clearDisplay,
      [currentPath(roomId)]: id,
      [publishedPath(roomId, id)]: {...snapshot, openedAt: serverTimestamp(), trackResponses: true, ...(trackReplyTiming ? {trackReplyTiming} : {}),
        ...(speedScoring ? {} : {trackOptions: true}), ...(reissuedFrom ? {reissuedFrom} : {}), ...(autoAfter ? {autoAfter} : {}), ...(quizGroup ? {quizGroup} : {})}
    });
  } catch (error) {
    if ((await get(ref(db, currentPath(roomId)))).val() !== id) throw error;
  }
  returnToClass(db,roomId);
}

// A question from the audience becomes its own ungraded round. No author metadata is copied.
export async function publishAudienceQuestion(db:Database,room:string,prompt:string,order:number,courseInstructions?:string) {
  const id=newActivityId();
  const question=cleanQuestion({kind:'short',prompt,seconds:0,spec:{version:1},
    ...(courseInstructions ? {notes:{courseInstructions}} : {})});
  const draft={order,question};
  await writeRound(db,room,[{...draft,id}],{additions:{[draftPath(room,id)]:draft}});
  return id;
}

export async function publishActivity(db: Database, roomId: string, id: string, speedScoring: boolean | QuizSettings = false, autoAfter?: string): Promise<void> {
  const draft: RoomDraft | null = (await get(ref(db, draftPath(roomId, id)))).val();
  if (!draft) throw new Error('找不到要發布的題目。');
  await writeRound(db, roomId, [{id, ...draft}], {speedScoring: !!speedScoring, quizSettings: typeof speedScoring === 'object' ? speedScoring : undefined, autoAfter});
}

export async function publishActivityForm(db: Database, roomId: string, ids: string[], title: string, seconds: number): Promise<void> {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Error('作答秒數須為 0 至 3,600 的整數。');
  const selected = new Set(ids);
  const drafts: RoomDrafts = (await get(ref(db, roomPath(roomId) + '/drafts'))).val() ?? {};
  const items = orderedDrafts(drafts).filter(item => selected.has(item.id));
  if (items.length !== selected.size || items.length > maxSetQuestions) throw new Error('請確認選擇的題目仍在房間內。');
  await writeRound(db, roomId, items, {form: {title: cleanName(title), seconds}});
}

export async function republishActivity(db: Database, roomId: string, previousId: string, onlyQuestion?: string): Promise<void> {
  const [published, sourceDrafts] = await Promise.all([
    get(ref(db, publishedPath(roomId, previousId))), get(ref(db, roomPath(roomId) + '/drafts'))
  ]);
  const previous: PublishedActivity | null = published.val();
  if (!previous?.closedAt) throw new Error('請先停止舊輪次的作答。');
  if (previous.speedScoring) throw new Error('限時競答的輪次已計分，請另選新題。');
  const current: RoomDrafts = sourceDrafts.val() ?? {};
  const existing = orderedDrafts(current);
  const questions = activityQuestions(previous, previousId).filter(item => !onlyQuestion || item.id === onlyQuestion);
  if (!questions.length) throw new Error('找不到要重新發布的題目。');
  const start = (existing.at(-1)?.order ?? -1) + 1;
  const drafts = questions.map(({id}, index) => {
    const source = current[id];
    if (!source) throw new Error('找不到原題的設定。');
    return {id: newActivityId(), order: start + index, question: source.question};
  });
  const additions = Object.fromEntries(drafts.map(({id, order, question}) => [draftPath(roomId, id), {order, question}]));
  const form = !onlyQuestion && previous.form ? {title: previous.form.title, seconds: previous.form.seconds} : undefined;
  await writeRound(db, roomId, drafts, {form, additions, reissuedFrom: previousId});
}

export async function reopenActivity(db: Database, roomId: string, id: string): Promise<void> {
  const path = publishedPath(roomId, id);
  const previous = (await get(ref(db, path))).val() as PublishedActivity | null;
  if (!previous?.closedAt) throw new Error('請先停止作答。');
  if (previous.speedScoring) throw new Error('限時競答每題只開放一次。');
  const tasks = roomPath(roomId) + '/aiTasks/' + id;
  const hadTasks = (await get(ref(db,tasks))).exists();
  try {
    await update(ref(db), {
      ...await clearShowcaseChanges(db, roomId),
      ...(hadTasks ? {[tasks]:null} : {}),
      [currentPath(roomId)]: id, [path + '/resumedAt']: serverTimestamp(), [path + '/closedAt']: null,
      [path + '/result']: null, [path + '/formResult']: null,
      ...(previous.hiddenResultForClose ? {[path + '/hiddenResultForClose']: null} : {})
    });
  } catch (error) {
    const [round, current] = await Promise.all([get(ref(db, path)), get(ref(db, currentPath(roomId)))]);
    if (current.val() !== id || round.hasChild('closedAt') || (round.child('resumedAt').val() ?? 0) <= (previous.resumedAt ?? 0)) throw error;
  }
  returnToClass(db,roomId);
}

export async function closeActivity(db: Database, roomId: string, id: string, deadline?: number): Promise<void> {
  const closedAt = ref(db, publishedPath(roomId, id) + '/closedAt');
  try {
    await set(closedAt, deadline ?? serverTimestamp());
  } catch (error) {
    if (!(await get(closedAt)).exists()) throw error;
  }
}

export function resultDisplayEnded(round: PublishedActivity): boolean {
  return round.closedAt !== undefined && round.hiddenResultForClose === round.closedAt;
}

// Replace every public display in one write, without closing an open question or deleting results.
export async function replaceRoomDisplay(db:Database,room:string,answer?:SharedAnswer) {
  const path=roomPath(room);
  const [changes,phase,current,ranking]=await Promise.all([
    clearShowcaseChanges(db,room),get(ref(db,path+'/state/phase')),
    get(ref(db,currentPath(room))),get(ref(db,path+'/speedLeaderboard/cutoff'))
  ]);
  if (!phase.exists()) throw new Error('找不到這個房間。');
  const updates:Record<string,unknown>={...changes};
  if (answer) {
    if (phase.val()!=='active') throw new Error('房間已停止。');
    updates[aiAnswerPath(room)]=answer;
  }
  if (ranking.exists()) updates[path+'/speedLeaderboard']=null;
  if (phase.val()==='active' && current.exists()) {
    const roundPath=publishedPath(room,current.val());
    const round:PublishedActivity|null=(await get(ref(db,roundPath))).val();
    if (round?.closedAt && (round.result || round.formResult) && !resultDisplayEnded(round)) {
      updates[roundPath+'/hiddenResultForClose']=round.closedAt;
    }
  }
  if (Object.keys(updates).length) await update(ref(db),updates);
  if (answer) returnToClass(db,room);
}

export async function endResultDisplay(db: Database, roomId: string, id: string, closedAt: number): Promise<void> {
  await update(ref(db), {
    ...await clearShowcaseChanges(db, roomId),
    [publishedPath(roomId, id) + '/hiddenResultForClose']: closedAt
  });
  returnToClass(db,roomId);
}

export function summarizeReplies(
  question: Question, replies: Record<string, QuestionReply>, revealAnswer = false, audience?: number, points = question.points, edits?: Map<string,string>
): ActivityResult {
  const values = Object.values(replies).filter(r => !question.spec || !answerProblem(question,decodeFields(r.value)));
  const summary = summarizeFormat(question,values.map(v => v.value),edits);
  const counts = question.options ? Object.fromEntries(Object.keys(question.options).map(key => [key, 0])) : undefined;
  if (counts) {
    for (const {value} of values) {
      if (Object.hasOwn(counts, value)) counts[value]++;
    }
  }
  return {
    total: values.length,
    ...(summary ? {summary:JSON.stringify(summary)} : {}),
    ...(audience === undefined ? {} : {audience}),
    ...(counts ? {counts} : {}),
    ...(revealAnswer && question.correct ? {correct: question.correct, points} : {})
  };
}

export interface Replay {
  round:string;
  question:string;
  closedAt:number;
  whole:boolean;
  personal:boolean;
}

export function resolveReplay(info: Replay | null, round: PublishedActivity | null | undefined) {
  if (!info || !round || round.closedAt !== info.closedAt) return null;
  const items = activityQuestions(round, info.round);
  const index = items.findIndex(item => item.id === info.question);
  if (index < 0) return null;
  const result = round.form ? round.formResult?.questions[info.question] : round.result;
  return {info, item: items[index], result, round, number: round.form ? index + 1 : null};
}

export function publishActivityResult(db: Database, roomId: string, id: string, revealAnswer: boolean, showAgain = false, edits: WordEdits = {}) {
  return releaseResult(db, roomId, id, {revealAnswer, showAgain, edits});
}

export function replayActivityResult(db: Database, roomId: string, replay: Replay) {
  return releaseResult(db, roomId, replay.round, {revealAnswer:false, replay});
}

export async function endReplay(db: Database, roomId: string) {
  const changes = await clearShowcaseChanges(db,roomId);
  if (changes[roomPath(roomId)+'/feedbackReplay'] === null) {
    await update(ref(db),changes);
    returnToClass(db,roomId);
  }
}

interface ResultOptions {
  revealAnswer: boolean;
  references?: Record<string,boolean>;
  showAgain?: boolean;
  edits?: WordEdits;
  replay?: Replay;
  presentation?: {closedAt:number; question:string; showcase?:ShowcaseSelection};
}

// Switching between the current round, an earlier question and a gallery is a single room update.
export function presentActivityResult(db:Database, room:string, id:string, options:ResultOptions & {
  presentation:NonNullable<ResultOptions['presentation']>
}) {
  return releaseResult(db,room,id,{...options,showAgain:!options.replay});
}

export function resultHasKey(round:PublishedActivity, question?:string):boolean {
  if (!round.form) return !!round.result?.correct;
  return question ? !!round.formResult?.questions[question]?.correct :
    Object.values(round.formResult?.questions ?? {}).some(result=>!!result.correct);
}

export function answerPreference(round:PublishedActivity, question?:string):boolean {
  return !(round.result || round.formResult) || resultHasKey(round,question);
}

// Change just the key and points so a live score distribution, gallery and feedback stay in place.
export async function setResultAnswers(db:Database, room:string, id:string, closedAt:number,
  reveal:boolean, question?:string) {
  const path = publishedPath(room,id);
  const round:PublishedActivity|null = (await get(ref(db,path))).val();
  if (round?.closedAt!==closedAt || !(round.result || round.formResult)) throw new Error('公布結果已變更，請重新確認。');
  const changes=await answerChanges(db,room,id,round,reveal,question);
  if (Object.keys(changes).length) await update(ref(db),changes);
}

async function answerChanges(db:Database, room:string, id:string, round:PublishedActivity, reveal:boolean, question?:string) {
  const changes:Record<string,unknown> = {};
  await Promise.all(activityQuestions(round,id).map(async item=>{
    if ((question && item.id!==question) || resultHasKey(round,item.id)===reveal) return;
    const prefix = publishedPath(room,id)+(round.form ? '/formResult/questions/'+item.id : '/result');
    if (!reveal) {
      changes[prefix+'/correct']=null;
      changes[prefix+'/points']=null;
      if (round.speedScoring) changes[resultLeadersPath(room,id)] = null;
      return;
    }
    const draft:Question|null = (await get(ref(db,draftPath(room,item.id)+'/question'))).val();
    if (!draft?.correct) return;
    if (round.speedScoring) {
      const {resultLeaders} = await import('./speed-leaderboard');
      const leaders = await resultLeaders(db, room, id, round);
      changes[resultLeadersPath(room,id)] = leaders.length ? leaders : null;
    }
    changes[prefix+'/correct'] = draft.correct;
    changes[prefix+'/points'] = round.speedScoring ? quizMaximum(round.quizSettings) : draft.points;
  }));
  return changes;
}

function referencePath(room:string,id:string,round:PublishedActivity,question:string) {
  return publishedPath(room,id)+(round.form ? '/formResult/questions/'+question : '/result')+'/reference';
}

export async function setResultReference(db:Database,room:string,id:string,question:string,closedAt:number,visible:boolean) {
  const round:PublishedActivity|null=(await get(ref(db,publishedPath(room,id)))).val();
  if (round?.closedAt!==closedAt || !(round.form ? round.formResult?.questions[question] : id===question && round.result)) {
    throw new Error('公布結果已變更，請重新確認。');
  }
  const value=visible ? (await get(ref(db,draftPath(room,question)+'/question/notes/reference'))).val() : null;
  if (visible && !value) throw new Error('此題沒有參考答案。');
  await set(ref(db,referencePath(room,id,round,question)),value);
}

async function releaseResult(db: Database, roomId: string, id: string,
  {revealAnswer, references={}, showAgain, edits = {}, replay, presentation}:ResultOptions) {
  const published = await get(ref(db, publishedPath(roomId, id)));
  const round: PublishedActivity | null = published.val();
  if (!round?.closedAt) throw new Error('請先停止作答。');
  const items = activityQuestions(round, id);
  const changes: Record<string, unknown> = {};
  if (presentation || replay) {
    const [floor,answer]=await Promise.all([get(ref(db,floorPath(roomId))),get(ref(db,aiAnswerPath(roomId)+'/id'))]);
    const asking=floor.val();
    if (answer.exists()) changes[aiAnswerPath(roomId)]=null;
    const target=replay ?? {round:id,question:presentation!.question,closedAt:presentation!.closedAt};
    if (asking && !sameFloor(asking,target)) changes[floorPath(roomId)]=null;
  }
  if (presentation) {
    const item = items.find(item=>item.id===presentation.question);
    if (!item || presentation.closedAt!==round.closedAt || (replay && (replay.round!==id || replay.question!==item.id))) {
      throw new Error('題目或收題時間已變更，請重新確認。');
    }
    if (!replay && (await get(ref(db,currentPath(roomId)))).val()!==id) throw new Error('目前題目已變更，請重新確認。');
    changes[roomPath(roomId)+'/feedbackReplay'] = replay ?? null;
    changes[showcasePath(roomId)] = presentation.showcase
      ? buildShowcase(id,round.closedAt,item.id,item.question,presentation.showcase,!!replay) : null;
  }
  if (replay) {
    if (replay.closedAt !== round.closedAt || !items.some(item=>item.id===replay.question)) {
      throw new Error('題目或收題時間已變更，請重新公布統計結果。');
    }
    if (!presentation) changes[showcasePath(roomId)] = null;
    changes[roomPath(roomId) + '/feedbackReplay'] = replay;
    const current = (await get(ref(db,currentPath(roomId)))).val();
    if (current && current !== id) {
      // Replace a visible result, so ending this one cannot reveal it again.
      // An open question keeps its answers, deadline and position.
      const path = publishedPath(roomId,current);
      const active: PublishedActivity | null = (await get(ref(db,path))).val();
      if (active?.closedAt && (active.result || active.formResult) && !resultDisplayEnded(active)) {
        changes[path + '/hiddenResultForClose'] = active.closedAt;
      }
    }
    if (!presentation && (round.result || round.formResult)) return update(ref(db),changes);
    if (current === id && !presentation) throw new Error('請從目前題目按「公布統計結果」。');
  }
  const path = publishedPath(roomId, id);
  const reshow = showAgain && resultDisplayEnded(round);
  if (reshow) changes[path + '/hiddenResultForClose'] = null;
  // Retain the original audience, moderated words and live grades when switching displays.
  if (presentation && (round.result || round.formResult) && !Object.keys(edits).length) {
    if (reshow && round.result?.advanceStartedAt) changes[path + '/result/advanceStartedAt'] = null;
    const keys=await answerChanges(db,roomId,id,round,revealAnswer,replay?.question);
    await Promise.all(items.map(async item=>{
      if ((replay && replay.question!==item.id) || references[item.id]===undefined) return;
      const value=references[item.id] ? (await get(ref(db,draftPath(roomId,item.id)+'/question/notes/reference'))).val() : null;
      changes[referencePath(roomId,id,round,item.id)]=value;
    }));
    await update(ref(db),{...changes,...keys});
    returnToClass(db,roomId);
    return;
  }
  const wordPath = roomPath(roomId) + '/wordEdits/' + id;
  const clouds = items.filter(item => item.question.kind === 'cloud');
  const [privateDrafts, responses, members, savedWords] = await Promise.all([
    Promise.all(items.map(item => get(ref(db, draftPath(roomId, item.id))))),
    get(ref(db, repliesPath(roomId, id))),
    round.form ? Promise.resolve(null) : get(ref(db, roomPath(roomId) + '/members')),
    clouds.length ? get(ref(db, wordPath)) : null
  ]);
  // Reload word moderation even if the teacher releases again before the UI listener is ready.
  const moderation = parseWordEdits(savedWords?.val() ?? null);
  for (const item of clouds) {
    if (edits[item.id]) moderation[item.id] = new Map([...(moderation[item.id] ?? []), ...edits[item.id]]);
  }
  const replies: ActivityResponses = responses.val() ?? {};
  const total = Object.keys(replies).length;
  const manual = privateDrafts.some(s=>s.child('question/manualPoints').exists()) && await supportsRules(db,'feedback');
  const grades: TeacherGrades = manual ? (await get(ref(db,gradePath(roomId,id)))).val() ?? {} : {};
  const versions = new Map<string,Record<string,number>>();
  const results = items.map((item, index) => {
    const draft: RoomDraft | null = privateDrafts[index].val();
    if (!draft) throw new Error('找不到原題設定，請重新整理。');
    const valid = repliesToQuestion(replies, item.id, item.question);
    const reveal = presentation && replay && item.id!==replay.question ? resultHasKey(round,item.id) : revealAnswer;
    const result = summarizeReplies(questionWithLiveOptions(draft.question,item.question), valid, reveal, round.form ? total : members?.size,
      round.speedScoring ? quizMaximum(round.quizSettings) : undefined, moderation[item.id]);
    const saved=round.form ? round.formResult?.questions[item.id] : round.result;
    const showReference=replay && replay.question!==item.id ? !!saved?.reference :
      references[item.id] ?? (saved ? !!saved.reference : draft.question.shareReference);
    if (showReference && draft.question.notes?.reference) result.reference=draft.question.notes.reference;
    if (manual && draft.question.manualPoints) {
      const stamps = responseVersions(valid);
      versions.set(item.id,stamps);
      result.scoreDistribution = scoreDistribution(draft.question.manualPoints,round.closedAt!,stamps,grades[item.id],draft.question.scoreStep);
    }
    return result;
  });
  if (round.speedScoring) {
    const {resultLeaders} = await import('./speed-leaderboard');
    const leaders = results[0].correct ? await resultLeaders(db, roomId, id, round) : [];
    changes[resultLeadersPath(roomId,id)] = leaders.length ? leaders : null;
  }
  const result = round.form
    ? {formResult: {total, questions: Object.fromEntries(items.map((item, index) => [item.id, results[index]])), basedOnClose: round.closedAt}}
    : {result: {...results[0], basedOnClose: round.closedAt}};
  if (Object.keys(edits).length && clouds.length) {
    changes[wordPath] = JSON.stringify(Object.fromEntries(Object.entries(moderation).map(([key, values]) => [key, [...values]])));
  }
  for (const [key, value] of Object.entries(result)) changes[path + '/' + key] = value;
  await update(ref(db), changes);
  if (presentation) returnToClass(db,roomId);
  // A grade may have landed while the release was in flight.
  await Promise.all([...versions].map(([question,stamps])=>
    refreshPublishedScores(db,roomId,id,question,round.closedAt!,stamps)));
}

export async function refreshPublishedScores(db: Database, room:string, round:string, question:string,
  closedAt:number, versions?: Record<string,number>) {
  const base = publishedPath(room,round);
  const form = question !== round;
  const address = ref(db,base+(form ? '/formResult/questions/'+question : '/result')+'/scoreDistribution');
  const hold = onValue(address,()=>{},()=>{});
  try {
    // Compare the public snapshot before replacing it. Concurrent workers recompute on conflicts.
    for (let attempt=0;attempt<5;attempt++) {
      const before:ScoreDistribution|null = (await get(address)).val();
      if (!before || before.closedAt!==closedAt) return;
      if (!versions) {
        const answers = (await get(ref(db,repliesPath(room,round)))).val() ?? {};
        const source = (await get(ref(db,draftPath(room,question)+'/question'))).val();
        versions = responseVersions(repliesToQuestion(answers,question,source));
      }
      const grades = (await get(ref(db,gradePath(room,round)+'/'+question))).val() ?? {};
      const next = scoreDistribution(before.maximum,closedAt,versions,grades,before.scoreStep);
      const matches = (v:ScoreDistribution|null) => v?.closedAt===closedAt && v.maximum===before.maximum && v.scoreStep===before.scoreStep &&
        Object.keys(v.counts ?? {}).length===Object.keys(before.counts ?? {}).length &&
        Object.entries(before.counts ?? {}).every(([k,n])=>v.counts?.[k]===n);
      if (matches(next)) return;
      const saved = await runTransaction(address, current=>matches(current) ? next : undefined,{applyLocally:false});
      if (saved.committed) return;
    }
    throw new Error('成績已登記，請重新公布統計結果以更新分布。');
  } finally { hold(); }
}

function optionCountChanges(
  roomId: string, id: string, activity: PublishedActivity, answers: string | Record<string, string>, previous: ActivityResponse | null
): Record<string, ReturnType<typeof increment>> {
  const changes: Record<string, ReturnType<typeof increment>> = {};
  if (!activity.trackOptions) return changes;
  for (const {id: questionId, question} of activityQuestions(activity, id)) {
    const next = typeof answers === 'string' ? answers : answers[questionId];
    if (!question.options || !next || !Object.hasOwn(question.options, next)) continue;
    const old = previous ? questionResponse(previous, questionId)?.value : undefined;
    if (old === next) continue;
    const questionPath = optionCountsPath(roomId, id) + '/' + questionId + '/';
    changes[questionPath + next] = increment(1);
    if (old) changes[questionPath + old] = increment(-1);
  }
  return changes;
}

export async function submitActivityResponse(
  db: Database, roomId: string, id: string, uid: string, value: string | Record<string, string>,
  activity: PublishedActivity, previous: ActivityResponse | null, durations: Record<string, number> = {}, extras: Record<string, ResponseExtras> = {}
): Promise<void> {
  validateReplies(activity, id, value, extras);
  const path = repliesPath(roomId, id) + '/' + uid;
  const response = ref(db, path);
  const receivedAt = serverTimestamp();
  const payload = typeof value === 'string' ? {value, ...extraFields(extras[id]), ...(activity.trackReplyTiming ? {windowOpenedAt: activityStartedAt(activity)} : {})} : {
    answers: Object.fromEntries(Object.entries(value).map(([key, answer]) => [key, {value: answer, receivedAt, ...extraFields(extras[key]), ...(activity.trackReplyTiming && durations[key] !== undefined ? {engagedMs: durations[key]} : {})}]))
  };
  try {
    await update(ref(db), {
      [path]: {...payload, receivedAt},
      ...(activity.trackResponses && !previous ? {[responseCountPath(roomId, id)]: increment(1)} : {}),
      ...optionCountChanges(roomId, id, activity, value, previous)
    });
  } catch (error) {
    const saved = await get(response);
    const matches = typeof value === 'string' ? savedReplyMatches(saved, value, extras[id]) :
      Object.entries(value).every(([key, answer]) => savedReplyMatches(saved.child('answers').child(key), answer, extras[key]));
    if (!matches) throw error;
  }
}

export async function reviseActivityForm(
  db: Database, roomId: string, id: string, uid: string, answers: Record<string, string>,
  activity: PublishedActivity, previous: ActivityResponse, durations: Record<string, number> = {}, extras: Record<string, ResponseExtras> = {}
): Promise<void> {
  validateReplies(activity, id, answers, extras);
  const path = repliesPath(roomId, id) + '/' + uid + '/answers';
  const receivedAt = serverTimestamp();
  try {
    await update(ref(db), {
      ...Object.fromEntries(Object.entries(answers).map(([key, value]) => [path + '/' + key, {value, receivedAt, ...extraFields(extras[key]), ...(activity.trackReplyTiming && durations[key] !== undefined ? {engagedMs: durations[key]} : {})}])),
      ...optionCountChanges(roomId, id, activity, answers, previous)
    });
  } catch (error) {
    const saved = await get(ref(db, path));
    if (!Object.entries(answers).every(([key, value]) => savedReplyMatches(saved.child(key), value, extras[key]))) throw error;
  }
}

export function activityClock(round: PublishedActivity, now: number) {
  const next = round.result?.advanceStartedAt;
  const duration = next ? quizAdvanceSeconds(round.quizSettings) : round.form?.seconds ?? round.question?.seconds;
  if (!duration || (round.closedAt && !next) || resultDisplayEnded(round)) return null;
  const elapsed = now - (next ?? activityStartedAt(round));
  const remaining = Math.max(0, duration * 1000 - elapsed);
  if (!remaining) return null;
  return {next: !!next, seconds: Math.ceil(remaining / 1000), fraction: Math.min(1, remaining / (duration * 1000))};
}

export function secondsRemaining(activity: PublishedActivity, now: number): number | null {
  const seconds = activity.form?.seconds ?? activity.question?.seconds ?? 0;
  return seconds ? Math.max(0, Math.ceil((activityStartedAt(activity) + seconds * 1000 - now) / 1000)) : null;
}

export async function replyDenialMessage(db: Database, roomId: string, id: string, uid: string, serverOffset: number): Promise<string> {
  try {
    const [phase, current, round, own] = await Promise.all([
      get(ref(db, roomPath(roomId) + '/state/phase')), get(ref(db, currentPath(roomId))),
      get(ref(db, publishedPath(roomId, id))), get(ref(db, repliesPath(roomId, id) + '/' + uid))
    ]);
    if (phase.val() === 'ended') return '回覆未送出，這個房間已結束。';
    if (phase.val() !== 'active' || current.val() !== id || !round.exists()) return '回覆未送出，這一題已結束或已換題。';
    const activity: PublishedActivity = round.val();
    if (activity.closedAt || secondsRemaining(activity, Date.now() + serverOffset) === 0) return '回覆未送出，這一題已截止。';
    if (own.exists() && (activity.speedScoring || activity.question?.kind === 'checkin')) return '系統已收到你這一題的作答，每人限答一次。';
    return '這一題仍開放，但資料庫拒絕了回覆。請告知教師檢查此房間的 Firebase 作答規則。';
  } catch (error) {
    return isPermissionDenied(error) ? '目前無法確認你的房間參與資格。請從原邀請連結重新開啟房間。' :
      '無法向伺服器確認這次作答。請確認連線後查看作答狀態。';
  }
}

function validateReplies(activity: PublishedActivity, id: string, answers: string | Record<string,string>, extras: Record<string, ResponseExtras>) {
  for (const item of activityQuestions(activity,id)) {
    const raw = typeof answers === 'string' ? answers : answers[item.id];
    if (raw === undefined) continue;
    if (!activity.speedScoring && needsOtherText(item.question, raw) !== !!extras[item.id]?.other?.trim()) {
      throw new Error('請確認「其他」選項的補充文字。');
    }
    if (!item.question.spec) continue;
    const error = answerProblem(item.question,decodeFields(raw));
    if (error) throw new Error(error);
  }
}

export interface TeacherGrade {score: number; receivedAt: number; aiTask?: string; source?: 'teacher' | 'suggestion'}

// Older unmarked grades could be either manually entered or accepted AI suggestions.
export function gradeLabel(mark: TeacherGrade) {
  if (mark.aiTask || mark.source === 'suggestion') return 'AI 給分';
  return mark.source === 'teacher' ? '教師給分' : '本題得分';
}
export type TeacherGrades = Record<string,Record<string,TeacherGrade>>;
export const gradePath = (room: string, round: string) => roomPath(room) + '/teacherGrades/' + round;

export function replyDetails(question: PublicQuestion, response: QuestionReply) {
  return (response.other ? ' · 其他：' + response.other : '') +
    (response.reason ? ' · 理由：' + response.reason : '') +
    (response.confidence !== undefined ? ' · 信心：' + response.confidence + (question.confidence === 5 ? '/5' : '%') : '');
}
