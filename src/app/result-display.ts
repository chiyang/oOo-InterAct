import type {AssessmentOptions} from './ai-assessment';
import type {Replay} from './activity-session';
import type {ScoreTarget} from './ai-queue';

export const defaultDisplay = {
  screenStats:true, phoneStats:true, screenClass:true, phoneClass:true, personal:true
};
export type DisplayOptions = typeof defaultDisplay;

export function displayOptionsFor(room: DisplayOptions = defaultDisplay, review?: Replay): DisplayOptions {
  return {
    ...room,
    screenClass: room.screenClass && review?.whole !== false,
    phoneClass: room.phoneClass && review?.whole !== false,
    personal: room.personal && review?.personal !== false
  };
}

// Which tasks the question supports is independent of completion and room display preferences.
export function replaySelection(target: ScoreTarget, ai?: AssessmentOptions): Replay {
  const {round, question, closedAt} = target;
  return {round, question, closedAt, whole:!!ai?.classFeedback, personal:!!ai?.individualFeedback};
}
