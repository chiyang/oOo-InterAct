import {cleanFormat, formatLabels, isFormat, type Format, type FormatSpec, type TeachingNotes} from './question-formats';
import {isQuestionImage} from './question-image';
import {scoreSteps, type ScoreStep} from './score-precision';
import {validColor} from './option-colors';
import {databaseRoot} from './config';
import {assessmentOptions, type AssessmentOptions} from './ai-assessment';

export type ActivityKind = 'poll' | 'quiz' | 'rating' | 'checkin' | 'qa' | Format;
const otherLabels = {rating: '評分', checkin: '簽到', qa: '提問', ...formatLabels};
export const questionTypeLabels = {single: '單選題', ...otherLabels};
export type QuestionType = keyof typeof questionTypeLabels;
export const activityLabels: Record<ActivityKind, string> = {
  poll: questionTypeLabels.single, quiz: questionTypeLabels.single, ...otherLabels
};
export const teacherActivityLabels = {
  ...activityLabels, poll: activityLabels.poll + ' · 不計分', quiz: activityLabels.quiz + ' · 自動評分'
};

// Keep the stored kinds used by Firebase rules, published rounds and grading.
export function questionType(kind: ActivityKind): QuestionType {
  return kind === 'poll' || kind === 'quiz' ? 'single' : kind;
}

export function activityKindFor(type: QuestionType, autoGraded: boolean): ActivityKind {
  return type === 'single' ? (autoGraded ? 'quiz' : 'poll') : type;
}

export const activityKinds = Object.keys(activityLabels) as ActivityKind[];
export const optionKeys = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
export const ratingScales = [5, 10] as const;
export type RatingMaximum = typeof ratingScales[number];
export type RatingDisplay = 'numbers' | 'stars';
export const maxSetQuestions = 60;
export {maxImageBytes} from './question-image';

export interface PublicQuestion {
  kind: ActivityKind;
  spec?: FormatSpec;
  material?: string;
  reason?: 'required' | 'optional';
  confidence?: 5 | 100;
  otherOption?: string;
  allowNewOptions?: boolean;
  shuffle?: boolean;
  prompt: string;
  options?: Record<string, string>;
  optionImages?: Record<string,string>;
  optionColors?: 'theme' | Record<string, string>;
  seconds: number;
  image?: string;
  ratingDisplay?: RatingDisplay;
}

export interface Question extends PublicQuestion {
  ai?: AssessmentOptions;
  notes?: TeachingNotes;
  shareReference?: true;
  manualPoints?: number;
  scoreStep?: ScoreStep;
  correct?: string;
  points?: number;
}

export interface BankQuestion extends Question {
  categoryId: string;
}

export interface QuestionSet {
  name: string;
  questionIds: string[];
}

export interface QuestionBank {
  categories?: Record<string, {name: string; instructions?: string}>;
  questions?: Record<string, BankQuestion>;
  sets?: Record<string, QuestionSet>;
}

export interface RoomDraft {
  order: number;
  question: Question;
}

export type RoomDrafts = Record<string, RoomDraft>;

export function optionLabel(question: PublicQuestion, key: string): string {
  const content = question.options?.[key];
  if (content === undefined) return key;
  return question.kind === 'poll' || question.kind === 'quiz' ? key.toUpperCase() + '. ' + content : content;
}

export function displayOptions(question: PublicQuestion) {
  return Object.keys(question.options ?? {}).map(key => [key, optionLabel(question, key)] as const);
}

export function ratingOptions(maximum: RatingMaximum): Record<string, string> {
  return Object.fromEntries(Array.from({length: maximum}, (_, index) => {
    const score = String(index + 1);
    return ['r' + score.padStart(2, '0'), score];
  }));
}

export function ratingMaximum(question: PublicQuestion): RatingMaximum {
  return question.options?.['r10'] === '10' ? 10 : 5;
}

export function ratingUnit(question: PublicQuestion): '分' | '星' {
  return question.ratingDisplay === 'stars' ? '星' : '分';
}

export function cleanName(value: string): string {
  const name = value.trim();
  if (!name || name.length > 100) throw new Error('請輸入 1 至 100 個字元的名稱。');
  return name;
}

export function cleanQuestion(input: Question): Question {
  const {kind, seconds, image, correct, points} = input;
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 1000) throw new Error('請輸入 1 至 1,000 個字元的題目。');
  if (!activityKinds.includes(kind)) throw new Error('請選擇活動類型。');
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Error('作答秒數須為 0 至 3,600 的整數。');
  checkQuestionImages(input);
  const question: Question = {kind, prompt, seconds, ...(image ? {image} : {})};
  if (isFormat(kind)) cleanFormat(input,question);
  if (input.material?.trim()) question.material = input.material.trim().slice(0,8000);
  if (input.reason) question.reason = input.reason;
  if (input.confidence) question.confidence = input.confidence;
  if (input.notes) {
    const notes = Object.entries(input.notes).filter(([,v]) => v?.trim());
    if (notes.length) question.notes = Object.fromEntries(notes);
    if (question.notes?.reference && input.shareReference) question.shareReference=true;
  }
  if (!question.correct && kind !== 'quiz' && input.manualPoints !== undefined) {
    if (!Number.isInteger(input.manualPoints) || input.manualPoints < 1 || input.manualPoints > 100) throw new Error('配分請設定 1 至 100 的整數。');
    question.manualPoints = input.manualPoints;
    if (input.scoreStep !== undefined && input.scoreStep !== 1) {
      if (!scoreSteps.includes(input.scoreStep)) throw new Error('請選擇有效的評分精度。');
      question.scoreStep = input.scoreStep;
    }
  }
  if (kind === 'poll' || kind === 'quiz') {
    if (input.shuffle) question.shuffle = true;
    const pairs = Object.entries(input.options ?? {}).map(([key, value]) => [key, value.trim()] as const);
    if (pairs.length < 2 || pairs.some(([key, value], index) => key !== optionKeys[index] || !value || value.length > 180)) {
      throw new Error('請填寫 2 至 8 個選項，每個選項最多 180 字。');
    }
    question.options = Object.fromEntries(pairs);
    if (input.optionImages) {
      const images = Object.entries(input.optionImages);
      if (images.some(([key,image]) => !Object.hasOwn(question.options!,key) || !image)) {
        throw new Error('請確認選項圖片與大小。');
      }
      if (images.length) question.optionImages = Object.fromEntries(images);
    }
  }
  if (kind === 'rating') {
    question.options = ratingOptions(ratingMaximum(input));
    question.ratingDisplay = input.ratingDisplay ?? 'numbers';
  }
  if (input.allowNewOptions && (kind === 'poll' || kind === 'multi') && !question.correct) {
    question.allowNewOptions = true;
    // An unspecified maximum follows the growing list. Keep an explicit limit fixed.
    if (kind === 'multi' && input.spec?.max == null) delete question.spec!.max;
  }
  if (input.otherOption && ['poll', 'quiz', 'multi'].includes(kind)) {
    const valid = kind === 'multi'
      ? question.spec!.items!.some((_, i) => String(i + 1) === input.otherOption)
      : Object.hasOwn(question.options!, input.otherOption);
    if (!valid) throw new Error('請重新指定需要補充說明的選項。');
    question.otherOption = input.otherOption;
  }
  if ((question.options || question.spec?.items) && input.optionColors) {
    if (input.optionColors === 'theme') question.optionColors = 'theme';
    else {
      const colors = Object.entries(input.optionColors);
      if (colors.some(([key, color]) => !(question.options ? Object.hasOwn(question.options,key) : /^i(0|[1-9]\d?)$/.test(key) && Number(key.slice(1)) < question.spec!.items!.length) || !validColor(color))) {
        throw new Error('請確認選項及其配色。');
      }
      if (colors.length) question.optionColors = Object.fromEntries(colors);
    }
  }
  if (kind === 'quiz') {
    if (!correct || !question.options?.[correct]) throw new Error('請選擇標準答案。');
    if (points === undefined || !Number.isInteger(points) || points < 1 || points > 100) throw new Error('配分須為 1 至 100 的整數。');
    question.correct = correct;
    question.points = points;
  }
  const ai = assessmentOptions(question, input.ai);
  if (input.ai?.directScore && !ai?.directScore) throw new Error('請確認題型支援 AI 評分，並設定 1 至 100 分。');
  if (ai) question.ai = ai;
  return question;
}

export function copySetDrafts(bank: QuestionBank, setId: string, courseInstructions?: string): RoomDrafts {
  const set = bank.sets?.[setId];
  if (!set?.questionIds?.length) throw new Error('找不到這個題組，或題組還沒有題目。');
  return Object.fromEntries(set.questionIds.map((id, order) => {
    const source = bank.questions?.[id];
    if (!source) throw new Error('題組內有題目已不存在，請先回題庫調整。');
    const categoryInstructions = bank.categories?.[source.categoryId]?.instructions;
    const question = cleanQuestion({...source,notes:{...source.notes,categoryInstructions,courseInstructions}});
    return [id, {order, question}];
  }));
}

export function hasLinkedImages(question: Question) {
  const images = [question.image, ...Object.values(question.optionImages ?? {}), ...(question.spec?.media ?? [])];
  return images.every(value => !value || isQuestionImage(value));
}

function checkQuestionImages(question: Question) {
  if (!hasLinkedImages(question)) {
    throw new Error('題目圖片請使用 Google Drive 連結。舊圖請先編輯題目，逐張轉存到 Drive 或移除。');
  }
}

export function publicQuestion(question: Question): PublicQuestion {
  checkQuestionImages(question);
  const {kind, prompt, options, seconds, image, ratingDisplay} = question;
  return {kind, prompt, seconds,
    ...(question.optionImages ? {optionImages:question.optionImages} : {}),
    ...(question.spec ? {spec: question.spec} : {}),
    ...(question.material ? {material: question.material} : {}),
    ...(question.reason ? {reason: question.reason} : {}),
    ...(question.confidence ? {confidence: question.confidence} : {}),
    ...(question.allowNewOptions ? {allowNewOptions: true} : {}),
    ...(question.otherOption ? {otherOption: question.otherOption} : {}),
    ...(question.shuffle ? {shuffle: true} : {}),
    ...(options ? {options} : {}), ...(question.optionColors ? {optionColors: question.optionColors} : {}), ...(image ? {image} : {}),
    ...(kind === 'rating' ? {ratingDisplay: ratingDisplay ?? 'numbers'} : {})};
}

export function orderedDrafts(drafts: RoomDrafts): Array<RoomDraft & {id: string}> {
  return Object.entries(drafts)
    .map(([id, draft]) => ({...draft, id}))
    .sort((first, second) => first.order - second.order || first.id.localeCompare(second.id));
}

export const newActivityId = () => crypto.randomUUID().replaceAll('-', '');
export const bankPath = databaseRoot + '/activityBank';
