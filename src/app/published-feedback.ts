import {Component, computed, effect, input, signal} from '@angular/core';
import {onValue,ref,type Database} from 'firebase/database';
import {feedbackPath, watchFeedbackProgress, type FeedbackProgress} from './feedback-progress';
import type {ScoreTarget} from './ai-queue';
import {gradeLabel, replyDetails, resultLeadersPath, type ActivityResult, type PublishedActivity, type QuestionReply, type Replay, type TeacherGrade} from './activity-session';
import {optionLabel, ratingUnit, type PublicQuestion} from './activity-content';
import {answerText, decodeFields, grade, isMultiChoice} from './question-formats';
import {quizCredit, speedQuizPoints} from './speed-quiz';
import {displayOptionsFor, type DisplayOptions} from './result-display';
import {DrawingPreview} from './drawing-preview';
import {FormatResponse} from './format-response';
import {ActivityResultsComponent} from './activity-results';
import {DrivePicture} from './drive-picture';

// Published results and replays share a single presentation and the same access boundaries.
@Component({
  selector:'ooo-published-feedback',
  imports:[DrawingPreview, FormatResponse, ActivityResultsComponent, DrivePicture],
  templateUrl:'./published-feedback.html',
  styles:`
    :host {display:block;min-width:0}
    .notice {margin-block:10px}
    .class-feedback, .personal {border-inline-start:4px solid var(--accent); line-height:1.55}
    .notice strong, .replay-answer > strong {color:var(--accent-dark)}
    .heading {display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:2px 10px}
    p,pre {white-space:pre-wrap;overflow-wrap:anywhere;margin:4px 0 0}
    .feedback-text {line-height:1.5}
    .class-results + .replay-answer {border-top:1px solid var(--line);padding-top:12px}
    summary {cursor:pointer;font-weight:650;color:var(--accent);padding:10px 0}
    .answer-score {font-size:1.03rem}
  `
})
export class PublishedFeedback {
  readonly database = input.required<Database>();
  readonly target = input.required<ScoreTarget>();
  readonly question = input.required<PublicQuestion>();
  readonly activity = input.required<PublishedActivity>();
  readonly result = input.required<ActivityResult>();
  readonly active = input.required<boolean>();
  readonly projection = input.required<boolean>();
  readonly review = input<Replay>();
  readonly uid = input<string>();
  readonly saved = input<QuestionReply | null>();
  readonly mark = input<TeacherGrade | null>();
  readonly first = input(true);
  readonly display = input.required<DisplayOptions>();
  readonly options = computed(() => displayOptionsFor(this.display(),this.review()));
  readonly stats = computed(() => this.projection() ? this.options().screenStats : this.options().phoneStats);
  readonly leaders = signal<Array<{rank: number; label: string; score: number}>>([]);
  readonly personal = signal('');
  readonly whole = signal('');
  readonly progress = signal<FeedbackProgress | null>(null);
  readonly feedbackError = signal(false);
  readonly personalError = signal(false);
  readonly paragraphs = computed(() => this.whole().split(/\n\s*\n/));
  readonly replyDetails = replyDetails;
  readonly decode = decodeFields;
  readonly answer = computed(() => {
    const q = this.question(), reply = this.saved();
    if (!reply) return '';
    if (q.kind === 'poll' || q.kind === 'quiz') return optionLabel(q,reply.value);
    const text = answerText(q,reply.value);
    return q.kind === 'rating' ? text + ' ' + ratingUnit(q) : text;
  });
  readonly quizDetails = computed(() => {
    const round = this.activity(), reply = this.saved(), result = this.result();
    if (!round.speedScoring || !reply) return '';
    const seconds = (reply.receivedAt - round.openedAt) / 1000;
    const timing = '用時 ' + seconds.toFixed(2) + ' 秒';
    if (!isMultiChoice(round.question) || !result.correct || !result.points) return timing;
    const percent = Math.round(quizCredit(round.question,reply.value,result.correct) * 1000) / 10;
    return '答題得分率 ' + percent + '% · ' + timing;
  });
  readonly score = computed(() => {
    const reply = this.saved(), mark = this.mark(), result = this.result(), activity = this.activity();
    if (!reply) return null;
    if (mark && mark.receivedAt === reply.receivedAt) return {label:gradeLabel(mark),value:mark.score};
    if (!result.correct || !result.points) return null;
    const value = activity.speedScoring
      ? speedQuizPoints(result.correct,reply,activity.openedAt,activity.question,activity.closedAt,activity.quizSettings)
      : grade(this.question(),reply.value,result.correct,result.points);
    return value === null ? null : {label:'本題得分',value:value + ' / ' + result.points};
  });

  constructor() {
    const rankingPath = computed(() => {
      if (!this.projection() || !this.stats() || !this.activity().speedScoring || !this.result().correct) return null;
      const {room,round} = this.target();
      return resultLeadersPath(room,round);
    });
    effect(cleanup => {
      const path = rankingPath();
      this.leaders.set([]);
      if (path) cleanup(onValue(ref(this.database(), path), snap => this.leaders.set(snap.val() ?? []), () => this.leaders.set([])));
    });
    const base = computed(() => feedbackPath(this.target(),true));
    const showClass = computed(() => this.projection() ? this.options().screenClass : this.options().phoneClass);
    const showPersonal = computed(() => !this.projection() && this.options().personal);
    const stamp = computed(() => this.saved()?.receivedAt);
    effect(cleanup => {
      this.whole.set('');
      this.feedbackError.set(false);
      if (!this.active() || !showClass()) return;
      cleanup(onValue(ref(this.database(),base()+'/class/all'), snap => this.whole.set(snap.child('text').val() ?? ''),
        () => { this.whole.set(''); this.feedbackError.set(true); }));
    });
    effect(cleanup => {
      this.personal.set('');
      this.personalError.set(false);
      const uid = this.uid(), expected = stamp();
      if (!this.active() || !showPersonal() || !uid || !expected) return;
      cleanup(onValue(ref(this.database(),base()+'/individual/'+uid), snap => {
        this.personal.set(snap.child('receivedAt').val() === expected ? snap.child('text').val() ?? '' : '');
      }, () => { this.personal.set(''); this.personalError.set(true); }));
    });
    effect(cleanup => {
      this.progress.set(null);
      if (!this.active() || !this.stats()) return;
      const {room,round,closedAt,question} = this.target();
      const first = this.first();
      cleanup(watchFeedbackProgress(this.database(),room,round,closedAt,task => {
        this.progress.set(task && task.state!=='completed' && task.done<task.total &&
          (task.questionId ? task.questionId===question : first) ? task : null);
      }));
    });
  }
}
