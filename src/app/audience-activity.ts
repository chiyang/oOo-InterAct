import {NgTemplateOutlet} from '@angular/common';
import {Component, computed, effect, input, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {Database} from 'firebase/database';
import {activityLabels, ratingMaximum, ratingUnit, type ActivityKind} from './activity-content';
import {ActivityResultsComponent} from './activity-results';
import {
  activityQuestions, activityStartedAt, questionResponse, resultDisplayEnded, reviseActivityForm, secondsRemaining, submitActivityResponse, watchCurrentActivityId, watchOwnReply,
  watchOptionCounts, watchProgressBaseline, watchProgressMemberCount, watchPublishedActivity, watchResponseCount, watchServerOffset,
  type ActivityOptionCounts, type ActivityResponse, type ActivityResult, type PublishedActivity
} from './activity-session';
import {errorText} from './firebase';

function percentage(count: number, total: number): number {
  return total ? Math.round(count * 1000 / total) / 10 : 0;
}

@Component({
  selector: 'class-pulse-audience-activity',
  imports: [FormsModule, NgTemplateOutlet, ActivityResultsComponent],
  templateUrl: './audience-activity.html'
})
export class AudienceActivityComponent {
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly participantId = input<string>();
  readonly active = input.required<boolean>();
  readonly connected = input(true);
  readonly projection = input(false);
  readonly id = signal<string | null | undefined>(undefined);
  readonly activity = signal<PublishedActivity | null>(null);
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
  readonly ratingMaximum = ratingMaximum;
  readonly ratingUnit = ratingUnit;
  readonly answers = signal<Record<string, string>>({});
  readonly startedAt = computed(() => {
    const activity = this.activity();
    return activity ? activityStartedAt(activity) : 0;
  });
  readonly draftAnswers = computed(() => Object.fromEntries(this.questions().flatMap(item => {
    const value = this.answers()[item.id]?.trim();
    return value && this.canChange(item.id, item.question.kind) && this.savedAnswer(item.id)?.value !== value ? [[item.id, value]] : [];
  })));
  readonly filled = computed(() => Object.keys(this.draftAnswers()).length);
  readonly questions = computed(() => {
    const activity = this.activity();
    return activity ? activityQuestions(activity, this.id() ?? '').map(item => ({...item, options: Object.entries(item.question.options ?? {})})) : [];
  });
  readonly optionRatios = computed<Partial<Record<string, Record<string, {count: number; percent: number}>>>>(() => {
    const counts = this.optionCounts();
    if (!counts || this.progressBaseline() === null || !this.acceptsReply()) return {};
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
  readonly acceptsReply = computed(() => this.active() && !!this.activity() && !this.activity()?.closedAt && this.remaining() !== 0);
  readonly canSupplement = computed(() => {
    const activity = this.activity();
    const reply = this.reply();
    return !!(activity?.form && activity.resumedAt && reply && reply.receivedAt < activity.resumedAt);
  });
  readonly canEdit = computed(() => !!this.reply() && !!this.participantId() && this.acceptsReply() &&
    this.questions().some(item => this.canChange(item.id, item.question.kind)));
  readonly canAnswer = computed(() => !!this.participantId() && this.acceptsReply() && (!this.reply() || (this.editing() && this.canEdit())));
  readonly readOnly = computed(() => !this.connected() || this.saving() === this.id());

  constructor() {
    effect(onCleanup => {
      const db = this.database();
      const roomId = this.roomId();
      this.id.set(undefined);
      const stopId = watchCurrentActivityId(db, roomId, id => {
        if (this.id() === id) return;
        this.activity.set(null);
        this.reply.set(null);
        this.id.set(id);
      }, this.report);
      const stopOffset = watchServerOffset(db, offset => this.offset.set(offset));
      onCleanup(() => { stopId(); stopOffset(); });
    });
    effect(onCleanup => {
      this.activity.set(null);
      this.reply.set(null);
      this.editing.set(false);
      this.error.set('');
      this.answers.set({});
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
      if (!activity || !(activity.form?.seconds ?? activity.question?.seconds) || activity.closedAt || !this.active()) return;
      this.now.set(Date.now());
      const timer = setInterval(() => this.now.set(Date.now()), 250);
      onCleanup(() => clearInterval(timer));
    });
    effect(() => {
      this.startedAt();
      this.editing.set(false);
      this.answers.set({});
    });
    effect(onCleanup => {
      this.progressBaseline.set(null);
      if (this.participantId() || this.projection()) {
        onCleanup(watchProgressBaseline(this.database(), this.roomId(), baseline => this.progressBaseline.set(baseline), () => this.progressBaseline.set(null)));
      }
    });
    effect(onCleanup => {
      this.responseCount.set(null);
      this.progressMembers.set(null);
      this.optionCounts.set(null);
      const id = this.id();
      const activity = this.activity();
      if (!id || !activity || this.progressBaseline() === null || !this.acceptsReply()) return;
      const db = this.database();
      const roomId = this.roomId();
      const stop: Array<() => void> = [];
      if (activity.trackResponses) {
        stop.push(watchResponseCount(db, roomId, id, count => this.responseCount.set(count)));
        stop.push(watchProgressMemberCount(db, roomId, count => this.progressMembers.set(count)));
      }
      if (activity.trackOptions && this.questions().some(item => item.options.length)) {
        stop.push(watchOptionCounts(db, roomId, id, counts => this.optionCounts.set(counts)));
      }
      onCleanup(() => stop.forEach(unsubscribe => unsubscribe()));
    });
  }

  savedAnswer(id: string) {
    const reply = this.reply();
    return reply ? questionResponse(reply, id) : undefined;
  }

  canChange(id: string, kind: ActivityKind): boolean {
    const saved = this.savedAnswer(id);
    return !saved || (kind !== 'checkin' && saved.receivedAt >= this.startedAt());
  }

  beginEdit(): void {
    if (!this.canEdit()) return;
    this.answers.set(Object.fromEntries(this.questions().flatMap(item => {
      const saved = this.savedAnswer(item.id);
      return saved && this.canChange(item.id, item.question.kind) ? [[item.id, saved.value]] : [];
    })));
    this.error.set('');
    this.editing.set(true);
  }

  chooseAnswer(id: string, answer: string): void {
    this.answers.update(answers => ({...answers, [id]: answer}));
  }

  resultFor(id: string): ActivityResult | undefined {
    const activity = this.activity();
    return activity?.form ? activity.formResult?.questions[id] : activity?.result;
  }

  scoreFor(id: string, result: ActivityResult): number | null {
    const response = this.reply();
    if (!response || !result.correct || result.points === undefined) return null;
    return questionResponse(response, id)?.value === result.correct ? result.points : 0;
  }

  async submit(): Promise<void> {
    const id = this.id();
    const uid = this.participantId();
    const activity = this.activity();
    if (!id || !uid || !activity || !this.canAnswer() || this.readOnly()) return;
    const answers = this.draftAnswers();
    const value = activity.form ? answers : activity.question.kind === 'checkin' ? 'present' : answers[id];
    if (!value || (typeof value === 'object' && !Object.keys(value).length)) {
      this.error.set('請至少填寫一題再送出。');
      return;
    }
    this.error.set('');
    this.saving.set(id);
    const previous = this.reply();
    try {
      if (typeof value === 'object' && previous) {
        await reviseActivityForm(this.database(), this.roomId(), id, uid, value, activity, previous);
      } else {
        await submitActivityResponse(this.database(), this.roomId(), id, uid, value, activity, previous);
      }
      if (this.id() === id) this.editing.set(false);
    } catch (reason) {
      if (this.id() === id) this.report(/permission.denied/i.test(String(reason)) ? '回覆未送出，作答可能已截止。' : reason);
    } finally {
      if (this.saving() === id) this.saving.set(null);
    }
  }

  private readonly report = (reason: unknown) => this.error.set(errorText(reason));
}
