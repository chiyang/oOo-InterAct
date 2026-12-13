import {get, onValue, ref, runTransaction, serverTimestamp, set, type Database} from 'firebase/database';
import {roomPath} from './rooms';

export interface QuestionFloor {round:string; question:string; closedAt:number}
export type AudienceQuestion = {receivedAt:number; text?:string; none?:true};
export type FloorResponses = Record<string,AudienceQuestion>;
export type AudienceQuestions = Record<string,Record<string,Record<string,FloorResponses>>>;

export const floorPath=(room:string)=>roomPath(room)+'/questionFloor';
export const questionsPath=(room:string)=>roomPath(room)+'/audienceQuestions';
export function responsePath(room:string, target:QuestionFloor, uid:string) {
  return [questionsPath(room),target.round,target.question,'v'+target.closedAt,uid].join('/');
}
export function sameFloor(a:QuestionFloor|null, b:QuestionFloor) {
  return a?.round===b.round && a.question===b.question && a.closedAt===b.closedAt;
}

export function watchFloor(db:Database,room:string,receive:(value:QuestionFloor|null)=>void) {
  return onValue(ref(db,floorPath(room)),snapshot=>receive(snapshot.val()),()=>receive(null));
}

export async function setFloor(db:Database,room:string,target:QuestionFloor,open:boolean) {
  const path=ref(db,floorPath(room));
  if (open) return set(path,target);
  // Never let a delayed stop action close the next question.
  // Keep the snapshot cached until the transaction checks the target, even on a fresh tab.
  const off=onValue(path,()=>{});
  try {
    await get(path);
    const result=await runTransaction(path,(current:QuestionFloor|null)=>
      sameFloor(current,target) ? null : undefined,{applyLocally:false});
    if (!result.committed && result.snapshot.exists()) throw new Error('提問題目已變更。');
  } finally { off(); }
}

export async function ask(db:Database,room:string,target:QuestionFloor,uid:string,question:string|null) {
  const text=question?.trim();
  if (question!==null && (!text || text.length>1000)) throw new Error('請輸入 1 至 1,000 字的問題。');
  await set(ref(db,responsePath(room,target,uid)),{
    ...(text ? {text} : {none:true}),receivedAt:serverTimestamp()
  });
}
