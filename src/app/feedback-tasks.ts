import {feedbackCapabilities, withFeedbackChoices, type FeedbackChoices} from './ai-assessment';
import {databaseRoot} from './config';
import {replaySelection} from './result-display';
import {feedbackPath} from './feedback-progress';
export {feedbackPath} from './feedback-progress';
import {get, ref, set, update, type Database} from 'firebase/database';
import {type Question, type RoomDraft} from './activity-content';
import {validScore} from './score-precision';
import {responseVersions, scoreChart, scoreDistribution} from './score-distribution';
import {GeminiRateLimited, GeminiUnavailable} from './gemini-connection';
import {activityQuestions, questionWithLiveOptions, gradePath, presentActivityResult, refreshPublishedScores, repliesToQuestion, summarizeReplies, type PublishedActivity, type ActivityResponses} from './activity-session';
import {parseWordEdits} from './format-summary';
import {checkAvailable, runQueue, taskPath, type QueueControl, type ScoreTarget} from './ai-queue';
import {classInput, personalInput, estimateFeedback, type FeedbackResult, type FeedbackInput, type FeedbackMode} from './ai-feedback';
import {reviewPath, type ScoreReview} from './ai-score-run';
import type {ScoreImage} from './ai-score';
import {reportQuestions} from './room-report';
import {displayRoomMembers, roomPath} from './rooms';

export interface FeedbackRecord {
  rev:number;
  task:string;
  state:'pending'|'sending'|'draft'|'delivered'|'discarded'|'accepted';
  model:string;
  extra?:string;
  text?:string;
  basis?:string;
  suggestion?:number;
  adopted?:boolean;
  receivedAt?:number;
  editedResponses?:string;
  withScore?:boolean;
}
export interface FeedbackEntry {
  key:string;
  label:string;
  receivedAt?:number;
  prior?:FeedbackRecord;
  input:FeedbackInput;
  edited?:boolean;
  reviewOnly?:boolean;
  retryTask?:string;
}
export interface FeedbackPlan {
  target:ScoreTarget;
  mode:FeedbackMode | 'assessment';
  unknown:number;
  remaining:boolean;
  question:Question;
  entries:FeedbackEntry[];
  count:number;
  versions:Record<string,number>;
  choices?:FeedbackChoices;
  includeScore:boolean;
  reveal:boolean;
  references?:Record<string,boolean>;
}
export interface FeedbackRequest {
  plan:FeedbackPlan;
  model:string;
  extra:string;
  withResults?:boolean;
  publish?:boolean;
  presentPast?:boolean;
}

export function feedbackAddress(target:ScoreTarget,mode:FeedbackMode,key:string,published = false) {
  return feedbackPath(target,published) + '/' + mode + '/' + key;
}
const stale = '題目、作答或點評已更新，請重新開啟。';

// A resume preview includes unknown attempts. Only dispatch it after the
// teacher has confirmed those attempts. Background planning defaults to missing.
export type AssessmentAction = 'missing'|'retry'|'resume'|'rewriteClass'|'rewritePersonal';
interface AssessmentRequestOptions {
  choices?:FeedbackChoices;
  action?:AssessmentAction;
  reveal?:boolean;
  references?:Record<string,boolean>;
}

export function personalWork(q:Question,action:AssessmentAction,graded:boolean,attached:boolean,
  prior?:FeedbackRecord,attempt?:ScoreReview) {
  const unknown=prior?.state==='sending' || (!graded && attempt?.state==='sending');
  const retry=action==='retry' || (action==='resume' && unknown);
  const retryTask=attempt?.state==='unavailable' || (retry && attempt?.state==='sending') ? attempt.task : undefined;
  const selected=action!=='rewriteClass' && retry===unknown;
  const comment=selected && !!q.ai?.individualFeedback && (action==='rewritePersonal' ||
    retry || prior?.state==='pending' || (!attached && !prior?.text && prior?.state!=='discarded'));
  const evaluate=selected && !!q.ai?.scoring && !graded && action!=='rewritePersonal' &&
    !(q.ai.directScore && attempt && !retryTask) && prior?.suggestion===undefined;
  return {unknown,comment,evaluate,retryTask};
}

export function planAssessment(db:Database,target:ScoreTarget,options:AssessmentRequestOptions={}) {
  return buildPlan(db,target,'assessment',undefined,true,options);
}

export function planFeedback(db:Database,target:ScoreTarget,mode:FeedbackMode,includeScore?:boolean,allowReview=false) {
  return buildPlan(db,target,mode,includeScore,allowReview,{});
}

async function buildPlan(db:Database,target:ScoreTarget,mode:FeedbackPlan['mode'],includeScore:boolean|undefined,
  allowReview:boolean,options:AssessmentRequestOptions): Promise<FeedbackPlan> {
  const {room,round,question,closedAt} = target;
  const path = roomPath(room);
  const combined=mode==='assessment';
  const action=options.action ?? 'missing';
  const [publication,draft,submissions,roster,previous,grades,attempts,attached] = await Promise.all([
    get(ref(db,path+'/published/'+round)), get(ref(db,path+'/drafts/'+question)),
    get(ref(db,path+'/replies/'+round)), get(ref(db,path+'/members')),
    get(ref(db,feedbackPath(target,false))), get(ref(db,gradePath(room,round)+'/'+question)),
    get(ref(db,reviewPath(room,round)+'/'+question)),combined ? get(ref(db,feedbackPath(target,true))) : undefined,
    allowReview ? undefined : checkAvailable(db)
  ]);
  const activity: PublishedActivity = publication.val();
  const saved: RoomDraft = draft.val();
  const live = activity && activityQuestions(activity,round).find(item=>item.id===question);
  if (!closedAt || activity?.closedAt !== closedAt || !saved?.question || !live) throw new Error(stale);
  const original = questionWithLiveOptions(saved.question,live.question);
  const q = options.choices ? withFeedbackChoices(original,options.choices) : {...original};
  if (mode === 'individual' && !q.ai?.individualFeedback && (!q.ai?.scoring || q.ai.directScore)) {
    throw new Error('此題不支援個人點評。');
  }
  const released = activity.form ? activity.formResult?.questions[question] : activity.result;
  const reveal = options.reveal ?? !!released?.correct;
  const reference=options.references?.[question] ?? (released ? !!released.reference : original.shareReference);
  if (reference) q.shareReference=true;
  else delete q.shareReference;
  const members = displayRoomMembers(roster.val() ?? {});
  const responses: ActivityResponses = submissions.val() ?? {};
  const replies = repliesToQuestion(responses,question,q);
  const count = Object.keys(replies).length;
  if (!count) throw new Error('此題尚無可用的作答。');
  const entries: FeedbackEntry[] = [];
  const personal=previous.child('individual');
  const pending = Object.values<FeedbackRecord>(personal.val() ?? {}).find(r=>r.state==='pending');
  const withScore = mode!=='class' && !!q.ai?.scoring && (combined || (includeScore ?? pending?.withScore ?? !q.ai.directScore));
  const priorClass:FeedbackRecord|undefined=previous.child('class/all').val() ?? undefined;
  const classUnknown=priorClass?.state==='sending';
  let unknown=classUnknown && q.ai?.classFeedback && action!=='rewritePersonal' ? 1 : 0;
  const missingClass=priorClass?.state==='pending' || (!priorClass && !attached?.hasChild('class/all'));
  let unfinishedPersonal=false;
  if (mode!=='class' && action!=='rewriteClass' && (q.ai?.individualFeedback || withScore)) {
    for (const {uid,label,displayCode} of members) {
      const reply = replies[uid];
      if (!reply?.value.trim()) continue;
      const latest = grades.child(uid).child('receivedAt').val() === reply.receivedAt;
      const prior:FeedbackRecord|undefined=personal.child(uid).val() ?? undefined;
      const attempt=attempts.child(uid).val();
      const directAttempt=attempt?.receivedAt===reply.receivedAt;
      const work=personalWork(q,action,latest,!!attached?.hasChild('individual/'+uid),prior,directAttempt ? attempt : undefined);
      if (work.unknown) unknown++;
      if (combined && action==='retry') {
        const todo=personalWork(q,'missing',latest,!!attached?.hasChild('individual/'+uid),prior,directAttempt ? attempt : undefined);
        unfinishedPersonal ||= todo.comment || todo.evaluate;
      } else if (combined && work.unknown && action!=='resume') unfinishedPersonal=true;
      const evaluate=combined ? work.evaluate : withScore && !latest && !(q.ai?.directScore && directAttempt);
      const reviewOnly=!combined && !q.ai?.individualFeedback && !evaluate && prior?.state==='draft';
      const comment=combined ? work.comment : !!q.ai?.individualFeedback;
      if (!comment && !evaluate && !reviewOnly) continue;
      const source=comment ? q : {...q,ai:{...q.ai,individualFeedback:false}};
      entries.push({key:uid,label:label+(displayCode ? ' _'+displayCode : ''),receivedAt:reply.receivedAt,
        prior,reviewOnly,retryTask:work.retryTask,input:personalInput(source,reply,reveal,evaluate || reviewOnly)});
    }
  }
  // A normal resume never resends a request whose outcome is unknown.
  // The class request stays pending until all individual requests are settled.
  const jointClass = combined && !!q.ai?.classFeedback;
  const needsClass = (action==='missing' && missingClass) || (action==='resume' && (missingClass || classUnknown)) ||
    (action==='retry' && (classUnknown || (priorClass?.state==='pending' && unknown>0)));
  const readyForClass = !unfinishedPersonal && needsClass;
  const includeClass = mode==='class' || (jointClass && (action==='rewriteClass' || readyForClass));
  const remaining=unfinishedPersonal || (jointClass && !includeClass &&
    (action==='retry' || action==='missing') && (classUnknown || missingClass));
  if (includeClass) {
    const questionReport = reportQuestions({state:{phase:'active'}, members, drafts:{[question]:saved},
      published:{[round]:activity},replies:{[round]:responses}}).find(r=>r.id===question)!;
    if (q.kind === 'cloud') {
      const edits = await get(ref(db,path+'/wordEdits/'+round));
      questionReport.result = summarizeReplies(q,replies,false,questionReport.eligible,undefined,parseWordEdits(edits.val())[question]);
    }
    entries.push({key:'all',label:'全班',prior:priorClass,input:classInput(q,questionReport,Object.values(replies),reveal)});
  }
  for (const entry of entries) {
    if (entry.prior?.editedResponses !== undefined) editResponses(entry,entry.prior.editedResponses);
  }
  return {target,mode,choices:options.choices,question:q,entries,count,includeScore:withScore,reveal,references:options.references,unknown,remaining,versions:responseVersions(replies)};
}

export function editResponses(entry:FeedbackEntry,text:string) {
  entry.input.responses = text;
  entry.edited = true;
}

export interface FeedbackRunner extends Omit<QueueControl,'parallel'> {
  media(input: FeedbackInput): Promise<ScoreImage[]>;
  generate(input:FeedbackInput,images:ScoreImage[]):Promise<FeedbackResult>;
}

export async function runFeedback(db:Database, request:FeedbackRequest, runner:FeedbackRunner) {
  const {model,extra,plan} = request;
  const {target,mode} = plan;
  const {room,round,question} = target;
  // Older rules expose publishedFeedback immediately. Check before sending anything.
  const combined=mode==='assessment';
  if (combined || request.withResults) await get(ref(db,databaseRoot+'/capabilities/'+(combined?'assessment':'scoreStep')));
  const entries = plan.entries.map(entry=>({...entry,estimate:estimateFeedback(entry.input,extra)}));
  if (mode === 'class' && (entries.length !== 1 || entries[0].key !== 'all')) throw new Error(stale);
  if (entries.some(e => e.reviewOnly || (!combined && e.input.mode !== mode) || e.estimate.total > 900000 ||
    (!e.input.responses.trim() && e.input.mode === 'individual' && !e.input.images.some(img=>img.ink))) || extra.length > 2000) {
    throw new Error('請檢查點評模式或縮減資料量，本次沒有送出。');
  }
  const stamp = (e:FeedbackEntry,task:string) => ({
    task,model,...(extra.trim() ? {extra:extra.trim()} : {}),...(e.receivedAt ? {receivedAt:e.receivedAt} : {}),
    ...(e.edited ? {editedResponses:e.input.responses} : {}),...(e.input.mode==='individual' ? {withScore:!!e.input.maximum} : {})
  });
  let sent = false;
  await runQueue(db,target,mode,entries,{...runner,parallel:false,remaining:plan.remaining},async (entry,{id,ready,live})=>{
    const {key,receivedAt,prior} = entry;
    let input=entry.input;
    const dest = feedbackAddress(target,input.mode,key);
    // Grading alone must not replace an existing comment or manufacture a draft.
    const gradeOnly = input.direct && !input.comment;
    const log = reviewPath(room,round)+'/'+question+'/'+key;
    const grade = gradePath(room,round)+'/'+question+'/'+key;
    const rev = (prior?.rev ?? 0) + 2;
    if (input.direct) {
      const [attempt,score] = await Promise.all([get(ref(db,log)),get(ref(db,grade))]);
      if (score.child('receivedAt').val()===receivedAt) {
        if (gradeOnly) return true;
        throw new Error(stale);
      }
      if (attempt.child('receivedAt').val()===receivedAt &&
          (!entry.retryTask || attempt.child('task').val()!==entry.retryTask || !['sending','unavailable'].includes(attempt.child('state').val()))) throw new Error(stale);
    }
    if (combined && input.mode==='class' && plan.question.ai?.directScore && plan.question.manualPoints) {
      // Resolve only aggregate scores, after the individual writes have been acknowledged.
      const grades = await get(ref(db,gradePath(room,round)+'/'+question));
      const scores = scoreDistribution(plan.question.manualPoints,target.closedAt,plan.versions,grades.val() ?? {},plan.question.scoreStep);
      const {maximum,graded,average,bars} = scoreChart(scores);
      if (graded) {
        const distribution = {maximum,graded,average,bars:bars.filter(bar=>bar.count)};
        input={...input,material:{...input.material,scoreDistribution:distribution}};
      }
    }
    const images = await runner.media(input);
    if (images.reduce((n,i)=>n+i.data.length,0) + entry.estimate.total*3 > 19000000) {
      throw new Error('圖片與文字總量過大，請縮減內容。');
    }
    // The previous result is durable. Wait before claiming the next dispatch,
    // including the transition from personal feedback to the class summary.
    if (sent) await new Promise(resolve=>setTimeout(resolve,1000));
    if (!await ready()) return false;
    const record = stamp(entry,id);
    await update(ref(db),{
      ...(!gradeOnly ? {[dest]:{...record,state:'sending',rev}} : {}),
      ...(input.direct ? {[log]:{task:id,model,receivedAt,state:'sending'}} : {})
    });
    live();
    if (runner.cancelled()) return false;
    let result: FeedbackResult;
    try {
      sent = true;
      result = await runner.generate(input,images);
    } catch (e) {
      if (e instanceof GeminiRateLimited || e instanceof GeminiUnavailable) {
        live();
        // Explicit 429/503 responses can resume. Timeouts and disconnects keep the
        // sending marker until the teacher explicitly retries an unknown result.
        const pending:Record<string,unknown> = {};
        if (!gradeOnly) pending[dest]={...record,state:'pending',rev:rev+1};
        if (input.direct && (await get(ref(db,grade))).child('receivedAt').val()!==receivedAt) {
          pending[log]={task:id,model,receivedAt,state:'unavailable'};
        }
        if (Object.keys(pending).length) await update(ref(db),pending);
      }
      throw e;
    }
    live();
    const {text,evaluation} = result;
    const score = evaluation?.score;
    const valid = evaluation?.needsReview === false && !!input.maximum && validScore(score,input.maximum,input.scoreStep);
    const attach = (combined || request.withResults) && !!text;
    const draft:FeedbackRecord = {
      ...record,state:attach?'delivered':'draft',rev:rev+1,...(text ? {text} : {}),
      ...(evaluation ? {basis:evaluation.basis} : {}),
      ...(valid && !input.direct ? {suggestion:score} : {})
    };
    const waiting = taskPath(target,input.mode)+'/waiting/'+key;
    const changes:Record<string,unknown> = gradeOnly ? {} : {[dest]:draft,[waiting]:attach && draft.suggestion===undefined ? null : true};
    if (attach) changes[feedbackAddress(target,input.mode,key,true)] = {text,...(receivedAt ? {receivedAt} : {})};
    if (input.direct && evaluation) {
      changes[log] = {task:id,model,receivedAt,state:valid ? 'scored' : 'review',basis:evaluation.basis};
      if (valid) changes[grade] = {aiTask:id,score,receivedAt};
    }
    try { await update(ref(db), changes); }
    catch (error) {
      if (!input.direct || (await get(ref(db,grade))).child('receivedAt').val() !== receivedAt) throw error;
      delete changes[log];
      delete changes[grade];
      await update(ref(db),changes);
    }
    if (input.direct && valid) await refreshPublishedScores(db,room,round,question,target.closedAt,plan.versions);
    return true;
  },async task=>{
    if (combined && plan.choices) {
      await set(ref(db,taskPath(target,'assessment')+'/settings'), {
        // Existing database rules require this flag even for serial dispatch.
        ...plan.choices, id:task, closedAt:target.closedAt, model, parallel:false
      });
    }
    // Switch the display only on an explicit start, never on a progress or completion event.
    if (request.presentPast || request.publish) {
      const replay = request.presentPast ? replaySelection(target,feedbackCapabilities(plan.question)) : undefined;
      const live = request.presentPast || (await get(ref(db,roomPath(room)+'/currentActivityId'))).val()===round;
      if (live) await presentActivityResult(db,room,round,{presentation:target,replay,revealAnswer:plan.reveal,references:plan.references});
    }
    if (runner.cancelled()) return;
    const changes:Record<string,unknown> = {};
    for (const e of entries) {
      if (e.input.direct && !e.input.comment) continue;
      changes[feedbackAddress(target,e.input.mode,e.key)] = {...stamp(e,task),state:'pending',rev:(e.prior?.rev ?? 0)+1};
      changes[taskPath(target,e.input.mode)+'/waiting/'+e.key] = null;
    }
    if (Object.keys(changes).length) await update(ref(db),changes);
  });
}

export interface ReviewAction {key:string; record:FeedbackRecord; text:string}

// Rules compare the previous grade, answer timestamp, suggestion and draft revision in one write.
export async function adoptSuggestion(db:Database,target:ScoreTarget,key:string,record:FeedbackRecord) {
  if (record.suggestion===undefined || record.adopted || !record.receivedAt) throw new Error(stale);
  const {room,round,question}=target;
  const updated:FeedbackRecord = {...record,rev:record.rev+1,adopted:true,state:record.text ? record.state : 'accepted'};
  await update(ref(db),{
    [feedbackAddress(target,'individual',key)]:updated,
    [gradePath(room,round)+'/'+question+'/'+key]:{score:record.suggestion,receivedAt:record.receivedAt,source:'suggestion'},
    ...(!record.text || record.state==='delivered' ? {[taskPath(target,'individual')+'/waiting/'+key]:null} : {})
  });
  await refreshPublishedScores(db,room,round,question,target.closedAt);
  return updated;
}

export async function reviewFeedback(db:Database, target:ScoreTarget, mode:FeedbackMode,
  items:ReviewAction[], action:'save'|'deliver'|'withdraw'|'discard') {
  if (!items.length) throw new Error('沒有可更新的點評。');
  if (action==='deliver') await get(ref(db,databaseRoot+'/capabilities/scoreStep'));
  const changes:Record<string,unknown> = {};
  for (const {key,record,text} of items) {
    const content = text.trim();
    const address = feedbackAddress(target,mode,key);
    const published = feedbackAddress(target,mode,key,true);
    const rev = record.rev + 1;
    changes[taskPath(target,mode)+'/waiting/'+key] =
      action==='save' || (action==='withdraw' && record.text) ||
      (action==='deliver' && record.suggestion!==undefined && !record.adopted) ? true : null;
    if (action === 'discard') {
      if (record.state==='delivered') changes[published] = null;
      changes[address] = {task:record.task,model:record.model,rev,state:'discarded',
        ...(record.receivedAt ? {receivedAt:record.receivedAt} : {})};
      continue;
    }
    if (action === 'withdraw') {
      changes[published] = null;
      changes[address] = {...record,rev,state:record.text ? 'draft' : 'discarded'};
      continue;
    }
    if (!content || content.length > 4000 || !record.text) throw new Error('點評須為 1 至 4,000 個字元。');
    changes[address] = {...record,text:content,rev,state:action==='deliver'?'delivered':'draft'};
    // Only the text belongs in results. Keep scores and model metadata private.
    if (action === 'deliver') changes[published] = {text:content,...(record.receivedAt ? {receivedAt:record.receivedAt} : {})};
  }
  await update(ref(db),changes);
  return items.map(({key})=>({key,record:changes[feedbackAddress(target,mode,key)] as FeedbackRecord}));
}
