import {get, increment, onValue, ref, remove, serverTimestamp, set, update, type Database} from 'firebase/database';
import {
  cleanName, cleanQuestion, maxSetQuestions, newActivityId, orderedDrafts, publicQuestion,
  type PublicQuestion, type Question, type RoomDraft, type RoomDrafts
} from './activity-content';
import {roomMemberCountPath, roomPath, type Member} from './rooms';

export interface QuestionReply {
  value: string;
  receivedAt: number;
}

export type ActivityResponse = QuestionReply | {answers: Record<string, QuestionReply>; receivedAt: number};
export type ActivityResponses = Record<string, ActivityResponse>;
export type ActivityOptionCounts = Record<string, Record<string, number>>;

export interface ActivityResult {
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
  openedAt: number;
  resumedAt?: number;
  closedAt?: number;
  hiddenResultForClose?: number;
  reissuedFrom?: string;
  trackResponses?: true;
  trackOptions?: true;
}

export type PublishedActivity = RoundTime & ({
  question: PublicQuestion;
  result?: ActivityResult;
  form?: never;
  formResult?: never;
} | {
  form: PublishedForm;
  formResult?: FormResult;
  question?: never;
  result?: never;
});

export type PublishedActivities = Record<string, PublishedActivity>;

const draftPath = (roomId: string, id: string) => roomPath(roomId) + '/drafts/' + id;
const publishedPath = (roomId: string, id: string) => roomPath(roomId) + '/published/' + id;
const repliesPath = (roomId: string, id: string) => roomPath(roomId) + '/replies/' + id;
const currentPath = (roomId: string) => roomPath(roomId) + '/currentActivityId';
const assignmentPath = (roomId: string, id: string) => roomPath(roomId) + '/formAssignments/' + id;
const progressBaselinePath = (id: string) => roomPath(id) + '/progressMemberBaseline';
const responseCountPath = (roomId: string, id: string) => roomPath(roomId) + '/responseCounts/' + id;
const optionCountsPath = (roomId: string, id: string) => roomPath(roomId) + '/optionCounts/' + id;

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

export function watchProgressMemberCount(db: Database, roomId: string, receive: (count: number | null) => void) {
  return onValue(ref(db, roomMemberCountPath(roomId)), snap => receive(snap.val() ?? 0), () => receive(null));
}

export function watchResponseCount(db: Database, roomId: string, id: string, receive: (count: number | null) => void) {
  return onValue(ref(db, responseCountPath(roomId, id)), snap => receive(snap.val() ?? 0), () => receive(null));
}

export function watchOptionCounts(db: Database, roomId: string, id: string, receive: (counts: ActivityOptionCounts | null) => void) {
  return onValue(ref(db, optionCountsPath(roomId, id)), snap => receive(snap.val() ?? {}), () => receive(null));
}

export async function setProgressVisibility(db: Database, roomId: string, enabled: boolean): Promise<void> {
  const setting = ref(db, progressBaselinePath(roomId));
  if (!enabled) {
    await remove(setting);
    return;
  }
  const members = (await get(ref(db, roomPath(roomId) + '/members'))).val() as Record<string, Member> | null;
  const baseline = Object.values(members ?? {}).filter(member => !member.progressCounted).length;
  await set(setting, baseline);
}

export function watchServerOffset(db: Database, receive: (offset: number) => void) {
  return onValue(ref(db, '.info/serverTimeOffset'), snap => receive(snap.val() ?? 0));
}

export function activityQuestions(activity: PublishedActivity, id: string): Array<{id: string; question: PublicQuestion}> {
  if (!activity.form) return [{id, question: activity.question}];
  return Object.entries(activity.form.questions).map(([id, item]) => ({id, ...item})).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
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

export function repliesToQuestion(replies: ActivityResponses, id: string): Record<string, QuestionReply> {
  const rows: Record<string, QuestionReply> = {};
  for (const [uid, response] of Object.entries(replies)) {
    const answer = questionResponse(response, id);
    if (answer) rows[uid] = answer;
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

async function writeRound(
  db: Database, roomId: string, drafts: Array<RoomDraft & {id: string}>, form?: FormSettings,
  additions: Record<string, RoomDraft> = {}, reissuedFrom?: string
): Promise<void> {
  if (!drafts.length || (form && drafts.length < 2)) throw new Error('一張表單至少要選兩題。');
  const id = form ? newActivityId() : drafts[0].id;
  const snapshot = form ? {
    form: {...form, questions: Object.fromEntries(drafts.map(({id, question}, order) => [id, {order, question: publicQuestion(question)}]))}
  } : {question: publicQuestion(drafts[0].question)};
  const assignments = form ? Object.fromEntries(drafts.map(draft => [assignmentPath(roomId, draft.id), id])) : {};
  try {
    await update(ref(db), {
      ...additions,
      ...assignments,
      [currentPath(roomId)]: id,
      [publishedPath(roomId, id)]: {...snapshot, openedAt: serverTimestamp(), trackResponses: true, trackOptions: true, ...(reissuedFrom ? {reissuedFrom} : {})}
    });
  } catch (error) {
    if ((await get(ref(db, currentPath(roomId)))).val() !== id) throw error;
  }
}

export async function publishActivity(db: Database, roomId: string, id: string): Promise<void> {
  const draft: RoomDraft | null = (await get(ref(db, draftPath(roomId, id)))).val();
  if (!draft) throw new Error('找不到要發布的題目。');
  await writeRound(db, roomId, [{id, ...draft}]);
}

export async function publishActivityForm(db: Database, roomId: string, ids: string[], title: string, seconds: number): Promise<void> {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Error('作答秒數須為 0 至 3,600 的整數。');
  const selected = new Set(ids);
  const drafts: RoomDrafts = (await get(ref(db, roomPath(roomId) + '/drafts'))).val() ?? {};
  const items = orderedDrafts(drafts).filter(item => selected.has(item.id));
  if (items.length !== selected.size || items.length > maxSetQuestions) throw new Error('請確認選擇的題目仍在房間內。');
  await writeRound(db, roomId, items, {title: cleanName(title), seconds});
}

export async function republishActivity(db: Database, roomId: string, previousId: string, onlyQuestion?: string): Promise<void> {
  const [published, sourceDrafts] = await Promise.all([
    get(ref(db, publishedPath(roomId, previousId))), get(ref(db, roomPath(roomId) + '/drafts'))
  ]);
  const previous: PublishedActivity | null = published.val();
  if (!previous?.closedAt) throw new Error('請先停止舊輪次的作答。');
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
  await writeRound(db, roomId, drafts, form, additions, previousId);
}

export async function reopenActivity(db: Database, roomId: string, id: string): Promise<void> {
  const path = publishedPath(roomId, id);
  const previous = (await get(ref(db, path))).val() as PublishedActivity | null;
  if (!previous?.closedAt) throw new Error('請先停止作答。');
  try {
    await update(ref(db), {
      [currentPath(roomId)]: id, [path + '/resumedAt']: serverTimestamp(), [path + '/closedAt']: null,
      [path + '/result']: null, [path + '/formResult']: null,
      ...(previous.hiddenResultForClose ? {[path + '/hiddenResultForClose']: null} : {})
    });
  } catch (error) {
    const [round, current] = await Promise.all([get(ref(db, path)), get(ref(db, currentPath(roomId)))]);
    if (current.val() !== id || round.hasChild('closedAt') || (round.child('resumedAt').val() ?? 0) <= (previous.resumedAt ?? 0)) throw error;
  }
}

export async function closeActivity(db: Database, roomId: string, id: string): Promise<void> {
  const closedAt = ref(db, publishedPath(roomId, id) + '/closedAt');
  try {
    await set(closedAt, serverTimestamp());
  } catch (error) {
    if (!(await get(closedAt)).exists()) throw error;
  }
}

export function resultDisplayEnded(round: PublishedActivity): boolean {
  return round.closedAt !== undefined && round.hiddenResultForClose === round.closedAt;
}

export function endResultDisplay(db: Database, roomId: string, id: string, closedAt: number): Promise<void> {
  return set(ref(db, publishedPath(roomId, id) + '/hiddenResultForClose'), closedAt);
}

export function summarizeReplies(question: Question, replies: Record<string, QuestionReply>, revealAnswer = false, audience?: number): ActivityResult {
  const values = Object.values(replies);
  const counts = question.options ? Object.fromEntries(Object.keys(question.options).map(key => [key, 0])) : undefined;
  if (counts) {
    for (const {value} of values) {
      if (Object.hasOwn(counts, value)) counts[value]++;
    }
  }
  return {
    total: values.length,
    ...(audience === undefined ? {} : {audience}),
    ...(counts ? {counts} : {}),
    ...(revealAnswer && question.correct ? {correct: question.correct, points: question.points} : {})
  };
}

export async function publishActivityResult(db: Database, roomId: string, id: string, revealAnswer: boolean, showAgain = false): Promise<void> {
  const published = await get(ref(db, publishedPath(roomId, id)));
  const round: PublishedActivity | null = published.val();
  if (!round?.closedAt) throw new Error('請先停止作答。');
  const items = activityQuestions(round, id);
  const [privateDrafts, responses, members] = await Promise.all([
    Promise.all(items.map(item => get(ref(db, draftPath(roomId, item.id))))),
    get(ref(db, repliesPath(roomId, id))),
    round.form ? Promise.resolve(null) : get(ref(db, roomPath(roomId) + '/members'))
  ]);
  const replies: ActivityResponses = responses.val() ?? {};
  const total = Object.keys(replies).length;
  const results = items.map((item, index) => {
    const draft: RoomDraft | null = privateDrafts[index].val();
    if (!draft) throw new Error('找不到原題設定，請重新整理。');
    return summarizeReplies(draft.question, repliesToQuestion(replies, item.id), revealAnswer, round.form ? total : members?.size);
  });
  const result = round.form
    ? {formResult: {total, questions: Object.fromEntries(items.map((item, index) => [item.id, results[index]])), basedOnClose: round.closedAt}}
    : {result: {...results[0], basedOnClose: round.closedAt}};
  await update(ref(db, publishedPath(roomId, id)), {...result, ...(showAgain && resultDisplayEnded(round) ? {hiddenResultForClose: null} : {})});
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
  activity: PublishedActivity, previous: ActivityResponse | null
): Promise<void> {
  const path = repliesPath(roomId, id) + '/' + uid;
  const response = ref(db, path);
  const receivedAt = serverTimestamp();
  const payload = typeof value === 'string' ? {value} : {
    answers: Object.fromEntries(Object.entries(value).map(([key, answer]) => [key, {value: answer, receivedAt}]))
  };
  try {
    await update(ref(db), {
      [path]: {...payload, receivedAt},
      ...(activity.trackResponses && !previous ? {[responseCountPath(roomId, id)]: increment(1)} : {}),
      ...optionCountChanges(roomId, id, activity, value, previous)
    });
  } catch (error) {
    const saved = await get(response);
    const matches = typeof value === 'string' ? saved.child('value').val() === value :
      Object.entries(value).every(([key, answer]) => saved.child('answers').child(key).child('value').val() === answer);
    if (!matches) throw error;
  }
}

export async function reviseActivityForm(
  db: Database, roomId: string, id: string, uid: string, answers: Record<string, string>,
  activity: PublishedActivity, previous: ActivityResponse
): Promise<void> {
  const path = repliesPath(roomId, id) + '/' + uid + '/answers';
  const receivedAt = serverTimestamp();
  try {
    await update(ref(db), {
      ...Object.fromEntries(Object.entries(answers).map(([key, value]) => [path + '/' + key, {value, receivedAt}])),
      ...optionCountChanges(roomId, id, activity, answers, previous)
    });
  } catch (error) {
    const saved = await get(ref(db, path));
    if (!Object.entries(answers).every(([key, value]) => saved.child(key).child('value').val() === value)) throw error;
  }
}

export function secondsRemaining(activity: PublishedActivity, now: number): number | null {
  const seconds = activity.form?.seconds ?? activity.question?.seconds ?? 0;
  return seconds ? Math.max(0, Math.ceil((activityStartedAt(activity) + seconds * 1000 - now) / 1000)) : null;
}
