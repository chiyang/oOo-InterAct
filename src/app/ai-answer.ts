import {get, onValue, ref, runTransaction, set, type Database} from 'firebase/database';
import {activityQuestions, replaceRoomDisplay, type PublishedActivity} from './activity-session';
import {aiAnswerPath, roomPath} from './rooms';
import {lease, runQueue, type QueueControl, type ScoreTarget} from './ai-queue';
import type {PublicQuestion} from './activity-content';

export interface SharedAnswer {
  id:string;
  round:string;
  question:string;
  closedAt:number;
  prompt:string;
  text?:string;
}
export type SavedAnswer = SharedAnswer & {text:string};
export interface AnswerRequest {target:ScoreTarget; prompt:string; canPresent?:()=>boolean}
export const answerHistoryPath=(room:string)=>roomPath(room)+'/aiAnswerHistory';

export function watchAnswer(db:Database, room:string, receive:(answer:SharedAnswer|null)=>void) {
  let timer:ReturnType<typeof setTimeout>|undefined;
  const stop=onValue(ref(db,aiAnswerPath(room)),snapshot=>{
    clearTimeout(timer);
    const value:SharedAnswer|null=snapshot.val();
    receive(value);
    // A tab may close while Gemini is working. Don't leave a permanent loading screen.
    if (value && !value.text) timer=setTimeout(()=>receive(null),lease);
  },()=>receive(null));
  return ()=>{clearTimeout(timer);stop();};
}

// Never let a late response or a stale close button replace another display.
export async function changeSharedAnswer(db:Database,room:string,id:string,answer:SavedAnswer|null) {
  const path=ref(db,aiAnswerPath(room));
  const off=onValue(path,()=>{});
  try {
    await get(path);
    const result=await runTransaction(path,(previous:SharedAnswer|null)=>
      previous?.id===id ? answer : undefined,{applyLocally:false});
    return result.committed;
  } finally { off(); }
}

export async function runAnswer(db:Database,request:AnswerRequest,runner:QueueControl,
  generate:(prompt:string,source:PublicQuestion)=>Promise<string>) {
  const {target,prompt}=request;
  const {room,round,question,closedAt}=target;
  if (!prompt.trim() || prompt.length>1000) throw new Error('提問內容無效。');
  const activity:PublishedActivity|null=(await get(ref(db,roomPath(room)+'/published/'+round))).val();
  const source=activity?.closedAt===closedAt && activityQuestions(activity,round).find(item=>item.id===question)?.question;
  if (!source) throw new Error('題目已變更，請重新確認。');
  const input={prompt,mode:'answer'};
  const estimate={total:Math.ceil(new TextEncoder().encode(prompt+source.prompt+(source.material ?? '')).length/3)};
  let display:SharedAnswer|undefined;
  let saved=false;
  try {
    await runQueue(db,target,'answer',[{input,estimate}],runner,async(_,dispatch)=>{
      if (!await dispatch.ready()) return false;
      const selected={id:dispatch.id,round,question,closedAt,prompt};
      if (request.canPresent?.()!==false) {
        display=selected;
        await replaceRoomDisplay(db,room,display);
      }
      dispatch.live();
      if (runner.cancelled()) return false;
      const text=(await generate(prompt,source)).trim();
      if (!text || text.length>2000) throw new Error('沒有可公布的回答。');
      if (!await dispatch.ready()) return false;
      const answer={...selected,text};
      await set(ref(db,answerHistoryPath(room)+'/'+dispatch.id),answer);
      if (display && !runner.cancelled()) await changeSharedAnswer(db,room,dispatch.id,answer);
      saved=true;
      return true;
    });
  } finally {
    if (display && (!saved || runner.cancelled())) await changeSharedAnswer(db,room,display.id,null);
  }
}
