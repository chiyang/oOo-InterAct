export type ActivityKind = 'poll' | 'quiz' | 'rating' | 'checkin' | 'qa';
export const activityLabels: Record<ActivityKind, string> = {poll: '投票', quiz: '測驗', rating: '評分', checkin: '簽到', qa: '問答'};
export const activityKinds = Object.keys(activityLabels) as ActivityKind[];
export const optionKeys = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
export const ratingScales = [5, 10] as const;
export type RatingMaximum = typeof ratingScales[number];
export type RatingDisplay = 'numbers' | 'stars';
export const maxSetQuestions = 60;
export const maxImageBytes = 96 * 1024;
export const imagePattern = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

export interface PublicQuestion {
  kind: ActivityKind;
  prompt: string;
  options?: Record<string, string>;
  seconds: number;
  image?: string;
  ratingDisplay?: RatingDisplay;
}

export interface Question extends PublicQuestion {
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
  categories?: Record<string, {name: string}>;
  questions?: Record<string, BankQuestion>;
  sets?: Record<string, QuestionSet>;
}

export interface RoomDraft {
  order: number;
  question: Question;
}

export type RoomDrafts = Record<string, RoomDraft>;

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
  if (image && (image.length > 131100 || !imagePattern.test(image))) throw new Error('請選擇 96 KB 以下的 PNG、JPEG 或 WebP。');
  const question: Question = {kind, prompt, seconds, ...(image ? {image} : {})};
  if (kind === 'poll' || kind === 'quiz') {
    const pairs = Object.entries(input.options ?? {}).map(([key, value]) => [key, value.trim()] as const);
    if (pairs.length < 2 || pairs.some(([key, value], index) => key !== optionKeys[index] || !value || value.length > 180)) {
      throw new Error('請填寫 2 至 8 個選項，每個選項最多 180 字。');
    }
    question.options = Object.fromEntries(pairs);
  }
  if (kind === 'rating') {
    question.options = ratingOptions(ratingMaximum(input));
    question.ratingDisplay = input.ratingDisplay ?? 'numbers';
  }
  if (kind === 'quiz') {
    if (!correct || !question.options?.[correct]) throw new Error('請選擇標準答案。');
    if (points === undefined || !Number.isInteger(points) || points < 1 || points > 100) throw new Error('配分須為 1 至 100 的整數。');
    question.correct = correct;
    question.points = points;
  }
  return question;
}

export function copySetDrafts(bank: QuestionBank, setId: string): RoomDrafts {
  const set = bank.sets?.[setId];
  if (!set?.questionIds?.length) throw new Error('找不到這個題組，或題組還沒有題目。');
  return Object.fromEntries(set.questionIds.map((id, order) => {
    const source = bank.questions?.[id];
    if (!source) throw new Error('題組內有題目已不存在，請先回題庫調整。');
    return [id, {order, question: cleanQuestion(source)}];
  }));
}

export function publicQuestion(question: Question): PublicQuestion {
  const {kind, prompt, options, seconds, image, ratingDisplay} = question;
  return {kind, prompt, seconds, ...(options ? {options} : {}), ...(image ? {image} : {}),
    ...(kind === 'rating' ? {ratingDisplay: ratingDisplay ?? 'numbers'} : {})};
}

export function orderedDrafts(drafts: RoomDrafts): Array<RoomDraft & {id: string}> {
  return Object.entries(drafts)
    .map(([id, draft]) => ({...draft, id}))
    .sort((first, second) => first.order - second.order || first.id.localeCompare(second.id));
}

export const newActivityId = () => crypto.randomUUID().replaceAll('-', '');
export const bankPath = 'classPulse/activityBank';
