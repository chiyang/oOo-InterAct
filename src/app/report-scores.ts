// A recorded zero counts. An unanswered item or a pending grade has no score sample.
export interface ScoreSample {
  uid: string;
  percent: number;
  count: number;
}

function scoreSummary(samples: ScoreSample[], answered: number, eligible: number) {
  const ranges = Array.from({length:9}, (_,i) => (i+1)*10+' 至未滿 '+(i+2)*10);
  const bins = ['0', '0 < 分數 < 10', ...ranges, '100']
    .map(label => ({label, ids: [] as string[]}));
  let sum = 0;
  for (const {uid,percent} of samples) {
    bins[percent === 0 ? 0 : Math.floor(percent / 10) + 1].ids.push(uid);
    sum += percent;
  }
  return {
    bins, peak: Math.max(1,...bins.map(b=>b.ids.length)), rated: samples.length, eligible,
    average: samples.length ? sum / samples.length : null, zero: bins[0].ids.length,
    positive: samples.length - bins[0].ids.length, pending: answered - samples.length, missing: eligible - answered
  };
}

type ScoredItem = {
  maximum: number | undefined;
  cells: Map<string, {status:string; receivedAt:number|null; score:number|null}>;
};

export function summarizeScores(items: ScoredItem[]) {
  const totals = new Map<string, {sum:number; count:number}>();
  const eligible = new Set<string>(), answered = new Set<string>();
  for (const item of items) {
    if (!item.maximum) continue;
    for (const [uid,cell] of item.cells) {
      if (cell.status === 'ineligible') continue;
      eligible.add(uid);
      if (cell.receivedAt === null) continue;
      answered.add(uid);
      if (cell.score === null || !Number.isFinite(cell.score) || cell.score < 0 || cell.score > item.maximum) continue;
      const total = totals.get(uid) ?? {sum:0,count:0};
      total.sum += cell.score / item.maximum;
      total.count++;
      totals.set(uid,total);
    }
  }
  // Remove floating point noise at bin boundaries without rounding small positive averages to zero.
  const samples = Array.from(totals, ([uid,{sum,count}])=>({uid,count,percent:Number((100*sum/count).toFixed(8))}));
  return {...scoreSummary(samples,answered.size,eligible.size), samples:new Map(samples.map(row=>[row.uid,row]))};
}
