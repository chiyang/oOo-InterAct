import {watchAnswer, type SharedAnswer} from './ai-answer';
import {AskQuestion} from './ask-question';
import {watchFloor,type QuestionFloor} from './question-floor';
import {DrivePicture} from './drive-picture';
import {roomPath} from './rooms';
import {PublishedFeedback} from './published-feedback';
import {AnswerGallery} from './answer-gallery';
import {canShowcase, watchShowcase, type AnswerShowcase} from './answer-showcase';
import {onValue, ref, type Database} from 'firebase/database';
import {FormatResponse, shuffled} from './format-response';
import {answerProblem, answerText, choiceFormats, decodeFields, splitSelection, isMultiChoice, multiScoringLabels, multiScoringMode} from './question-formats';
import type {DisplayOptions} from './result-display';
import {contrastingInk, optionColor} from './option-colors';
import {NgTemplateOutlet} from '@angular/common';
import {DrawingPreview} from './drawing-preview';
import {Component, computed, effect, HostListener, input, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {activityLabels, displayOptions, ratingMaximum, ratingUnit, type ActivityKind} from './activity-content';
import {
  addSharedOption, hasOptionSpace, activityClock, activityQuestions, activityStartedAt, questionResponse, replyDenialMessage, resultDisplayEnded, reviseActivityForm, secondsRemaining, submitActivityResponse, watchCurrentActivityId, watchOwnReply,
  publishedInOrder, watchOptionCounts, watchOptionVisibility, watchResultVisibility, watchProgressBaseline, watchProgressMemberCount, watchPublishedActivities, watchPublishedActivity, watchResponseCount, watchServerOffset,
  gradeLabel, gradePath, needsOtherText, replyDetails, resolveReplay, type QuestionReply, type ResponseExtras, type TeacherGrade,
  type ActivityOptionCounts, type ActivityResponse, type ActivityResult, type PublishedActivity, type Replay
} from './activity-session';
import {errorText, isPermissionDenied} from './firebase';
import {leaderboardIsCurrent, projectedRanking, watchSpeedLeaderboard, type SpeedLeaderboard} from './speed-leaderboard';
import {defaultQuizSettings, quizModes} from './speed-quiz';

function percentage(count: number, total: number): number {
  return total ? Math.round(count * 1000 / total) / 10 : 0;
}

@Component({
  selector: 'class-pulse-audience-activity',
  host: {'[attr.data-view]':'projection() ? projectionKey() : null'},
  imports: [AskQuestion, PublishedFeedback, DrawingPreview, DrivePicture, AnswerGallery, FormatResponse, FormsModule, NgTemplateOutlet],
  templateUrl: './audience-activity.html'
})
export class AudienceActivityComponent {
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly participantId = input<string>();
  readonly active = input.required<boolean>();
  readonly endedAt = input<number>();
  readonly connected = input(true);
  readonly projection = input(false);
  readonly id = signal<string | null | undefined>(undefined);
  readonly activity = signal<PublishedActivity | null>(null);
  private readonly leaderboard = signal<SpeedLeaderboard | null>(null);
  readonly visibleLeaderboard = computed(() => {
    if (!this.projection()) return null;
    const board = this.leaderboard();
    const endedAt = this.endedAt();
    return board && (this.active() || endedAt !== undefined) && leaderboardIsCurrent(board, this.id(), this.activity(), endedAt) ? board : null;
  });
  readonly ranking = computed(() => {
    const board = this.visibleLeaderboard();
    return projectedRanking(Object.values(board?.entries ?? {}), board?.ceremony);
  });
  readonly quizModes = quizModes;
  readonly multiQuiz = computed(() => {
    const round = this.activity();
    if (!round?.speedScoring || !isMultiChoice(round.question)) return null;
    const q = round.question;
    const type = q.kind === 'picture' ? '圖片多選競答' : '多選競答';
    const settings = round.quizSettings ?? defaultQuizSettings;
    if (settings.mode === 'none') return {label:type, timing:'不計分'};
    const timing = settings.weight ? '速度權重 ' + Math.round(settings.weight * 100) + '%' : '不計速度';
    return {label:type + ' · ' + multiScoringLabels[multiScoringMode(q.spec!)], timing};
  });
  readonly canSendMulti = computed(() => {
    const round = this.activity();
    if (!round?.speedScoring || !this.multiQuiz()) return false;
    const raw = this.answers()[this.id() ?? ''];
    return !!raw && !answerProblem(round.question,decodeFields(raw));
  });
  readonly displayEnded = computed(() => {
    const round = this.activity();
    return !!round && resultDisplayEnded(round);
  });
  readonly reply = signal<ActivityResponse | null>(null);
  readonly editing = signal(false);
  readonly saving = signal<string | null>(null);
  readonly error = signal('');
  readonly offset = signal(0);
  readonly now = signal(Date.now());
  readonly progressBaseline = signal<number | null>(null);
  readonly optionCountsVisible = signal(false);
  readonly progressMembers = signal<number | null>(null);
  readonly responseCount = signal<number | null>(null);
  readonly optionCounts = signal<ActivityOptionCounts | null>(null);
  readonly progress = computed(() => {
    const baseline = this.progressBaseline();
    const members = this.progressMembers();
    const count = this.responseCount();
    if (!this.acceptsReply() || !this.activity()?.trackResponses || baseline === null || members === null || count === null) return null;
    const total = baseline + members;
    if (!total) return null;
    return {count, total, percent: percentage(count, total)};
  });
  readonly labels = activityLabels;
  readonly optionColor = optionColor;
  readonly contrastingInk = contrastingInk;
  readonly ratingMaximum = ratingMaximum;
  readonly ratingUnit = ratingUnit;
  readonly decodeFields = decodeFields;
  readonly replyDetails = replyDetails;
  readonly gradeLabel = gradeLabel;
  readonly answerText = answerText;
  readonly needsOtherText = needsOtherText;
  readonly extras = signal<Record<string, ResponseExtras>>({});
  extra(id: string, field: keyof ResponseExtras, value: string | number | undefined) {
    this.extras.update(data => ({...data, [id]: {...data[id], [field]: value}}));
  }
  readonly answers = signal<Record<string, string>>({});
  readonly startedAt = computed(() => {
    const activity = this.activity();
    return activity ? activityStartedAt(activity) : 0;
  });
  readonly draftAnswers = computed(() => Object.fromEntries(this.questions().flatMap(item => {
    const value = this.answers()[item.id]?.trim();
    return value && this.canChange(item.id, item.question.kind) && (this.savedAnswer(item.id)?.value !== value ||
      this.savedAnswer(item.id)?.other !== this.extras()[item.id]?.other ||
      this.savedAnswer(item.id)?.reason !== this.extras()[item.id]?.reason || this.savedAnswer(item.id)?.confidence !== this.extras()[item.id]?.confidence) ? [[item.id, value]] : [];
  })));
  readonly filled = computed(() => Object.keys(this.draftAnswers()).length);
  readonly hasOptionSpace = hasOptionSpace;
  private readonly adding = signal(false);
  private readonly optionOrder = computed(() => {
    this.id();
    return new Map<string, string[]>();
  });
  readonly questions = computed(() => {
    const activity = this.activity();
    return activity ? activityQuestions(activity, this.id() ?? '').map(item => {
      const options = displayOptions(item.question);
      if (item.question.shuffle && !this.projection()) {
        const previous = this.optionOrder().get(item.id);
        if (!previous) shuffled(options, true);
        else {
          const keys = [...new Set([...previous, ...options.map(([key]) => key)])];
          options.sort(([a], [b]) => keys.indexOf(a) - keys.indexOf(b));
        }
        this.optionOrder().set(item.id, options.map(([key]) => key));
      }
      return {...item, options};
    }) : [];
  });
  readonly optionRatios = computed<Partial<Record<string, Record<string, {count: number; percent: number}>>>>(() => {
    const counts = this.optionCounts();
    if (!counts || !this.optionCountsVisible() || !this.activity()?.trackOptions || !this.acceptsReply()) return {};
    return Object.fromEntries(this.questions().filter(item => item.options.length).map(item => {
      const votes = counts[item.id] ?? {};
      const total = item.options.reduce((sum, [id]) => sum + (votes[id] ?? 0), 0);
      return [item.id, Object.fromEntries(item.options.map(([id]) => {
        const count = votes[id] ?? 0;
        return [id, {count, percent: percentage(count, total)}];
      }))];
    }));
  });
  readonly remaining = computed(() => {
    const activity = this.activity();
    return activity ? secondsRemaining(activity, this.now() + this.offset()) : null;
  });
  readonly clock = computed(() => {
    const round = this.activity();
    return this.active() && round ? activityClock(round, this.now() + this.offset()) : null;
  });
  readonly acceptsReply = computed(() => this.active() && !!this.activity() && !this.activity()?.closedAt && this.remaining() !== 0);
  readonly canSupplement = computed(() => {
    const activity = this.activity();
    const reply = this.reply();
    return !!(activity?.form && activity.resumedAt && reply && reply.receivedAt < activity.resumedAt);
  });
  readonly canEdit = computed(() => !!this.reply() && !!this.participantId() && this.acceptsReply() &&
    this.questions().some(item => this.canChange(item.id, item.question.kind)));
  readonly canAnswer = computed(() => !!this.participantId() && this.acceptsReply() && (!this.reply() || (this.editing() && this.canEdit())));
  readonly readOnly = computed(() => !this.connected() || this.adding() || this.saving() === this.id());

  readonly live = signal<Partial<Record<string,{counts:number[];total:number}>>>({});
  private readonly showcase = signal<AnswerShowcase | null>(null);
  private readonly showcaseRound = signal<{id:string;round:PublishedActivity} | null>(null);
  readonly gallery = computed(() => {
    const display = this.showcase();
    if (!display || !this.active()) return null;
    if (!this.projection() && display.phoneKey !== display.id) return null;
    if (display.during) {
      const source = this.showcaseRound();
      if (this.id()!==display.during || source?.id!==display.activityId || source.round.closedAt!==display.closedAt) return null;
      const item = activityQuestions(source.round,source.id).find(q=>q.id===display.questionId);
      return item && canShowcase(item.question.kind) ? {...display,question:item.question} : null;
    }
    const review = this.replay();
    if (display.replay) {
      if (!review) return null;
      return display.activityId === review.info.round && display.questionId === review.info.question &&
        display.closedAt === review.info.closedAt ? {...display, question:review.item.question} : null;
    }
    if (display.activityId !== this.id() || display.closedAt !== this.activity()?.closedAt) return null;
    const item = this.questions().find(q => q.id === display.questionId);
    return item && canShowcase(item.question.kind) ? {...display, question:item.question} : null;
  });
  readonly grades = signal<Record<string, TeacherGrade>>({});
  readonly reviewChoices = displayOptions;
  readonly aiAnswer=signal<SharedAnswer|null>(null);
  private dismissedAnswer?:string;
  returnToQuestion() {
    this.dismissedAnswer=this.aiAnswer()?.id;
    this.replayInfo.set(null);
    this.showcase.set(null);
    this.aiAnswer.set(null);
  }
  private readonly replayInfo = signal<Replay|null>(null);
  private readonly replayRound = signal<PublishedActivity|null>(null);
  readonly replay = computed(() => resolveReplay(this.replayInfo(),this.replayRound()));
  private readonly projectedRoundIds = signal<string[]>([]);
  readonly projectionNumber = computed(() => {
    if (!this.projection()) return null;
    const review = this.replay(), gallery = this.gallery();
    const round = gallery?.activityId ?? review?.info.round ?? this.id();
    if (!round || (!gallery && !review && this.visibleLeaderboard())) return null;
    const number = this.projectedRoundIds().indexOf(round) + 1;
    if (!number) return null;
    const source = gallery?.during ? this.showcaseRound()?.round : gallery?.replay ? review?.round : this.activity();
    const sub = gallery ? (source?.form ? activityQuestions(source,round).findIndex(q=>q.id===gallery.questionId)+1 : null) : review?.number;
    return sub ? number + '-' + sub : String(number);
  });
  private readonly loadingDisplay = {screenStats:false,phoneStats:false,screenClass:false,phoneClass:false,personal:false};
  readonly display = signal<DisplayOptions>(this.loadingDisplay);
  readonly projectionKey = computed(() => {
    const answer=this.aiAnswer();
    if (answer) return 'answer/'+answer.id;
    const review = this.replay()?.info;
    const board = this.visibleLeaderboard();
    if (board && !review && !this.gallery()) return ['ranking', board.groupId, board.cutoff].join('/');
    return [review?.round ?? this.id(),review?.question,review?.closedAt ?? this.activity()?.closedAt,
      !!(this.activity()?.result || this.activity()?.formResult),this.gallery()?.id].join('/');
  });
  private readonly floor = signal<QuestionFloor|null>(null);
  readonly asking = computed(()=>{
    const target=this.floor(), review=this.replay(), activity=review?.round ?? this.activity();
    if (!target || !this.active() || target.closedAt!==activity?.closedAt) return null;
    if (review) {
      if (!review.result || target.round!==review.info.round || target.question!==review.info.question) return null;
    } else if (this.id()!==target.round || this.displayEnded() || this.visibleLeaderboard() || !this.resultFor(target.question)) return null;
    const prompt=activity.form?.questions[target.question]?.question.prompt;
    return {target,prompt};
  });
  readonly replayAnswer = signal<QuestionReply | null | undefined>(undefined);
  readonly replayGrade = signal<TeacherGrade | null>(null);

  constructor() {
    effect(cleanup=>{
      this.floor.set(null);
      if (!this.projection() && this.active() && this.participantId()) {
        cleanup(watchFloor(this.database(),this.roomId(),value=>this.floor.set(value)));
      }
    });
    // Only the teacher's projector needs the room-wide order. Keep student reads scoped to their question.
    effect(cleanup => {
      this.projectedRoundIds.set([]);
      if (!this.projection()) return;
      cleanup(watchPublishedActivities(this.database(), this.roomId(), rounds => {
        this.projectedRoundIds.set(publishedInOrder(rounds).map(([id]) => id));
      }, this.report));
    });
    effect(cleanup=>{
      this.replayInfo.set(null);
      if (!this.active() || (!this.projection() && !this.participantId())) return;
      cleanup(onValue(ref(this.database(),roomPath(this.roomId())+'/feedbackReplay'),
        snap=>this.replayInfo.set(snap.val()),()=>this.replayInfo.set(null)));
    });
    effect(cleanup=>{
      this.replayRound.set(null);
      const info=this.replayInfo();
      if (info) cleanup(watchPublishedActivity(this.database(),this.roomId(),info.round,
        value=>this.replayRound.set(value),()=>this.replayRound.set(null)));
    });
    effect(cleanup => {
      this.replayAnswer.set(undefined);
      this.replayGrade.set(null);
      const info = this.replayInfo();
      const uid = this.participantId();
      if (this.projection() || !this.active() || !info || !uid) return;
      // The open question may already be a different round. Read only this participant's original work.
      const db = this.database(), room = this.roomId();
      cleanup(watchOwnReply(db, room, info.round, uid, reply => {
        this.replayAnswer.set(reply ? questionResponse(reply, info.question) ?? null : null);
      }, () => this.replayAnswer.set(undefined)));
      cleanup(onValue(ref(db, gradePath(room, info.round) + '/' + info.question + '/' + uid),
        snap => this.replayGrade.set(snap.val()), () => this.replayGrade.set(null)));
    });
    effect(onCleanup => {
      this.aiAnswer.set(null);
      this.dismissedAnswer=undefined;
      if (this.active() && (this.projection() || this.participantId())) {
        onCleanup(watchAnswer(this.database(),this.roomId(),value=>{
          if (value && this.dismissedAnswer===value.id) return;
          this.dismissedAnswer=undefined;
          this.aiAnswer.set(value);
        }));
      }
    });
    effect(onCleanup => {
      this.showcase.set(null);
      if (!this.active() || (!this.projection() && !this.participantId())) return;
      onCleanup(watchShowcase(this.database(), this.roomId(), this.projection(), display => this.showcase.set(display)));
    });
    effect(onCleanup => {
      this.showcaseRound.set(null);
      const display = this.showcase();
      if (!display?.during) return;
      const id = display.activityId;
      onCleanup(watchPublishedActivity(this.database(),this.roomId(),id,
        round=>this.showcaseRound.set(round ? {id,round} : null),()=>this.showcaseRound.set(null)));
    });
    effect(onCleanup => {
      this.live.set({});
      const id = this.id();
      if (!id || !this.acceptsReply() || !this.optionCountsVisible() || this.activity()?.speedScoring ||
          !this.questions().some(item => choiceFormats.includes(item.question.kind))) return;
      onCleanup(onValue(ref(this.database(),roomPath(this.roomId())+'/formatCounts/'+id),
        snap => this.live.set(snap.val() ?? {}), () => this.live.set({})));
    });
    effect(onCleanup => {
      this.grades.set({});
      const round = this.id();
      const uid = this.participantId();
      if (!round || !uid || !this.activity()?.closedAt) return;
      for (const item of this.questions()) {
        if (!item.question.spec && item.question.kind !== 'qa') continue;
        onCleanup(onValue(ref(this.database(),gradePath(this.roomId(),round)+'/'+item.id+'/'+uid),
          snapshot => this.grades.update(old => ({...old,[item.id]:snapshot.val()})), () => this.grades.set({})));
      }
    });
    effect(onCleanup => {
      const db = this.database();
      const roomId = this.roomId();
      this.id.set(undefined);
      this.leaderboard.set(null);
      const stopId = watchCurrentActivityId(db, roomId, id => {
        if (this.id() === id) return;
        this.activity.set(null);
        this.reply.set(null);
        this.id.set(id);
      }, this.report);
      const stopOffset = watchServerOffset(db, offset => this.offset.set(offset));
      if (this.projection()) {
        onCleanup(watchSpeedLeaderboard(db, roomId, board => this.leaderboard.set(board), () => this.leaderboard.set(null)));
      }
      onCleanup(() => { stopId(); stopOffset(); });
    });
    effect(onCleanup => {
      this.activity.set(null);
      this.reply.set(null);
      this.editing.set(false);
      this.error.set('');
      this.answers.set({});
      this.extras.set({});
      const id = this.id();
      if (!id) return;
      const db = this.database();
      const roomId = this.roomId();
      const uid = this.participantId();
      const stopActivity = watchPublishedActivity(db, roomId, id, value => this.activity.set(value), this.report);
      const stopReply = uid ? watchOwnReply(db, roomId, id, uid, value => this.reply.set(value), this.report) : undefined;
      onCleanup(() => { stopActivity(); stopReply?.(); });
    });
    effect(onCleanup => {
      const activity = this.activity();
      if (!activity || !this.active() || (!activity.result?.advanceStartedAt && (activity.closedAt || !(activity.form?.seconds ?? activity.question?.seconds)))) return;
      this.now.set(Date.now());
      const timer = setInterval(() => this.now.set(Date.now()), 250);
      onCleanup(() => clearInterval(timer));
    });
    effect(() => {
      this.startedAt();
      this.stopTiming();
      this.focusTimes.clear();
      this.editing.set(false);
      this.answers.set({});
      this.extras.set({});
    });
    effect(() => {
      if (!this.canAnswer() || !this.connected()) this.stopTiming();
    });
    effect(onCleanup => {
      this.progressBaseline.set(null);
      this.optionCountsVisible.set(false);
      this.display.set(this.loadingDisplay);
      if (!this.participantId() && !this.projection()) return;
      const db = this.database(), roomId = this.roomId();
      const stopProgress = watchProgressBaseline(db, roomId, baseline => this.progressBaseline.set(baseline), () => this.progressBaseline.set(null));
      const stopOptions = watchOptionVisibility(db, roomId, visible => this.optionCountsVisible.set(visible), () => this.optionCountsVisible.set(false));
      const stopResults = watchResultVisibility(db, roomId, display => this.display.set(display));
      onCleanup(() => { stopProgress(); stopOptions(); stopResults(); });
    });
    effect(onCleanup => {
      this.responseCount.set(null);
      this.progressMembers.set(null);
      const id = this.id();
      if (!id || !this.activity()?.trackResponses || this.progressBaseline() === null || !this.acceptsReply()) return;
      const db = this.database(), roomId = this.roomId();
      const stopResponses = watchResponseCount(db, roomId, id, count => this.responseCount.set(count));
      const stopMembers = watchProgressMemberCount(db, roomId, count => this.progressMembers.set(count));
      onCleanup(() => { stopResponses(); stopMembers(); });
    });
    effect(onCleanup => {
      this.optionCounts.set(null);
      const id = this.id();
      if (!id || !this.activity()?.trackOptions || !this.optionCountsVisible() || !this.acceptsReply() || !this.questions().some(item => item.options.length)) return;
      onCleanup(watchOptionCounts(this.database(), this.roomId(), id, counts => this.optionCounts.set(counts)));
    });
  }

  private focusTimes = new Map<string, number>();
  private focusId = '';
  private focusSince = 0;

  focusQuestion(id: string): void {
    this.stopTiming();
    if (this.activity()?.form && this.canAnswer() && !document.hidden && document.hasFocus()) {
      this.focusId = id;
      this.focusSince = performance.now();
    }
  }

  @HostListener('window:blur')
  stopTiming(): void {
    if (this.focusId) this.focusTimes.set(this.focusId, (this.focusTimes.get(this.focusId) ?? 0) + performance.now() - this.focusSince);
    this.focusId = '';
  }

  @HostListener('document:visibilitychange')
  @HostListener('window:focus')
  syncTiming(): void {
    const id = document.activeElement?.closest<HTMLElement>('[data-form-question]')?.dataset['formQuestion'];
    if (id && !document.hidden) this.focusQuestion(id);
    else this.stopTiming();
  }

  savedAnswer(id: string) {
    const reply = this.reply();
    return reply ? questionResponse(reply, id) : undefined;
  }

  canChange(id: string, kind: ActivityKind): boolean {
    const saved = this.savedAnswer(id);
    return !saved || (!this.activity()?.speedScoring && kind !== 'checkin' && saved.receivedAt >= this.startedAt());
  }

  beginEdit(): void {
    if (!this.canEdit()) return;
    this.extras.set(Object.fromEntries(this.questions().map(item => {
      const saved = this.savedAnswer(item.id);
      return [item.id, {reason: saved?.reason, confidence: saved?.confidence, other: saved?.other}];
    })));
    this.answers.set(Object.fromEntries(this.questions().flatMap(item => {
      const saved = this.savedAnswer(item.id);
      return saved && this.canChange(item.id, item.question.kind) ? [[item.id, saved.value]] : [];
    })));
    this.error.set('');
    this.editing.set(true);
  }

  async addOption(item: string, input: HTMLInputElement) {
    const id = this.id();
    if (!id || !this.canAnswer() || this.readOnly() || !input.value.trim()) return;
    this.adding.set(true);
    this.error.set('');
    try {
      const key = await addSharedOption(this.database(), this.roomId(), id, item, input.value);
      if (id !== this.id() || !this.canAnswer()) return;
      const question = this.questions().find(row => row.id === item)?.question;
      input.value = '';
      if (question?.kind === 'multi') {
        const selected = splitSelection(decodeFields(this.answers()[item] ?? '')[0]);
        if (selected.includes(key)) return;
        if (selected.length >= (question.spec?.max ?? 20)) {
          this.error.set('已達可選上限，請先取消一個選項。');
          return;
        }
        this.chooseAnswer(item, JSON.stringify([[...selected, key].sort((a,b) => Number(a) - Number(b)).join(',')]));
      } else if (question) this.chooseAnswer(item, key);
    } catch (reason) {
      if (id === this.id()) this.error.set(isPermissionDenied(reason) ? '無法新增選項，請確認題目仍開放。' : errorText(reason));
    } finally {
      this.adding.set(false);
    }
  }

  chooseAnswer(id: string, answer: string): void {
    this.answers.update(answers => ({...answers, [id]: answer}));
    if (this.extras()[id]?.other && !needsOtherText(this.questions().find(item => item.id === id)!.question, answer)) {
      this.extra(id, 'other', undefined);
    }
  }

  resultFor(id: string): ActivityResult | undefined {
    const activity = this.activity();
    return activity?.form ? activity.formResult?.questions[id] : activity?.result;
  }

  async submit(speedChoice?: string): Promise<void> {
    const id = this.id();
    const uid = this.participantId();
    const room = this.roomId();
    const activity = this.activity();
    if (!id || !uid || !activity || !this.canAnswer() || this.readOnly()) return;
    const answers = this.draftAnswers();
    const value = activity.form ? answers : activity.speedScoring && !this.multiQuiz() ? speedChoice
      : activity.question.kind === 'checkin' ? 'present' : answers[id];
    if (!value || (typeof value === 'object' && !Object.keys(value).length)) {
      this.error.set('請至少填寫一題再送出。');
      return;
    }
    for (const [index,item] of this.questions().entries()) {
      const raw = typeof value === 'string' ? value : value[item.id];
      const extra = this.extras()[item.id];
      if (!raw && !extra?.reason && extra?.confidence === undefined) continue;
      if (!raw && this.savedAnswer(item.id)) continue;
      const problem = !raw ? '請先填寫答案。' : item.question.spec ? answerProblem(item.question,decodeFields(raw)) : '';
      const other = !activity.speedScoring && needsOtherText(item.question, raw) && !extra?.other?.trim();
      const required = !activity.speedScoring && item.question.reason === 'required' && !extra?.reason?.trim();
      const confidence = !activity.speedScoring && item.question.confidence && extra?.confidence === undefined;
      if (problem || other || required || confidence) {
        const message = other ? '請填寫其他選項的內容。' : required ? '請填寫回答理由。' : '請選擇信心程度。';
        this.error.set((activity.form ? '第 ' + (index+1) + ' 題：' : '') + (problem || message));
        return;
      }
    }
    this.error.set('');
    this.saving.set(id);
    const previous = this.reply();
    this.stopTiming();
    const durations = Object.fromEntries([...this.focusTimes].map(([key, ms]) =>
      [key, Math.round(ms) + (this.savedAnswer(key)?.engagedMs ?? 0)]));
    try {
      if (typeof value === 'object' && previous) {
        await reviseActivityForm(this.database(), room, id, uid, value, activity, previous, durations, this.extras());
      } else {
        await submitActivityResponse(this.database(), room, id, uid, value, activity, previous, durations, this.extras());
      }
      if (this.id() === id) { this.editing.set(false); this.focusTimes.clear(); }
    } catch (reason) {
      if (this.roomId() !== room || this.id() !== id) return;
      const message = isPermissionDenied(reason) ? await replyDenialMessage(this.database(), room, id, uid, this.offset()) : errorText(reason);
      if (this.roomId() === room && this.id() === id) this.error.set(message);
    } finally {
      if (this.saving() === id) this.saving.set(null);
    }
  }

  private readonly report = (reason: unknown) => this.error.set(errorText(reason));
}
