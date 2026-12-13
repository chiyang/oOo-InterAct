import {get, onValue, ref, runTransaction, serverTimestamp, set, type Database} from 'firebase/database';
import {newActivityId} from './activity-content';
import {databaseRoot} from './config';
import {readServerOffset, roomPath} from './rooms';
import {saveFeedbackProgress, type FeedbackProgress} from './feedback-progress';

export interface ScoreTarget {room: string; round: string; question: string; closedAt: number}
export type TaskMode = FeedbackProgress['mode'] | 'answer';
export const lockPath = databaseRoot + '/aiLock';
export const lease = 90000;
export const taskPath = (target:ScoreTarget,mode:TaskMode) =>
  roomPath(target.room)+'/aiTasks/'+target.round+'/'+target.question+'/'+mode;
export interface TaskInfo {
  id:string;
  closedAt:number;
  title:string;
  updatedAt:number;
  done:number;
  total:number;
  state:FeedbackProgress['state'];
}
const conflict = '另一項 AI 任務執行中。若原分頁已關閉，請等候最多 90 秒再試。';

export async function checkAvailable(db: Database) {
  const [lock, offset] = await Promise.all([get(ref(db, lockPath)), readServerOffset(db)]);
  if (lock.exists() && lock.val().heartbeat + lease > Date.now() + offset) throw new Error(conflict);
}

export interface QueueControl {
  current(): boolean;
  cancelled(): boolean;
  parallel: boolean;
  remaining?: boolean;
  progress(done: number, total: number, taskId: string): void;
}
export interface Dispatch {
  id: string;
  ready(): Promise<boolean>;
  live(): void;
}

// The lease lives above rooms. Each dispatch is acknowledged by the server before a model call.
// Completed grades and unresolved attempts survive closing the browser without retaining tokens.
export async function runQueue<T extends {estimate: {total:number}; input:{prompt:string;mode?:string}}>(
  db: Database, target: ScoreTarget, mode: TaskMode, items: T[], runner: QueueControl,
  process: (entry: T, dispatch: Dispatch) => Promise<boolean>, setup?: (task: string) => Promise<void>
) {
  const {room, round, closedAt} = target;
  const id = newActivityId();
  const lock = ref(db, lockPath);
  const info = ref(db, taskPath(target,mode)+'/info');
  const offset = await readServerOffset(db);
  const total = items.length;
  const individual = items.filter(item=>item.input.mode!=='class').sort((a,b)=>a.estimate.total-b.estimate.total);
  const whole = items.filter(item=>item.input.mode==='class');
  if (!total) throw new Error('沒有待送出的回答。');
  let done = 0, acquired = false, failure: unknown;
  const live = () => { if (!runner.current()) throw new Error('連線或帳號已變更，AI 任務已停止。'); };
  const hold = onValue(lock, () => {}, () => {});
  async function claim() {
    live();
    const result = await runTransaction(lock, current => {
      if (acquired ? current?.id !== id || current.heartbeat + lease <= Date.now() + offset : current && current.heartbeat + lease > Date.now() + offset) return;
      return {...target, mode, id, heartbeat: serverTimestamp()};
    }, {applyLocally: false});
    if (!result.committed) throw new Error(conflict);
    acquired = true;
    live();
  }
  async function progress(state: FeedbackProgress['state']) {
    runner.progress(done, total, id);
    if (!runner.current()) return;
    // Keep a small teacher-only index, even after moving on to another question.
    const title=items[0].input.prompt.slice(0,100);
    await set(info,{id,title,closedAt,updatedAt:serverTimestamp(),done,total,state});
    // The selected question has its own public display. Leave grading progress untouched.
    if (mode==='answer') return;
    // Keep the original round's progress current even if the teacher moves on.
    // Audience permissions determine whether that round is being shown.
    try {
      if ((await get(lock)).val()?.id === id) {
        await saveFeedbackProgress(db, room, {taskId:id, activityId:round, questionId:target.question, closedAt, mode, done, total, state});
      }
    } catch { /* The audience feed is optional and independent of the scores. */ }
  }
  async function ready() {
    if (failure || runner.cancelled()) return false;
    await claim();
    return !runner.cancelled() && !failure;
  }
  async function worker(pending: T[], long: boolean) {
    try {
      while (pending.length && !failure && !runner.cancelled()) {
        live();
        const item = long ? pending.pop()! : pending.shift()!;
        if (!await process(item, {id, live, ready})) return;
        done++;
        await progress('working');
      }
    } catch (reason) { failure ??= reason; }
  }
  try {
    await get(lock);
    if (runner.cancelled()) return;
    await claim();
    if (!runner.cancelled()) await setup?.(id);
    await progress('working');
    // Keep a single lease and progress count. Both workers must finish persisting
    // scores and comments before the class request is eligible for dispatch.
    const parallel = runner.parallel && individual.length > 1;
    if (parallel) await Promise.all([worker(individual,false),worker(individual,true)]);
    else await worker(individual,false);
    if (whole.length && done === total - whole.length && !failure && !runner.cancelled()) await worker(whole,false);
    await progress(failure || runner.cancelled() || runner.remaining ? 'paused' : 'completed');
    if (failure) throw failure;
    return done;
  } finally {
    try {
      if (acquired) await runTransaction(lock, current => current?.id === id ? null : undefined, {applyLocally:false});
    } finally { hold(); }
  }
}
