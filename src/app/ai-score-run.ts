import {get, ref, set, update, type Database} from 'firebase/database';
import {type Question} from './activity-content';
import {validScore} from './score-precision';
import {responseVersions} from './score-distribution';
import {activityQuestions, questionWithLiveOptions, gradePath, refreshPublishedScores, repliesToQuestion, type PublishedActivity, type TeacherGrade} from './activity-session';
import {InvalidScore, scoreEstimate, scoreInput, type ScoreImage, type ScoreInput, type ScoreResult} from './ai-score';
import {checkAvailable, runQueue, type Dispatch, type ScoreTarget} from './ai-queue';
export type {ScoreTarget} from './ai-queue';
import {isPermissionDenied} from './firebase';
import {roomPath} from './rooms';

export interface ScoreReview {
  task: string;
  model: string;
  receivedAt: number;
  state: 'sending' | 'unavailable' | 'review' | 'scored';
  basis?: string;
}
export interface ScoreItem {
  uid: string;
  receivedAt: number;
  input: ScoreInput;
  estimate: {answer: number; total: number};
  uncertain: boolean;
  priorTask?: string;
}
export interface ScorePlan {
  target: ScoreTarget;
  entries: ScoreItem[];
  versions: Record<string,number>;
  graded: number;
  review: number;
}
export const reviewPath = (room: string, round: string) => roomPath(room) + '/aiReviews/' + round;
const stale = '題目或收題狀態已改變，請重新確認。';

export async function planScoring(db: Database, target: ScoreTarget): Promise<ScorePlan> {
  const {room, round, question, closedAt} = target;
  const path = roomPath(room);
  const [publication, draft, submissions, recorded, reviews] = await Promise.all([
    get(ref(db, path + '/published/' + round)), get(ref(db, path + '/drafts/' + question + '/question')),
    get(ref(db, path + '/replies/' + round)), get(ref(db, gradePath(room, round) + '/' + question)),
    get(ref(db, reviewPath(room, round) + '/' + question)), checkAvailable(db)
  ]);
  const activity: PublishedActivity = publication.val();
  const original: Question = draft.val();
  const live = activity && activityQuestions(activity, round).find(q => q.id === question);
  if (!closedAt || activity?.closedAt !== closedAt || !original?.ai?.directScore || !live) throw new Error(stale);
  const source = questionWithLiveOptions(original, live.question);
  const entries: ScoreItem[] = [];
  let graded = 0, review = 0;
  const replies = repliesToQuestion(submissions.val() ?? {}, question, source);
  for (const [uid, reply] of Object.entries(replies)) {
    const previous: TeacherGrade | null = recorded.child(uid).val();
    if (previous?.receivedAt === reply.receivedAt) { graded++; continue; }
    const prior: ScoreReview | null = reviews.child(uid).val();
    const matching = prior?.receivedAt === reply.receivedAt;
    const input = scoreInput(source, reply);
    if (!input || (matching && prior.state === 'review')) { review++; continue; }
    entries.push({uid, input, receivedAt: reply.receivedAt, estimate: scoreEstimate(input),
      uncertain: matching && prior.state === 'sending', priorTask: matching ? prior.task : undefined});
  }
  return {target, entries, graded, review, versions:responseVersions(replies)};
}

export interface ScoreCounts {graded: number; review: number; done: number; total: number}
interface Runner {
  model: string;
  current(): boolean;
  cancelled(): boolean;
  media(input: ScoreInput): Promise<ScoreImage[]>;
  score(input: ScoreInput, images: ScoreImage[]): Promise<ScoreResult>;
  progress(value: ScoreCounts, taskId: string): void;
  parallel: boolean;
  retryUnknown: boolean;
}

export async function runScoring(db: Database, plan: ScorePlan, runner: Runner) {
  const {room, round, question} = plan.target;
  const pending = plan.entries.filter(e => !e.uncertain || runner.retryUnknown);
  let graded = 0, review = 0, done = 0;
  const counts = () => ({graded, review, done, total:pending.length});
  async function process(entry: ScoreItem, {id, live, ready}: Dispatch) {
    const {input, uid, receivedAt} = entry;
    const grade = gradePath(room, round) + '/' + question + '/' + uid;
    const log = reviewPath(room, round) + '/' + question + '/' + uid;
    const recorded = async () => (await get(ref(db, grade))).child('receivedAt').val() === receivedAt;
    if (await recorded()) return true;
    // A second confirmation dialog may predate a completed or interrupted job in another tab.
    const prior: ScoreReview | null = (await get(ref(db, log))).val();
    if (prior?.receivedAt === receivedAt && prior.task !== entry.priorTask) {
      throw new Error('這份回答已有新的評分紀錄，請重新開啟評分確認狀態。');
    }
    const images = await runner.media(input);
    if (!await ready()) return false;
    const stamp = {task:id, model:runner.model, receivedAt};
    try {
      await set(ref(db, log), {...stamp, state:'sending'});
      live();
      if (runner.cancelled()) return false;
      let result: ScoreResult;
      try {
        result = await runner.score(input, images);
      } catch (reason) {
        if (!(reason instanceof InvalidScore)) throw reason;
        result = {score:null, needsReview:true, basis:reason.message};
      }
      live();
      const valid = !result.needsReview && validScore(result.score, input.maximum, input.scoreStep);
      await update(ref(db), {
        [log]: {...stamp, state:valid ? 'scored' : 'review', basis:result.basis},
        ...(valid ? {[grade]: {score:result.score, receivedAt, aiTask:id}} : {})
      });
      if (valid) {
        graded++;
        await refreshPublishedScores(db,room,round,question,plan.target.closedAt,plan.versions);
      } else review++;
    } catch (reason) {
      // A teacher may have entered a grade while the model was working.
      if (!isPermissionDenied(reason) || !(await recorded())) throw reason;
    }
    return true;
  }
  await runQueue(db, plan.target, 'score', pending, {
    ...runner, progress(n, _total, taskId) { done = n; runner.progress(counts(), taskId); }
  }, process);
  return counts();
}
