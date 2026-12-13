import {get, onValue, ref, runTransaction, set, type Database} from 'firebase/database';
import {newActivityId, type ActivityKind, type PublicQuestion} from './activity-content';
import {answerProblem, decodeFields} from './question-formats';
import {showcasePath} from './rooms';
import {feedbackPath} from './feedback-progress';
import type {ScoreTarget} from './ai-queue';

export const showcaseLetters = 'ABCDEFG';
export const maxShowcaseAnswers = showcaseLetters.length;
export function canShowcase(kind: ActivityKind) {
  return ['qa', 'short', 'essay', 'fill', 'numeric', 'code', 'drawing', 'hotspot', 'annotate',
    'matching', 'order', 'classify', 'allocation'].includes(kind);
}

// Index by display position, so a missing comment never shifts later replies.
export type ShowcaseComments = Partial<Record<number, string>>;
export type ShowcaseScores = Partial<Record<number, number>>;
export interface ShowcaseSelection {
  values: string[];
  names?: string[];
  comments?: ShowcaseComments;
  scores?: ShowcaseScores;
  phones: boolean;
}

export interface AnswerShowcase extends Omit<ShowcaseSelection, 'phones'> {
  id: string;
  activityId: string;
  questionId: string;
  closedAt: number;
  replay?: true;
  during?: string;
  phoneKey?: string;
}

export async function readShowcaseComments(db: Database, target: ScoreTarget,
  selected: {id: string; receivedAt: number}[]): Promise<ShowcaseComments | undefined> {
  const path = feedbackPath(target, true) + '/individual/';
  const comments: ShowcaseComments = {};
  await Promise.all(selected.map(async ({id, receivedAt}, index) => {
    const published = await get(ref(db, path + id));
    const text = published.child('text').val();
    if (published.child('receivedAt').val() === receivedAt && typeof text === 'string' && text.trim()) {
      comments[index] = text;
    }
  }));
  return Object.keys(comments).length ? comments : undefined;
}

export function showcaseName(label?: string) {
  const name = label?.trim();
  return name && name.length <= 120 && !name.includes('@') ? name : '學員';
}

export function showcaseValues(question: PublicQuestion, values: string[]): string[] {
  if (!canShowcase(question.kind) || !values.length || values.length > maxShowcaseAnswers) {
    throw new Error('請選擇 1 至 ' + maxShowcaseAnswers + ' 份可展示的回答。');
  }
  return values.map(value => {
    if (question.kind === 'qa' && value.trim() && value.length <= 1000) return value;
    const fields = decodeFields(value);
    if (!question.spec || answerProblem(question, fields)) throw new Error('作答格式不符，請重新選擇。');
    return JSON.stringify(fields);
  });
}

// Only send the fields shown in the preview. Never attach a participant ID.
export function showAnswers(db: Database, room: string, activityId: string, closedAt: number,
  questionId: string, question: PublicQuestion, selection: ShowcaseSelection, replay = false, during?:string) {
  return set(ref(db,showcasePath(room)), buildShowcase(activityId,closedAt,questionId,question,selection,replay,during));
}

export function buildShowcase(activityId:string, closedAt:number, questionId:string, question:PublicQuestion,
  selection:ShowcaseSelection, replay:boolean, during?:string):AnswerShowcase {
  const {values, phones, names, comments, scores} = selection;
  if (scores && Object.entries(scores).some(([i, score]) => !/^[0-6]$/.test(i) || +i >= values.length ||
      typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100)) {
    throw new Error('分數與回答不符，請重新挑選。');
  }
  if (names && values.length !== names.length) throw new Error('顯示名稱與回答份數不符。');
  if (comments && Object.entries(comments).some(([index, text]) =>
    !/^\d$/.test(index) || +index >= values.length || !text?.trim() || text.length > 4000)) {
    throw new Error('評語與回答不符，請重新挑選。');
  }
  const id = newActivityId();
  return {
    id, activityId, questionId, closedAt, values: showcaseValues(question, values),
    ...(replay ? {replay:true} : {}),
    ...(during ? {during} : {}),
    ...(names ? {names: names.map(showcaseName)} : {}),
    ...(comments ? {comments} : {}),
    ...(scores ? {scores} : {}),
    ...(phones ? {phoneKey: id} : {})
  };
}

export async function changeShowcase(db: Database, room: string, id: string, action: 'stop' | 'phones' | 'screen' | 'hideNames') {
  const target = ref(db, showcasePath(room));
  // A fresh tab's first transaction may see an empty local cache.
  const stop = onValue(target, () => {});
  try {
    await get(target);
    const result = await runTransaction(target, (current: AnswerShowcase | null) => {
      if (!current || current.id !== id) return;
      if (action === 'stop') return null;
      if (action === 'hideNames') {
        const {names, ...anonymous} = current;
        return anonymous;
      }
      const {phoneKey, ...display} = current;
      return action === 'phones' ? {...display, phoneKey: id} : display;
    }, {applyLocally: false});
    if (!result.committed) throw new Error('展示內容已變更，請確認目前的展示狀態。');
  } finally { stop(); }
}

export function watchShowcase(db: Database, room: string, owner: boolean, receive: (data: AnswerShowcase | null) => void) {
  const target = ref(db, showcasePath(room));
  const clear = () => receive(null);
  if (owner) return onValue(target, snapshot => receive(snapshot.val()), clear);
  // The phone can listen to the switch even when access to the actual answers is denied.
  let stop: (() => void) | undefined;
  const reset = () => { stop?.(); stop = undefined; clear(); };
  const off = onValue(ref(db, showcasePath(room) + '/phoneKey'), snapshot => {
    reset();
    const key = snapshot.val();
    if (!key) return;
    stop = onValue(target, data => {
      const display: AnswerShowcase | null = data.val();
      receive(display?.id === key && display?.phoneKey === key ? display : null);
    }, clear);
  }, reset);
  return () => { off(); stop?.(); };
}
