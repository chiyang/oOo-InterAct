import type {PublicQuestion} from './activity-content';
import {answerProblem, coord, decodeFields, sequence, splitSelection} from './question-formats';

export interface FormatSummary {
  rows: {label: string; count: number}[];
  columns?: string[];
  matrix?: number[][];
  unit: string;
  points?: {x: number; y: number; count: number}[];
  mean?: number;
  distinctWords?: number;
}

const round = (v: number) => Math.round(v*100)/100;
export function summarizeFormat(q: PublicQuestion, raw: string[], edits = new Map<string,string>()): FormatSummary | undefined {
  if (!q.spec) return;
  const s = q.spec;
  const fields = raw.map(decodeFields).filter(v => !answerProblem(q,v));
  const rows = (s.items ?? []).map(label => ({label,count:0}));
  const unit = '人';
  if (!fields.length) return;
  if (s.columns || q.kind === 'order') {
    const columns = s.columns ?? sequence(rows.length).map(id => '第 ' + id + ' 位');
    const matrix = rows.map(() => columns.map(() => 0));
    for (const answer of fields) {
      answer.forEach((v,i) => {
        if (q.kind === 'order') matrix[Number(v)-1][i]++;
        else for (const id of splitSelection(v)) matrix[i][Number(id)-1]++;
      });
    }
    rows.forEach((row,i) => {
      row.count = q.kind === 'order'
        ? round(matrix[i].reduce((sum,n,j) => sum+n*(j+1),0)/fields.length)
        : fields.filter(a => !!a[i]).length;
    });
    return {rows,unit:q.kind === 'order' ? '平均名次' : unit,columns,matrix};
  }
  if (q.kind === 'allocation') {
    rows.forEach((row,i) => row.count = round(fields.reduce((sum,a) => sum+Number(a[i]),0)/fields.length));
    return {rows,unit:'點（平均）'};
  }
  if (q.kind === 'cloud') {
    const frequencies = new Map<string,number>();
    for (const original of fields.flat()) {
      const word = edits.get(original) ?? original;
      if (word) frequencies.set(word,(frequencies.get(word) ?? 0)+1);
    }
    const words = Array.from(frequencies,([label,count]) => ({label,count})).sort((a,b) => b.count-a.count);
    return {rows:words.slice(0,200),unit:'次',distinctWords:words.length};
  }
  if (q.kind === 'hotspot') {
    const bins = new Map<string,{x:number;y:number;count:number}>();
    for (const point of fields.flat()) {
      const [x,y] = coord(point).map(n => Math.round(n/2)*2);
      const key = x+','+y;
      const bin = bins.get(key) ?? {x,y,count:0};
      bin.count++;
      bins.set(key,bin);
    }
    return {rows:[],points:[...bins.values()],unit:'次'};
  }
  if (q.kind === 'numeric') {
    const values = fields.map(a => Number(a[0]));
    const min = Math.min(...values), max = Math.max(...values);
    const mean = values.reduce((sum,v) => sum+v/values.length,0);
    const size = min === max ? 1 : Math.min(10,Math.ceil(Math.sqrt(values.length)));
    const width = (max-min)/size;
    const labels = sequence(size).map((_,i) => ({
      label:size === 1 ? String(min) : '[' + Number((min+i*width).toPrecision(5)) + ', ' +
        Number((min+(i+1)*width).toPrecision(5)) + (i === size-1 ? ']' : ')'), count:0
    }));
    for (const value of values) labels[width ? Math.min(size-1,Math.floor((value-min)/width)) : 0].count++;
    return {rows:labels,unit,mean:Number(mean.toPrecision(6))};
  }
  if (['multi','picture','scale','binary'].includes(q.kind)) {
    for (const [v] of fields) for (const id of splitSelection(v)) rows[Number(id)-1].count++;
    return {rows,unit};
  }
  // Free text, code, reasons and drawings are not automatically published.
  return;
}

// Kept in the teacher view. Free text does not become public when a chart is released.
export function privateFrequencies(q: PublicQuestion, values: string[]) {
  if (!q.spec) return [];
  const combinations = q.kind === 'multi' || (q.kind === 'picture' && q.spec.multiple);
  if (!combinations && !['short','fill','annotate','cloud'].includes(q.kind)) return [];
  const answers = values.map(decodeFields).filter(a => !answerProblem(q,a));
  if (combinations) {
    const frequencies = new Map<string, number>();
    for (const [selection] of answers) {
      const label = splitSelection(selection).sort((a,b) => Number(a)-Number(b)).join(' + ');
      frequencies.set(label, (frequencies.get(label) ?? 0) + 1);
    }
    return [{label:'選項組合（依原編號）',rows:[...frequencies].sort((a,b) => b[1]-a[1])}];
  }
  return (q.spec.items ?? ['回答']).map((label,i) => {
    const frequencies = new Map<string,number>();
    for (const value of q.kind === 'cloud' ? answers.flat() : answers.map(a => a[i])) {
      frequencies.set(value,(frequencies.get(value) ?? 0)+1);
    }
    return {label,rows:[...frequencies].sort((a,b) => b[1]-a[1])};
  });
}

export type WordEdits = Record<string,Map<string,string>>;

export function parseWordEdits(stored: string | null): WordEdits {
  if (stored === null) return {};
  const edits: Record<string, [string,string][]> = JSON.parse(stored);
  return Object.fromEntries(Object.entries(edits).map(([key, values]) => [key, new Map(values)]));
}
