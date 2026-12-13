import {optionKeys, hasLinkedImages, cleanName, cleanQuestion, maxSetQuestions, newActivityId, type Question} from './activity-content';
import {answerProblem, isMultiChoice} from './question-formats';
import type {PublishedActivities} from './activity-session';
import {validQuizSettings, type QuizSettings} from './speed-quiz';

export type QuizItemScoring = Pick<QuizSettings, 'mode' | 'weight' | 'maxPoints'>;
export interface QuizGroupPick {id: string; question: Question; source?: string; scoring?: QuizItemScoring}
export interface QuizGroup {
  afterOrder?: number;
  createdAt?: number;
  title: string;
  settings: QuizSettings;
  revision: number;
  saveId: string;
  firstId: string;
  total: number;
  items: Record<string, Omit<QuizGroupPick, 'id'> & {order: number; after?: string}>;
}
export interface QuizGroupRound {id: string; title: string; number: number; total: number; revision: number}

export function isQuizQuestion(question: Question): boolean {
  if (!question.correct) return false;
  if (isMultiChoice(question)) {
    const spec = question.spec;
    return !!spec?.items && !!question.points && !answerProblem(question,[question.correct]) &&
      (question.kind !== 'picture' || spec.media?.length === spec.items.length);
  }
  return question.kind === 'quiz' && !!question.options && Object.hasOwn(question.options, question.correct) && !!question.options[question.correct];
}

export function competitionCopy(source: Question): Question | null {
  if (!hasLinkedImages(source)) return null;
  if (isQuizQuestion(source)) {
    const {reason,confidence,otherOption,...copy} = source;
    return copy;
  }
  const items = source.spec?.items;
  if (!items || !source.correct || source.spec?.multiple || !['picture','binary'].includes(source.kind)) return null;
  const colors = source.optionColors;
  const mapItems = (values:string[]) => Object.fromEntries(values.map((v,i) => [optionKeys[i],v]));
  return cleanQuestion({
    kind:'quiz',prompt:source.prompt,seconds:source.seconds,image:source.image,material:source.material,notes:source.notes,shareReference:source.shareReference,ai:source.ai,
    options:mapItems(items), correct:optionKeys[Number(source.correct)-1], points:source.points,
    optionImages:source.spec?.media ? mapItems(source.spec.media) : undefined, shuffle:source.spec?.shuffle,
    optionColors:typeof colors === 'object'
      ? Object.fromEntries(items.flatMap((_,i) => colors['i'+i] ? [[optionKeys[i],colors['i'+i]]] : [])) : colors
  });
}

export function makeQuizGroup(title: string, settings: QuizSettings, picks: QuizGroupPick[], revision: number): QuizGroup {
  const name = cleanName(title);
  if (!validQuizSettings(settings)) throw new Error('請確認競答設定。');
  if (!picks.length || picks.length > maxSetQuestions) throw new Error('每組競答可選 1 至 ' + maxSetQuestions + ' 題。');
  if (new Set(picks.map(p => p.id)).size !== picks.length || picks.some(p => !/^[a-f0-9]{32}$/.test(p.id) || !isQuizQuestion(p.question))) {
    throw new Error('請選擇已設定正解的單選題或多選題。');
  }
  if (picks.some(p => p.scoring && !validQuizSettings({...settings, ...p.scoring}))) throw new Error('請確認單題的計分設定。');
  return {title: name, settings, revision, saveId: newActivityId(), firstId: picks[0].id, total: picks.length,
    items: Object.fromEntries(picks.map((p, order) => [p.id, {order, question: cleanQuestion(p.question),
      ...(p.source ? {source: p.source} : {}), ...(p.scoring ? {scoring: {...p.scoring}} : {}), ...(order ? {after: picks[order - 1].id} : {})}]))};
}

export function orderedQuizItems(group: QuizGroup) {
  return Object.entries(group.items).map(([id, item]) => ({...item, id})).sort((a, b) => a.order - b.order);
}

export function quizGroupProgress(group: QuizGroup, published: PublishedActivities) {
  const items = orderedQuizItems(group);
  const next = items.find(item => !published[item.id]);
  const issued = items.filter(item => !!published[item.id]);
  return {next, issued: issued.length, closed: issued.filter(item => !!published[item.id].closedAt).length};
}
