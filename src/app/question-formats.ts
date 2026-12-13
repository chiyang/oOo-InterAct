import {proposalProblem, proposalText} from './proposal';
import {drawingRect} from './drawing-layer';
import {isQuestionImage} from './question-image';
import type {ActivityKind, PublicQuestion, Question, QuestionType} from './activity-content';

export const formatLabels = {
  multi: '多選題', binary: '是非題', picture: '圖片選擇題', short: '簡答題', essay: '申論題',
  fill: '填空題', numeric: '數值題', cloud: '文字雲', scale: '量表題', matrix: '矩陣題',
  allocation: '點數分配題', order: '排序題', matching: '配對題', classify: '分類題',
  hotspot: '圖片定位題', annotate: '圖片標註題', drawing: '繪圖題', code: '程式碼題', author: '出題'
};
export type Format = keyof typeof formatLabels;
export const multiScoringLabels = {proportional:'比例扣分', deduct:'答錯抵銷', exact:'全對才給分'} as const;
export type MultiScoring = keyof typeof multiScoringLabels;
export function isFormat(kind: ActivityKind | QuestionType): kind is Format {
  return Object.hasOwn(formatLabels, kind);
}

export interface FormatSpec {
  version: 1;
  items?: string[];
  columns?: string[];
  media?: string[];
  multiple?: boolean;
  optionalRows?: boolean;
  reuse?: boolean;
  min?: number;
  max?: number;
  limit?: number;
  unit?: string;
  tolerance?: number;
  halfTolerance?: number;
  relative?: boolean;
  partial?: boolean;
  multiScoring?: MultiScoring;
  starter?: string;
  language?: string;
  anchors?: string[];
  labels?: string[];
  shuffle?: boolean;
  strict?: boolean;
  weights?: number[];
  numericBlanks?: string;
  duplicates?: boolean;
}

export interface TeachingNotes {
  objective?: string;
  reference?: string;
  explanation?: string;
  rubric?: string;
  misconceptions?: string;
  instructions?: string;
  categoryInstructions?: string;
  courseInstructions?: string;
}

export const choiceFormats = ['multi','picture','scale','binary'];
export const listKinds = ['multi', 'picture', 'order', 'scale', 'allocation', 'matrix', 'matching', 'classify'];
export const tableKinds = ['matrix', 'matching', 'classify'];
export const autoKinds = ['multi','binary','picture','short','fill','numeric','matrix','order','matching','classify','hotspot','annotate'];
export const lines = (text: string) => text.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
const unique = (values: string[]) => new Set(values).size === values.length;
const between = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
const numeric = (text: string) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim()) && Number.isFinite(Number(text)) && Math.abs(Number(text)) <= 1e300;
export const coord = (text: string) => text.split(',').map(Number);
const validPoint = (p: string) => /^\d+(?:\.\d+)?,\d+(?:\.\d+)?$/.test(p) && coord(p).every(n => n >= 0 && n <= 100);
export const sequence = (n: number) => Array.from({length: n}, (_, i) => String(i + 1));
export const splitSelection = (text: string) => text ? text.split(',') : [];
export const isMultiple = (q: PublicQuestion) => q.kind === 'multi' || !!q.spec?.multiple;
export const isMultiChoice = (q: Pick<PublicQuestion,'kind'|'spec'>) =>
  q.kind === 'multi' || (q.kind === 'picture' && !!q.spec?.multiple);

// Older questions stored only a partial-credit checkbox. Keep their original grading.
export function multiScoringMode(spec: FormatSpec): MultiScoring {
  return spec.multiScoring ?? (spec.partial ? 'deduct' : 'exact');
}

// Use the full fraction for speed scoring. Round only the final point value.
export function multiCredit(q: PublicQuestion, raw: string, correct: string): number {
  if (!q.spec?.items || !isMultiChoice(q)) return 0;
  const fields = decodeFields(raw);
  if (answerProblem(q,fields) || answerProblem(q,[correct])) return 0;
  const keys = splitSelection(correct);
  const picked = splitSelection(fields[0]);
  const hits = picked.filter(id => keys.includes(id)).length;
  const wrong = picked.length - hits;
  const distractors = q.spec.items.length - keys.length;
  switch (multiScoringMode(q.spec)) {
    case 'exact': return Number(hits === keys.length && !wrong);
    case 'deduct': return Math.max(0, hits - wrong) / keys.length;
    case 'proportional':
      if (!distractors) return hits / keys.length;
      return Math.max(0, hits * distractors - wrong * keys.length) / (keys.length * distractors);
  }
}

// Positions are stored relative to the original image, independent of the display size.
export function imagePoint(event: MouseEvent): string {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]
    .map(v => Math.max(0, Math.min(100, v * 100)).toFixed(2)).join(',');
}

export function validRegions(value: string, limit: number) {
  const regions=lines(value);
  return regions.length>0 && regions.length<=limit && regions.every(region=>{
    const vertices=region.split(' ');
    return vertices.length>=2 && unique(vertices) && vertices.every(validPoint);
  });
}

export function hotspotPolygons(key?: string) {
  if (!key) return [];
  return lines(key).map(region => {
    const ends = region.split(' ');
    if (ends.length !== 2) return region;
    const [[a,b],[c,d]] = ends.map(coord);
    return [a+','+b,a+','+d,c+','+d,c+','+b].join(' ');
  });
}

export function regionContains(region: string, point: string) {
  const [x,y] = coord(point);
  const vertices = region.split(' ').map(coord);
  const [[a,b],[c,d]] = vertices;
  if (vertices.length === 2) return x >= Math.min(a,c) && x <= Math.max(a,c) && y >= Math.min(b,d) && y <= Math.max(b,d);
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const [u,v] = vertices[i], [w,z] = vertices[j];
    if (Math.abs((x-u)*(z-v)-(y-v)*(w-u)) < 1e-9 &&
      x >= Math.min(u,w) && x <= Math.max(u,w) && y >= Math.min(v,z) && y <= Math.max(v,z)) return true;
    if ((v > y) !== (z > y) && x < (w-u)*(y-v)/(z-v)+u) inside = !inside;
  }
  return inside;
}

// Each point can satisfy one region. Reassign earlier hits when the regions overlap.
function matchedRegions(regions: string[], points: string[]): number {
  const targets = regions.map(region => points.map(p => regionContains(region, p)));
  const assigned = new Map<number, number>();
  function match(region: number, visited: Set<number>): boolean {
    return targets[region].some((inside, index) => {
      if (!inside || visited.has(index)) return false;
      visited.add(index);
      const previous = assigned.get(index);
      if (previous !== undefined && !match(previous, visited)) return false;
      assigned.set(index, region);
      return true;
    });
  }
  regions.forEach((_, index) => match(index, new Set()));
  return assigned.size;
}

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function cleanFormat(input: Question, question: Question) {
  const {kind, correct, points} = input;
  const source = input.spec ?? {version: 1};
  const spec: FormatSpec = {version: 1};
  question.spec = spec;
  if (kind === 'binary') spec.items = ['正確', '錯誤'];
  if (listKinds.includes(kind)) {
    const items = source.items?.map(item => item.trim()) ?? [];
    ensure(between(items.length, tableKinds.includes(kind) ? 1 : 2, 20) && unique(items) &&
      items.every(item => item && item.length <= 180), '請輸入不重複的項目，每項至多 180 字，最多 20 項。');
    spec.items = items;
  }
  if (tableKinds.includes(kind)) {
    const columns = source.columns?.map(col => col.trim()) ?? [];
    ensure(between(columns.length, 2, 20) && unique(columns) && columns.every(v => v && v.length <= 180), '請填寫 2 至 20 個不重複的對應選項。');
    if (kind === 'matching' && !source.reuse) ensure(columns.length >= spec.items!.length, '一對一配對需要足夠的對應選項。');
    spec.columns = columns;
    if (kind === 'matching' && source.reuse) spec.reuse = true;
    if (kind === 'matrix' && source.optionalRows) spec.optionalRows = true;
  }
  if (kind === 'picture') {
    ensure(source.media?.length === spec.items!.length && Array.from(source.media).every(isQuestionImage) && source.media.length <= 8, '請為 2 至 8 個圖片選項分別提供圖檔與名稱。');
    spec.media = [...source.media];
  }
  if (['picture','matrix'].includes(kind) && source.multiple) spec.multiple = true;
  if (kind === 'multi' || (kind === 'picture' && spec.multiple)) {
    spec.min = source.min ?? 1;
    spec.max = source.max ?? spec.items!.length;
    ensure(between(spec.max,1,spec.items!.length) && between(spec.min,1,spec.max), '請確認最少與最多選擇數。');
  }
  if (kind === 'allocation' || kind === 'cloud' || kind === 'hotspot') {
    spec.limit = source.limit ?? (kind === 'allocation' ? 100 : kind === 'cloud' ? 3 : 1);
    ensure(between(spec.limit,1,kind === 'allocation' ? 100000 : 20), '請確認總額、詞數或可點選次數。');
    if (kind === 'cloud' && source.duplicates) spec.duplicates = true;
  }
  if (kind === 'numeric') {
    spec.unit = source.unit?.trim().slice(0,40) ?? '';
    spec.tolerance = source.tolerance ?? 0;
    ensure(Number.isFinite(spec.tolerance) && spec.tolerance >= 0, '誤差不可為負。');
    if (source.relative) spec.relative = true;
    if (correct && source.halfTolerance != null) {
      ensure(!correct.includes('~') && Number.isFinite(source.halfTolerance) && source.halfTolerance > spec.tolerance,
        '半分誤差須大於滿分誤差，且標準答案須為單一數字。');
      spec.halfTolerance = source.halfTolerance;
    }
  }
  if (kind === 'fill') {
    const n = question.prompt.split(/_{3,}/).length - 1;
    ensure(between(n,1,20), '請在題幹用 ___ 標出 1 至 20 個空格。');
    spec.items = sequence(n).map(i => '空格 ' + i);
    if (source.numericBlanks) {
      ensure(splitSelection(source.numericBlanks).every(id => sequence(n).includes(id)), '請確認數值空格編號。');
      spec.numericBlanks = source.numericBlanks;
    }
    if (source.weights?.length && correct) {
      ensure(source.weights.length === n && source.weights.every(v => between(v,1,100)) &&
        source.weights.reduce((a,b) => a+b,0) === points, '請為每一格分配正整數分數，合計須等於配分。');
      spec.weights = [...source.weights];
      spec.partial = true;
    }
  }
  if (kind === 'annotate' || kind === 'hotspot') {
    ensure(question.image, '請先上傳題目圖片。');
    if (kind === 'annotate') {
      ensure(source.anchors && between(source.anchors.length,1,20) && source.anchors.every(validPoint), '請在圖片上標出 1 至 20 個位置。');
      spec.anchors = [...source.anchors];
      spec.items = sequence(spec.anchors.length).map(i => '位置 ' + i);
      if (source.labels?.length) {
        const labels = source.labels.map(label => label.trim());
        ensure(between(labels.length, 2, 20) && unique(labels) && labels.every(v => v && v.length <= 180 && !v.includes('|')),
          '請提供 2 至 20 個不同的標籤，標籤中不可包含 |。');
        spec.labels = labels;
      }
    }
  }
  if (kind === 'code') {
    spec.language = source.language || 'Python';
    spec.starter = source.starter ?? '';
    ensure(spec.starter.length <= 8000, '起始程式碼請控制在 8,000 字內。');
  }
  if (source.strict && ['short','fill','annotate'].includes(kind)) spec.strict = true;
  if (source.shuffle && ['multi','picture','order'].includes(kind)) spec.shuffle = true;
  if (!correct?.trim()) return;
  ensure(autoKinds.includes(kind) && correct.length <= 8000, '本題型不支援此標準答案。');
  ensure(points && between(points,1,100), '配分須為 1 至 100 的整數。');
  const answers = lines(correct);
  if (kind === 'hotspot') {
    ensure(validRegions(correct,spec.limit!), '每個正解區域至少需要兩個不同位置，區域數不可超過點選上限。');
  } else if (['short','fill','annotate'].includes(kind)) {
    for (const id of splitSelection(spec.numericBlanks ?? '')) {
      ensure(answers[Number(id)-1]?.split('|').every(numeric), '數值空格的正解須為數字。');
    }
    ensure(answers.length === (spec.items?.length ?? 1) && answers.every(s => s.split('|').every(v => v.trim())), '每格正解請分行輸入，可接受答案用 | 隔開。');
    if (spec.labels) ensure(answers.every(s => s.split('|').every(v => spec.labels!.includes(v.trim()))), '請使用標籤選單內的文字作為正解。');
  } else if (kind === 'numeric' && answers[0].includes('~')) {
    const bounds = answers[0].split('~');
    ensure(answers.length === 1 && bounds.length === 2 && bounds.every(numeric) && Number(bounds[0]) <= Number(bounds[1]) && !spec.tolerance, '接受範圍請以「下限~上限」填寫，並將誤差設為零。');
  } else {
    if (kind !== 'numeric') answers.forEach((v,i) => answers[i] = v.replace(/，/g,',').replace(/\s/g,''));
    const key = kind === 'order' ? splitSelection(answers[0]) : answers;
    ensure(!answerProblem(question,key) && (kind !== 'order' || answers.length === 1), '標準答案格式或項目數不符，請核對編號及選擇限制。');
    if (kind === 'numeric' && spec.relative && Number(key[0]) === 0 && (spec.tolerance || spec.halfTolerance)) {
      throw new Error('標準答案為零時，請改用絕對誤差。');
    }
  }
  question.correct = answers.join('\n');
  question.points = points;
  if (isMultiChoice(question) && source.multiScoring !== undefined) {
    ensure(Object.hasOwn(multiScoringLabels,source.multiScoring), '請選擇多選計分方式。');
    spec.multiScoring = source.multiScoring;
  } else if (source.partial) spec.partial = true;
}

// A versioned question determines how to interpret the ordered string fields of each reply.
export function decodeFields(value: string): string[] {
  try {
    const fields: unknown = JSON.parse(value);
    return Array.isArray(fields) && fields.length <= 20 && fields.every(v => typeof v === 'string') ? fields : [];
  } catch { return []; }
}

export function answerProblem(q: PublicQuestion, fields: string[]): string {
  const s = q.spec!;
  const n = s.items?.length ?? 0;
  const nonempty = fields.filter(v => v.trim());
  const invalid = '請完成這題的作答。';
  if (!nonempty.length || JSON.stringify(fields).length > 140000) return invalid;
  function picked(value: string, count: number, min: number, max: number) {
    const ids = splitSelection(value);
    return between(ids.length,min,max) && unique(ids) && ids.every(id => sequence(count).includes(id));
  }
  switch (q.kind) {
    case 'author': return proposalProblem(fields);
    case 'multi': case 'picture': case 'scale': case 'binary':
      return fields.length === 1 && picked(fields[0],n,s.min ?? 1,s.max ?? (isMultiChoice(q) ? n : 1)) ? '' : '請確認選取數量。';
    case 'order': return fields.length === n && unique(fields) && fields.every(v => sequence(n).includes(v)) ? '' : invalid;
    case 'matrix': case 'classify': case 'matching':
      if (q.kind === 'matching' && !s.reuse && !unique(nonempty)) return '每個配對項目只能選用一次。';
      return fields.length === n && fields.every(v => (!v && s.optionalRows) || picked(v,s.columns!.length,1,s.multiple ? s.columns!.length : 1)) ? '' : invalid;
    case 'allocation': return fields.length === n && fields.every(v => /^\d+$/.test(v)) && fields.reduce((a,v) => a + Number(v),0) === s.limit ? '' : '請將全部點數分配完畢。';
    case 'hotspot': return fields.length <= s.limit! && fields.every(validPoint) ? '' : '請在圖片上點選位置。';
    case 'cloud': return fields.length <= s.limit! && fields.every(v => v.trim() === v && v.length > 0 && v.length <= 40) && (s.duplicates || unique(fields)) ? '' : '請確認詞數、長度與重複詞彙。';
    case 'numeric': return fields.length === 1 && numeric(fields[0]) ? '' : '請填入有效數值。';
    case 'fill': case 'annotate': return fields.length === n && fields.every((v,i) => v.trim() && v.length <= 300 &&
      (!s.labels || s.labels.includes(v)) &&
      (!splitSelection(s.numericBlanks ?? '').includes(String(i+1)) || numeric(v))) ? '' : invalid;
    case 'drawing': return drawingRect(fields) ? '' : '請繪圖後再送出。';
    default: return fields.length === 1 && fields[0].length <= (q.kind === 'short' ? 300 : 16000) ? '' : invalid;
  }
}

export function grade(q: PublicQuestion, raw: string, correct: string, points: number): number {
  const s = q.spec;
  if (!s) return raw === correct ? points : 0;
  if (isMultiChoice(q)) return Math.round(points * multiCredit(q,raw,correct) * 100) / 100;
  const a = decodeFields(raw);
  if (answerProblem(q,a)) return 0;
  const keys = lines(correct);
  let ratios: number[];
  if (q.kind === 'numeric') {
    if (correct.includes('~')) {
      const [min,max] = correct.split('~').map(Number);
      return Number(a[0]) >= min && Number(a[0]) <= max ? points : 0;
    }
    const target = Number(correct);
    const delta = Math.abs(Number(a[0])-target);
    const within = (limit: number) =>
      delta <= limit * (s.relative ? Math.abs(target)/100 : 1) + Number.EPSILON * Math.abs(target);
    if (within(s.tolerance ?? 0)) return points;
    return s.halfTolerance && within(s.halfTolerance) ? points / 2 : 0;
  }
  if (q.kind === 'hotspot') {
    const hits = matchedRegions(keys, a);
    const misses = a.length - hits;
    ratios = [Math.max(0, hits - misses) / keys.length];
  } else if (q.kind === 'order') {
    ratios = splitSelection(correct).map((key,i) => Number(a[i] === key));
  } else if (isMultiple(q)) {
    ratios = keys.map((key,i) => {
      const expected = splitSelection(key);
      const score = splitSelection(a[i]).reduce((sum,k) => sum + (expected.includes(k) ? 1 : -1),0);
      return Math.max(0,score)/expected.length;
    });
  } else {
    const normalize = (v: string) => s.strict ? v.trim() : v.normalize('NFKC').trim().toLowerCase();
    ratios = keys.map((key,i) => Number(key.split('|').some(v =>
      splitSelection(s.numericBlanks ?? '').includes(String(i+1)) ? Number(v) === Number(a[i]) : normalize(v) === normalize(a[i]))));
  }
  if (s.weights) return s.weights.reduce((sum,w,i) => sum+w*ratios[i],0);
  const fraction = ratios.reduce((x,y) => x+y,0) / ratios.length;
  return fraction === 1 ? points : s.partial ? Math.round(points * fraction * 100)/100 : 0;
}

export function answerText(q: PublicQuestion, value: string): string {
  const s = q.spec;
  if (!s) return q.options?.[value] ?? (q.kind === 'checkin' ? '已簽到' : value);
  const fields = decodeFields(value);
  if (answerProblem(q,fields)) return '無效作答';
  if (q.kind === 'author') return proposalText(fields);
  const labels = (v: string) => splitSelection(v).map(key => (s.columns ?? s.items)?.[Number(key)-1]).join('、');
  if (q.kind === 'drawing') return '繪圖作品';
  if (q.kind === 'order') return fields.map(labels).join(' → ');
  if (q.kind === 'numeric') return fields[0] + (s.unit ? ' ' + s.unit : '');
  if (s.columns || ['fill','annotate','allocation'].includes(q.kind)) {
    return fields.map((v,i) => s.items![i] + '：' + (s.columns ? labels(v) || '未答' : v)).join('；');
  }
  return s.items ? labels(fields[0]) : fields.join('、');
}

// Optional answers can also be free text. Only translate complete, valid selections.
export function referenceText(q: PublicQuestion, value: string): string {
  if (!q.spec) return value;
  if (q.kind==='hotspot' && validRegions(value,q.spec.limit ?? 1)) return keyText(q,value);
  if (!['multi','picture','order',...tableKinds].includes(q.kind)) return value;
  const rows=lines(value).map(row=>row.replace(/，/g,',').replace(/\s/g,''));
  if (q.kind==='order' && rows.length!==1) return value;
  const fields=q.kind==='order' ? splitSelection(rows[0]) : rows;
  return answerProblem(q,fields) ? value : keyText(q,rows.join('\n'));
}

export function keyText(q: PublicQuestion, key: string): string {
  if (!q.spec) return q.options?.[key] ?? key;
  if (q.kind === 'hotspot') return lines(key).length + ' 個標記區域';
  if (['short','fill','annotate','numeric'].includes(q.kind)) return key;
  return answerText(q,JSON.stringify(q.kind === 'order' ? splitSelection(key) : lines(key)));
}
