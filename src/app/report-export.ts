import type {FormatSummary} from './format-summary';
import {choiceFormats, keyText} from './question-formats';
import type {SheetTable} from './drive';
import {statusLabels, type SessionReport} from './room-report';
import {defaultQuizSettings, quizMaximum} from './speed-quiz';

const decimal = (value: number | null) => value === null ? '' : Math.round(value * 1000) / 1000;
const percent = (value: number | null) => value === null ? '' : decimal(100 * value);
export const analysisTableNames = ['活動分析', '各題分析', '參與者表現', '作答明細', '選項分布', '作答熱圖', '答對題數分布', '答題時間分布'] as const;
export const includesRanking = (report: SessionReport) => (report.filter === 'all' || report.filter === 'live') && report.speed.rounds > 0;
export function analyticsTables(report: SessionReport): SheetTable[] {
  const overview = [
    ['指標', '數值'], ['加入人數', report.members], ['作答人數', report.participating], ['已答人題數', report.replies],
    ['應答人題數', report.eligible], ['作答完成率 (%)', percent(report.completion)], ['已答有正解題人次', report.gradedAnswered],
    ['答對人次', report.correct], ['整體答對率 (%)', percent(report.accuracy)], ['平均答題時間（秒）', decimal(report.averageSeconds)], ['答題時間樣本數', report.timed],
    ...report.scoreGroups.flatMap(g=>[
      [g.title+'平均（百分制）',decimal(g.average)],[g.title+'已評分人數',g.rated],[g.title+'得分人數',g.positive],
      [g.title+'零分人數',g.zero],[g.title+'待評人數',g.pending],[g.title+'未答人數',g.missing],
      ...g.bins.map(bin=>[g.title+' '+bin.label+' 分人數',bin.ids.length])
    ])
  ];
  const questions = report.questions.map(q => [q.number, q.roundId, q.id, q.kindLabel, q.formTitle ?? '', q.question.prompt,
    q.correctKey ? keyText(q.question,q.correctKey) : '', q.eligible, q.result.total, q.unanswered, q.correct ?? '',
    percent(q.accuracy), percent(q.completion), decimal(q.averageSeconds), decimal(q.timing.median), q.timing.count,
    decimal(report.discrimination.get(q.key)?.r ?? null), report.discrimination.get(q.key)?.n ?? '', q.speed ? (q.config ?? defaultQuizSettings).mode : '',
    q.speed ? quizMaximum(q.config) : '', q.speed ? (q.config ?? defaultQuizSettings).weight : '', q.timeLimit, q.openedAt, q.quizGroup?.title ?? '', q.quizGroup?.id ?? '', q.quizGroup?.number ?? '', q.partial,
    q.maximum ?? '', q.scores?.rated ?? '', q.scores?.positive ?? '', q.scores?.zero ?? '', q.scores?.pending ?? '', decimal(q.scores?.average ?? null)]);
  const participants = report.participants.map(p => [p.uid, p.label, p.eligible, p.answered, p.correct, p.gradedAnswered,
    percent(p.accuracy), percent(p.completion), decimal(p.averageSeconds), ...report.scoreGroups.map(g=>decimal(g.samples.get(p.uid)?.percent ?? null))]);
  const answers = report.participants.flatMap(p => report.questions.map(q => {
    const cell = q.cells.get(p.uid)!;
    return [p.uid, p.label, q.number, q.roundId, q.id, q.question.prompt, statusLabels[cell.status], cell.answer ?? '',
      cell.value ?? '', cell.score ?? '', decimal(cell.seconds), cell.receivedAt ?? '', q.quizGroup?.title ?? '', q.quizGroup?.id ?? '', percent(cell.credit ?? null)];
  }));
  return [
    {title: '活動分析', rows: overview},
    {title: '各題分析', rows: [['題序', '輪次 ID', '題目 ID', '題型', '表單', '題目', '正解', '應答', '已答', '未答', '答對', '答對率 (%)',
      '作答率 (%)', '平均秒數', '中位秒數', '計時樣本數', '校正題目總分相關', '鑑別度樣本數', '競答模式', '競答滿分', '速度權重', '時限（秒）', '發布時間（Unix 毫秒）', '競答名稱', '競答組別 ID', '組內題序', '部分正確人數',
      '滿分', '已評人數', '得分人數', '零分人數', '待評人數', '平均分數（百分制）'], ...questions]},
    {title: '參與者表現', rows: [['參與者 ID', '顯示名稱', '應答題數', '已答題數', '答對題數', '已答有正解題數', '答對率 (%)', '完成率 (%)', '平均秒數', ...report.scoreGroups.map(g=>g.title+'（百分制）')], ...participants]},
    {title: '作答明細', rows: [['參與者 ID', '顯示名稱', '題序', '輪次 ID', '題目 ID', '題目', '狀態', '答案', '選項值', '得分', '答題秒數', '收件時間（Unix 毫秒）', '競答名稱', '競答組別 ID', '競答得分率（不含速度，%）'], ...answers]},
    {title: '選項分布', rows: [['題序', '題目', '選項', '內容', '選擇人數', '已答占比 (%)'], ...report.questions.flatMap(q => {
      const counts = (key: string, label: string, count: number) =>
        [q.number, q.question.prompt, key, label, count, percent(q.result.total ? count / q.result.total : null)];
      if (q.question.spec?.items && choiceFormats.includes(q.question.kind)) {
        const summary: FormatSummary | null = q.result.summary ? JSON.parse(q.result.summary) : null;
        return q.question.spec.items.map((label, i) => counts(String(i + 1), label, summary?.rows[i]?.count ?? 0));
      }
      return Object.entries(q.question.options ?? {}).map(([k, v]) => counts(k, v, q.result.counts?.[k] ?? 0));
    })]},
    {title: '作答熱圖', rows: [['參與者 ID', '顯示名稱', ...report.questions.map(q => 'Q' + q.number + ' ' + q.question.prompt)],
      ...report.participants.map(p => [p.uid, p.label, ...report.questions.map(q => statusLabels[q.cells.get(p.uid)!.status])])]},
    {title: '答對題數分布', rows: [['答對題數', '人數'], ...(report.gradedCount ? report.distribution.map(b => [b.correct, b.count]) : [])]},
    {title: '答題時間分布', rows: [['題序', '題目', '秒數區間', '人數', '答對', '答錯', '已回覆', '部分正確'], ...report.questions.flatMap(q =>
      q.timing.bands.map(b => [q.number, q.question.prompt, b.label, b.total, b.correct, b.wrong, b.answered, b.partial]))]},
    ...(includesRanking(report) ? [{title: '競答排名', rows: [['名次', '參與者 ID', '顯示名稱', '累積得分', '答對題數', '已答題數', '排名升降', '連續答對'],
      ...report.speed.entries.map(p => [p.rank, p.uid, p.label, p.score, p.correct, p.answered, p.change ?? '', p.streak])]}] : [])
  ];
}

export function csvText(rows: SheetTable['rows']): string {
  return '\uFEFF' + rows.map(row => row.map(value => {
    const literal = typeof value === 'string' && /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : String(value);
    return '"' + literal.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportReport(
  format: 'csv' | 'xlsx' | 'json', report: SessionReport, meta: {id: string; title: string; scope: string; phase: string}, csvTable: string
) {
  const tables = analyticsTables(report);
  const name = (meta.title + '－' + meta.scope).replace(/[\\/:*?"<>|]/g, '_');
  if (format === 'csv') {
    const table = tables.find(t => t.title === csvTable) ?? tables[0];
    download(new Blob([csvText(table.rows)], {type: 'text/csv;charset=utf-8'}), name + '－' + table.title + '.csv');
  } else if (format === 'xlsx') {
    const {default: writeXlsx} = await import('write-excel-file/browser');
    await writeXlsx(tables.map(t => ({sheet: t.title, data: t.rows, stickyRowsCount: 1}))).toFile(name + '.xlsx');
  } else {
    const data = Object.fromEntries(tables.map(t => [t.title, t.rows.slice(1).map(row =>
      Object.fromEntries(row.map((v, i) => [t.rows[0][i], v === '' ? null : v])))]));
    download(new Blob([JSON.stringify({session: meta, ...data}, null, 2)], {type: 'application/json'}), name + '.json');
  }
}
