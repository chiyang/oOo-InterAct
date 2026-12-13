import {reportQuestions,speedStandings,type ActivityRecords} from './room-report';
import {lastQuiz} from './speed-leaderboard';

// Only count closed rounds. Never blend competition points with regular grades.
export function roster(source:ActivityRecords & {currentActivityId?:string|null}) {
  const current=source.published[source.currentActivityId ?? ''];
  const quiz=current?.speedScoring ? current : lastQuiz(source.published);
  const group=quiz?.quizGroup;
  const board=quiz ? speedStandings(source,group?.id ?? null).entries : [];
  const points=new Map(board.map(entry=>[entry.uid,entry.score]));
  const scores=new Map<string,number>();
  const rounds=Object.fromEntries(Object.entries(source.published).filter(([,round])=>
    !round.speedScoring && (round.closedAt || source.state.phase==='ended')));
  for (const question of reportQuestions({...source,published:rounds})) {
    for (const [uid,cell] of question.cells) {
      if (cell.score!==null) scores.set(uid,(scores.get(uid) ?? 0)+cell.score);
    }
  }

  // The last question stays selected after closing. Keep both columns, but switch the sort order back.
  const playing=source.state.phase==='active' && current?.speedScoring &&
    (current.closedAt===undefined || (group && group.number<group.total));
  const byQuiz=points.size>0 && (!scores.size || !!playing);
  const anonymous=quiz?.quizSettings?.anonymous && (current?.speedScoring || points.size>0);
  const ordered=[...source.members].sort((a,b)=>a.joinedAt-b.joinedAt || a.uid.localeCompare(b.uid));
  const rows=ordered.map(({uid,label,joinedAt,displayCode},i)=>{
    const raw=scores.get(uid);
    const name=anonymous || !label.trim() || label.includes('@') ? '學員 '+(i+1) : label+(displayCode ? '（'+(i+1)+'）' : '');
    return {name,joinedAt,score:raw===undefined ? null : Number(raw.toFixed(2)),points:points.get(uid) ?? null};
  });
  const key=byQuiz ? 'points' : 'score';
  rows.sort((a,b)=>(b[key] ?? -1)-(a[key] ?? -1) || b.joinedAt-a.joinedAt);
  return {rows,hasScores:scores.size>0,hasPoints:points.size>0,byQuiz,quizTitle:group?.title};
}
