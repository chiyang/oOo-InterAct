import type {CellStatus, ReportQuestion, SessionReport} from './room-report';
import type {RoomInfo, DisplayMember} from './rooms';
import type {FormatSummary} from './format-summary';

export type AnalysisTab = 'overview'|'questions'|'people'|'heatmap'|'ranking'|'export';
type Person = SessionReport['participants'][number];
type Metric = {label:string; value:string};
type Bar = Metric & {fraction:number; cells?:CellStatus[]};
type Panel = {title:string; bars:Bar[]; columns?:string[]};
export interface AnalysisSlide {
  title:string;
  scope:string;
  metrics:Metric[];
  panels:Panel[];
}

const percent = (v:number|null)=>v===null ? '—' : Math.round(v*1000)/10+'%';
const average = (v:number|null)=>v===null ? '—' : Math.round(v*100)/100+' 分';
const seconds = (v:number|null)=>v===null ? '—' : Math.round(v*10)/10+' 秒';
const metric = (label:string,value:string):Metric=>({label,value});
const bar = (label:string,value:string,fraction:number|null):Bar=>({label,value,fraction:fraction ?? 0});
const count = (label:string,n:number,total:number,unit='人')=>bar(label,n+' '+unit,total ? n/total : 0);
const ratio = (label:string,v:number|null)=>bar(label,percent(v),v);
const ranges = (g:SessionReport['scoreGroups'][number]):Panel=>({
  title:g.title+'分布（百分制） · 平均 '+average(g.average),
  bars:g.bins.filter(b=>b.ids.length).map(b=>count(b.label+' 分',b.ids.length,g.peak))
});

function questionPanels(q:ReportQuestion):Panel[] {
  const bands = q.timing.bands.map(b=>count(b.label,b.total,q.timing.count));
  const choices = q.question.options ? Object.entries(q.question.options).map(([id,label])=>
    count(label,q.result.counts?.[id] ?? 0,q.result.total)) : [];
  // Free text and unmoderated word clouds stay on the teacher's computer.
  if (q.result.summary && q.question.kind!=='cloud') {
    const summary:FormatSummary=JSON.parse(q.result.summary);
    const peak = Math.max(1,...summary.rows.map(r=>r.count));
    for (const row of summary.rows) choices.push(count(row.label,row.count,peak,summary.unit));
  }
  const answers = [count('已作答',q.result.total,q.eligible),count('未答',q.unanswered,q.eligible)];
  if (q.graded) answers.push(count('答對',q.correct ?? 0,q.result.total),count('部分正確',q.partial,q.result.total),
    count('答錯',q.wrong ?? 0,q.result.total));
  if (q.scores) answers.push(count('得分',q.scores.positive,q.eligible),count('零分',q.scores.zero,q.eligible),count('待評',q.scores.pending,q.eligible));
  return [
    choices.length ? {title:'作答分布',bars:choices} : {title:'作答情況',bars:answers},
    {title:'答題時間分布',bars:bands},
    ...(choices.length ? [{title:'作答情況',bars:answers}] : []),
    ...(q.scores?.rated ? [ranges({...q.scores,speed:q.speed,title:'分數'})] : [])
  ];
}

// Only the owner-selected visitor labels may replace the default chart aliases.
// Neither the teacher's room snapshot nor any answer cell is sent to another tab.
export function analysisSlides(report:SessionReport, tab:AnalysisTab, scope:string, question:ReportQuestion|undefined,
  people:Person[], selected:string, names?:{room:Pick<RoomInfo,'mode'>; members:DisplayMember[]}|null):AnalysisSlide[] {
  const panels:Panel[]=[];
  const metrics=[
    metric('全班已作答',report.participating+' / '+report.members+' 人'),
    metric('全班作答完成率',percent(report.completion)),metric('全班答對率',percent(report.accuracy)),
    metric('全班平均答題時間',seconds(report.averageSeconds))
  ];
  let title='活動總覽';
  const aliases = new Map(report.participants.map((p,i)=>[p.uid,'學員 '+(i+1)]));
  if (names?.room.mode==='visitor' && (tab==='people' || tab==='heatmap' || tab==='ranking')) {
    for (const {uid,label,email,displayCode} of names.members) {
      // The report label can contain a UID suffix for duplicate names. Never project that code.
      const name=label.trim();
      if (!aliases.has(uid) || email || !name || name.includes('@') || name==='訪客 '+uid.slice(-6)) continue;
      aliases.set(uid,displayCode ? name+'（'+aliases.get(uid)+'）' : name);
    }
  }
  if (tab==='questions' && question) {
    const q=question;
    title='Q'+q.number+' · '+q.question.prompt;
    metrics.splice(0,metrics.length,metric('已作答',q.result.total+' / '+q.eligible+' 人'),
      metric('作答率',percent(q.completion)),q.graded ? metric('答對率',percent(q.accuracy)) :
        metric('未作答',q.unanswered+' 人'),metric('平均答題時間',seconds(q.averageSeconds)));
    panels.push(...questionPanels(q));
  } else if (tab==='ranking') {
    title='競答排名';
    const entries=report.speed.entries, peak=Math.max(1,...entries.map(p=>p.score));
    panels.push({title:'累積分數',bars:entries.map(p=>bar('第 '+p.rank+' 名 · '+(aliases.get(p.uid) ?? '學員'),p.score+' 分',p.score/peak))});
  } else if (tab==='people' || tab==='heatmap') {
    title=tab==='people' ? '參與者表現' : '作答熱圖';
    const rows=selected && tab==='people' ? report.participants.filter(p=>p.uid===selected) : people;
    if (tab==='heatmap') {
      for (let i=0; i<report.questions.length; i+=10) {
        const group=report.questions.slice(i,i+10);
        panels.push({title:'作答情況',columns:group.map(q=>'Q'+q.number),bars:rows.map(p=>({
          ...bar(aliases.get(p.uid)!,'',null),cells:group.map(q=>q.cells.get(p.uid)?.status ?? 'ineligible')
        }))});
      }
    } else {
      for (const group of report.scoreGroups) {
        panels.push({title:group.title+'（百分制）',bars:rows.map(p=>{
          const points=group.samples.get(p.uid)?.percent ?? null;
          return bar(aliases.get(p.uid)!,average(points),points===null ? null : points/100);
        })});
      }
      panels.push({title:'作答完成率',bars:rows.map(p=>ratio(aliases.get(p.uid)!,p.completion))});
      if (report.gradedCount) panels.push({title:'答對率',bars:rows.map(p=>ratio(aliases.get(p.uid)!,p.accuracy))});
      if (selected) panels.push({title:'逐題紀錄',bars:report.questions.map(q=>{
        const status=q.cells.get(selected)?.status;
        return {...bar('Q'+q.number+' · '+q.question.prompt,'',null),cells:[status ?? 'ineligible']};
      })});
    }
  } else if (tab==='export' || tab==='questions') {
    title=tab==='export' ? '活動分析' : '逐題分析';
  } else {
    panels.push({title:'各題作答率',bars:report.questions.map(q=>ratio('Q'+q.number+' · '+q.question.prompt,q.completion))});
    const graded=report.questions.filter(q=>q.graded);
    if (graded.length) panels.push({title:'各題答對率',bars:graded.map(q=>ratio('Q'+q.number+' · '+q.question.prompt,q.accuracy))});
    for (const g of report.scoreGroups) {
      if (g.rated) panels.push(ranges(g));
      panels.push({title:g.speed ? '競答得分人數' : '得分人數',bars:[
        count('得分',g.positive,g.eligible),count('零分',g.zero,g.eligible),count('待評分',g.pending,g.eligible),count('未答',g.missing,g.eligible)
      ]});
    }
    const scored=report.questions.filter(q=>q.scores);
    if (scored.length) panels.push({title:'各題得分人數',bars:scored.map(q=>
      count('Q'+q.number+' · '+q.question.prompt,q.scores!.positive,q.eligible)
    )});
    if (report.gradedCount) panels.push({title:'答對題數分布',bars:report.distribution.filter(b=>b.count).map(b=>count(b.correct+' 題',b.count,report.members))});
  }
  const slides:AnalysisSlide[]=[];
  // Keep related panels side by side and split long lists at the same row.
  const limit=7;
  for(let i=0;i<panels.length;i+=2) {
    const pair=panels.slice(i,i+2);
    const length=Math.max(1,...pair.map(p=>p.bars.length));
    for(let j=0;j<length;j+=limit) {
      const page=pair.filter(p=>j===0 || j<p.bars.length).map(p=>({...p,bars:p.bars.slice(j,j+limit)}));
      slides.push({title,scope,metrics,panels:page});
    }
  }
  return slides.length ? slides : [{title,scope,metrics,panels:[]}];
}
