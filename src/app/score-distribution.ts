import type {QuestionReply, TeacherGrade} from './activity-session';
import {validScore, type ScoreStep} from './score-precision';

export interface ScoreDistribution {
  maximum:number;
  closedAt:number;
  scoreStep?:ScoreStep;
  counts?:Record<string,number>;
}

export function responseVersions(replies:Record<string,QuestionReply>) {
  return Object.fromEntries(Object.entries(replies).map(([uid,reply])=>[uid,reply.receivedAt]));
}

// Firebase keys cannot contain a decimal point. Keep exact counts in integer units of the selected step.
export function scoreDistribution(maximum:number, closedAt:number, versions:Record<string,number>,
  grades:Record<string,TeacherGrade> = {}, scoreStep:ScoreStep = 1): ScoreDistribution {
  const counts:Record<string,number>={};
  const scale = 1 / scoreStep;
  for (const [uid,receivedAt] of Object.entries(versions)) {
    const grade=grades[uid];
    if (!grade || grade.receivedAt!==receivedAt || !validScore(grade.score,maximum,scoreStep)) continue;
    const key='s'+Math.round(grade.score*scale);
    counts[key]=(counts[key] ?? 0)+1;
  }
  return {maximum,closedAt,...(scoreStep===1 ? {} : {scoreStep}),...(Object.keys(counts).length ? {counts} : {})};
}

export function scoreChart(data:ScoreDistribution) {
  const {maximum,counts,scoreStep=1}=data;
  const scale=1/scoreStep;
  const last=maximum*scale;
  const width=Math.max(1,Math.ceil(last/10));
  const bars:{range:string;count:number}[]=[];
  const label=(units:number)=>String(units/scale);
  for (let low=0;low<=last;low+=width) {
    const high=Math.min(last,low+width-1);
    bars.push({range:low===high ? label(low) : label(low)+'–'+label(high),count:0});
  }
  let graded=0, sum=0;
  for (const [key,count] of Object.entries(counts ?? {})) {
    const units=Number(key.slice(1));
    if (!Number.isInteger(units) || units<0 || units>last) continue;
    bars[Math.floor(units/width)].count+=count;
    graded+=count;
    sum+=units*count;
  }
  return {maximum,bars,graded,grouped:width>1,average:graded ? sum/(scale*graded) : null,peak:Math.max(1,...bars.map(b=>b.count))};
}
