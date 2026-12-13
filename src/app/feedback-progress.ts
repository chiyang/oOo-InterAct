import type {ScoreTarget} from './ai-queue';
import {onValue, ref, set, type Database} from 'firebase/database';
import {roomPath} from './rooms';

// Queue boundary: never copy a job, reply or recipient identifier into the audience feed.
export interface FeedbackProgress {
  taskId: string;
  activityId: string;
  questionId?: string;
  closedAt: number;
  mode: 'class' | 'individual' | 'score' | 'assessment';
  done: number;
  total: number;
  state: 'working' | 'paused' | 'completed';
}

// Use the same round and close version as the released result. This lets clients
// subscribe before generation starts without a second switch for visibility.
export function progressPath(room: string, activityId: string, closedAt: number) {
  return roomPath(room) + '/feedbackProgress/' + activityId + '/v' + closedAt;
}

export function saveFeedbackProgress(db: Database, room: string, task: FeedbackProgress) {
  const {taskId, activityId, questionId, closedAt, mode, done, total, state} = task;
  return set(ref(db, progressPath(room, activityId, closedAt)), {
    taskId, activityId, closedAt, ...(questionId ? {questionId} : {}), mode, done, total, state
  });
}

export function watchFeedbackProgress(db: Database, room: string, activityId: string, closedAt: number,
  receive: (value: FeedbackProgress | null) => void) {
  return onValue(ref(db, progressPath(room, activityId, closedAt)), snap => receive(snap.val()), () => receive(null));
}

export function feedbackPath(target:ScoreTarget, published:boolean) {
  return roomPath(target.room) + (published ? '/publishedFeedback/' : '/feedbackDrafts/') +
    target.round + '/v' + target.closedAt + '/' + target.question;
}
