import type {QuestionReply} from './activity-session';
import type {PublicQuestion} from './activity-content';
import {isMultiChoice, multiCredit} from './question-formats';

export const speedQuizDefaultSeconds = 20;
export const defaultAdvanceSeconds = 8;
export const speedQuizMaxPoints = 1000;
export const quizModes = {
  classic: {label: 'Classic · 標準競答', weight: 0.5},
  accuracy: {label: 'Accuracy · 正確性優先', weight: 0},
  challenge: {label: 'Speed Challenge · 速度競賽', weight: 0.9},
  none: {label: 'No Score · 不計分', weight: 0}
} as const;
export type QuizMode = keyof typeof quizModes;
export interface QuizSettings {
  mode: QuizMode;
  seconds: number;
  maxPoints: number;
  weight: number;
  frequency: 'manual' | 'each' | 'three' | 'final' | 'off';
  limit: number;
  anonymous: boolean;
  autoAdvance?: boolean;
  advanceSeconds?: number;
  ceremony?: boolean;
}
export const defaultQuizSettings: QuizSettings = {
  mode: 'classic', seconds: speedQuizDefaultSeconds, maxPoints: speedQuizMaxPoints, weight: quizModes.classic.weight,
  frequency: 'manual', limit: 10, anonymous: false, autoAdvance: false, advanceSeconds: defaultAdvanceSeconds, ceremony: true
};

export function validAdvanceSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 3600;
}

export function quizAdvanceSeconds(settings?: QuizSettings): number {
  return validAdvanceSeconds(settings?.advanceSeconds) ? settings.advanceSeconds : defaultAdvanceSeconds;
}

export function validQuizSettings(s: QuizSettings): boolean {
  return Object.hasOwn(quizModes, s.mode) && Number.isInteger(s.seconds) && s.seconds >= 1 && s.seconds <= 3600 &&
    [500, 1000, 2000].includes(s.maxPoints) && Number.isFinite(s.weight) && s.weight >= 0 && s.weight <= 1 &&
    (!['accuracy', 'none'].includes(s.mode) || s.weight === 0) && ['manual', 'each', 'three', 'final', 'off'].includes(s.frequency) &&
    [0, 3, 5, 10].includes(s.limit) && typeof s.anonymous === 'boolean' &&
    (s.advanceSeconds === undefined || validAdvanceSeconds(s.advanceSeconds)) &&
    (s.autoAdvance === undefined || typeof s.autoAdvance === 'boolean') && (s.ceremony === undefined || typeof s.ceremony === 'boolean');
}

export function quizMaximum(settings = defaultQuizSettings): number {
  return settings.mode === 'none' ? 0 : settings.maxPoints;
}

export function quizCredit(question: PublicQuestion, value: string, correct: string): number {
  return isMultiChoice(question) ? multiCredit(question,value,correct) : Number(value === correct);
}

export function speedQuizPoints(
  correct: string, reply: QuestionReply, openedAt: number, question: PublicQuestion | number, closedAt = Infinity, settings = defaultQuizSettings
): number {
  const elapsed = reply.receivedAt - openedAt;
  const seconds = typeof question === 'number' ? question : question.seconds;
  const timeLimit = seconds * 1000;
  if (elapsed < 0 || elapsed >= timeLimit || reply.receivedAt > closedAt) return 0;
  const credit = typeof question === 'number' ? Number(reply.value === correct) : quizCredit(question,reply.value,correct);
  const timeFactor = elapsed < 500 ? 1 : 1 - settings.weight * elapsed / timeLimit;
  return Math.round(quizMaximum(settings) * credit * timeFactor);
}
