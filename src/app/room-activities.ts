import {DatePipe} from '@angular/common';
import {Component, computed, effect, input, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {Database} from 'firebase/database';
import {activityLabels, maxSetQuestions, orderedDrafts, ratingMaximum, ratingUnit, type Question, type RoomDraft, type RoomDrafts} from './activity-content';
import {ActivityResultsComponent} from './activity-results';
import {
  activityQuestions, bringQuestionsIntoRoom, closeActivity, deleteRoomDraft, endResultDisplay, publishActivity, publishActivityForm, publishActivityResult,
  reopenActivity, repliesToQuestion, republishActivity, reorderRoomDrafts, resultDisplayEnded, saveRoomDraft, setProgressVisibility, summarizeReplies, usedDraftIds,
  watchCurrentActivityId, watchProgressBaseline, watchPublishedActivities, watchReplies, watchRoomDrafts, type ActivityResponses, type PublishedActivities, type PublishedActivity
} from './activity-session';
import {errorText} from './firebase';
import {QuestionEditorComponent} from './question-editor';
import {QuestionPickerComponent, type PickedQuestion} from './question-picker';
import type {DisplayMember, Phase} from './rooms';

@Component({
  selector: 'class-pulse-room-activities',
  imports: [DatePipe, FormsModule, ActivityResultsComponent, QuestionEditorComponent, QuestionPickerComponent],
  templateUrl: './room-activities.html'
})
export class RoomActivitiesComponent {
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly phase = input.required<Phase>();
  readonly connected = input.required<boolean>();
  readonly disabled = input(false);
  readonly members = input<DisplayMember[]>([]);
  readonly drafts = signal<RoomDrafts>({});
  readonly published = signal<PublishedActivities>({});
  readonly currentId = signal<string | null>(null);
  readonly detail = signal<'draft' | 'round' | null>(null);
  readonly draftId = signal<string | null>(null);
  readonly editing = signal(false);
  readonly viewId = signal<string | null>(null);
  readonly replies = signal<ActivityResponses>({});
  readonly confirmingRemoval = signal(false);
  readonly pickerOpen = signal(false);
  readonly pending = signal(false);
  readonly error = signal('');
  readonly dialogError = signal('');
  readonly message = signal('');
  readonly formSelection = signal<string[]>([]);
  readonly progressEnabled = signal(false);
  readonly labels = activityLabels;
  readonly maxSetQuestions = maxSetQuestions;
  readonly ratingMaximum = ratingMaximum;
  readonly ratingUnit = ratingUnit;
  readonly locked = computed(() => this.pending() || this.disabled() || !this.connected());
  readonly list = computed(() => orderedDrafts(this.drafts()));
  readonly used = computed(() => usedDraftIds(this.published()));
  readonly queue = computed(() => this.list().filter(item => !this.used().has(item.id)));
  readonly current = computed<PublishedActivity | null>(() => this.published()[this.currentId() ?? ''] ?? null);
  readonly canPublish = computed(() => this.phase() === 'active' && (!this.currentId() || !!this.current()?.closedAt));
  readonly displayedId = computed(() => this.detail() === 'round' ? this.viewId() || this.currentId() : null);
  readonly displayed = computed<PublishedActivity | null>(() => this.published()[this.displayedId() ?? ''] ?? null);
  readonly displayEnded = computed(() => {
    const round = this.displayed();
    return !!round && resultDisplayEnded(round);
  });
  readonly resultActionLabel = computed(() => {
    if (this.displayedId() !== this.currentId()) return '儲存結果紀錄';
    if (this.displayEnded()) return '再次公布結果';
    const round = this.displayed();
    return round?.result || round?.formResult ? '更新公布內容' : '公布結果';
  });
  readonly reissueSource = computed(() => this.published()[this.displayed()?.reissuedFrom ?? '']);
  readonly resultShowsAnswer = computed(() => {
    const round = this.displayed();
    return !!round?.result?.correct || Object.values(round?.formResult?.questions ?? {}).some(result => !!result.correct);
  });
  readonly selectedDraft = computed<RoomDraft | null>(() => this.drafts()[this.draftId() ?? ''] ?? null);
  readonly draftOptions = computed(() => Object.entries(this.selectedDraft()?.question.options ?? {}));
  readonly rounds = computed(() => Object.entries(this.published()));
  readonly rows = computed(() => {
    const pending = this.queue().map(item => ({id: item.id, order: item.order, title: item.question.prompt,
      caption: this.labels[item.question.kind], status: '待發布', published: false, open: false, reopened: false, reissued: false}));
    const published = this.rounds().map(([id, round]) => {
      const questions = activityQuestions(round, id);
      const current = id === this.currentId() && !round.closedAt && this.phase() === 'active';
      const order = Math.min(...questions.map(item => this.drafts()[item.id]?.order ?? Number.MAX_SAFE_INTEGER));
      return {id, order, title: round.form?.title ?? round.question?.prompt,
        caption: round.form ? '表單' : this.labels[questions[0].question.kind],
        status: current ? '作答中' : resultDisplayEnded(round) ? '已結束公布' : round.result || round.formResult ? '已公布結果' : '已發布', published: true, open: current,
        reopened: !!round.resumedAt, reissued: !!round.reissuedFrom};
    });
    return [...pending, ...published].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  });
  readonly submissionCount = computed(() => Object.keys(this.replies()).length);
  readonly displayedQuestions = computed(() => {
    const round = this.displayed();
    if (!round) return [];
    const names = new Map(this.members().map(member => [member.uid, member.label + (member.displayCode ? ' _' + member.displayCode : '')]));
    return activityQuestions(round, this.displayedId() ?? '').map(item => {
      const source = this.drafts()[item.id]?.question;
      const replies = repliesToQuestion(this.replies(), item.id);
      const released = round.form ? round.formResult?.questions[item.id] : round.result;
      return {
        ...item,
        result: released ?? summarizeReplies(item.question, replies, false, this.submissionCount()),
        lines: Object.entries(replies).map(([id, reply]) => ({
          id, name: names.get(id) ?? '參與者',
          value: item.question.kind === 'rating' ? (item.question.options?.[reply.value] ?? reply.value) + ' ' + ratingUnit(item.question)
            : item.question.options?.[reply.value] ?? (item.question.kind === 'checkin' ? '已簽到' : reply.value),
          score: source?.kind === 'quiz' ? (reply.value === source.correct ? source.points : 0) : undefined
        }))
      };
    });
  });
  readonly hasQuiz = computed(() => this.displayedQuestions().some(item => item.question.kind === 'quiz'));
  readonly revealAnswer = signal(false);
  formTitle = '課堂表單';
  formSeconds = 0;
  showProgress = false;

  constructor() {
    effect(onCleanup => {
      const db = this.database();
      const roomId = this.roomId();
      this.drafts.set({});
      this.published.set({});
      this.currentId.set(null);
      this.progressEnabled.set(false);
      this.viewId.set(null);
      this.detail.set(null);
      this.error.set('');
      const stop = [
        watchRoomDrafts(db, roomId, data => this.drafts.set(data), this.report),
        watchPublishedActivities(db, roomId, data => this.published.set(data), this.report),
        watchCurrentActivityId(db, roomId, id => this.currentId.set(id), this.report),
        watchProgressBaseline(db, roomId, baseline => this.progressEnabled.set(baseline !== null), this.report)
      ];
      onCleanup(() => stop.forEach(unsubscribe => unsubscribe()));
    });
    effect(onCleanup => {
      this.replies.set({});
      const id = this.displayedId();
      if (id) onCleanup(watchReplies(this.database(), this.roomId(), id, value => this.replies.set(value), this.report));
    });
    effect(() => {
      this.displayedId();
      this.revealAnswer.set(this.resultShowsAnswer());
    });
  }

  editProgress(dialog: HTMLDialogElement): void {
    this.showProgress = this.progressEnabled();
    this.dialogError.set('');
    dialog.showModal();
  }

  async saveProgress(dialog: HTMLDialogElement): Promise<void> {
    await this.run(async () => {
      await setProgressVisibility(this.database(), this.roomId(), this.showProgress);
      dialog.close();
    }, this.dialogError);
  }

  async addFromSet(picked: PickedQuestion[], dialog: HTMLDialogElement): Promise<void> {
    await this.run(async () => {
      await bringQuestionsIntoRoom(this.database(), this.roomId(), picked);
      this.message.set('已把 ' + picked.length + ' 題加入待發布清單。');
      dialog.close();
    }, this.dialogError);
  }

  showDraft(id: string | null, dialog: HTMLDialogElement): void {
    this.detail.set('draft');
    this.draftId.set(id);
    this.editing.set(id === null);
    this.confirmingRemoval.set(false);
    this.message.set('');
    this.dialogError.set('');
    dialog.showModal();
  }

  showRound(id: string, dialog: HTMLDialogElement): void {
    this.detail.set('round');
    this.viewId.set(id);
    this.message.set('');
    this.dialogError.set('');
    dialog.showModal();
  }

  closeDetails(): void {
    this.detail.set(null);
    this.draftId.set(null);
    this.viewId.set(null);
  }

  async save(question: Question, dialog: HTMLDialogElement): Promise<void> {
    await this.run(async () => {
      const id = this.draftId() ?? undefined;
      const order = (id ? this.drafts()[id]?.order : undefined) ?? ((this.list().at(-1)?.order ?? -1) + 1);
      await saveRoomDraft(this.database(), this.roomId(), {order, question}, id);
      if (id) this.editing.set(false);
      else dialog.close();
    });
  }

  async remove(id: string, dialog: HTMLDialogElement): Promise<void> {
    await this.run(async () => {
      await deleteRoomDraft(this.database(), this.roomId(), id);
      dialog.close();
    });
  }

  async move(id: string, offset: number): Promise<void> {
    await this.run(async () => {
      const list = [...this.queue()];
      const index = list.findIndex(item => item.id === id);
      const target = index + offset;
      if (index < 0 || target < 0 || target >= list.length) return;
      [list[index], list[target]] = [list[target], list[index]];
      const lastPublishedOrder = this.list().filter(item => this.used().has(item.id)).at(-1)?.order ?? -1;
      await reorderRoomDrafts(this.database(), this.roomId(), list, lastPublishedOrder + 1);
    });
  }

  async publish(id: string, dialog?: HTMLDialogElement): Promise<void> {
    if (!this.canPublish() || !this.queue().some(item => item.id === id)) return;
    await this.run(async () => {
      await publishActivity(this.database(), this.roomId(), id);
      if (dialog) {
        this.detail.set('round');
        this.viewId.set(id);
      }
    });
  }

  editForm(dialog: HTMLDialogElement): void {
    this.formSelection.set(this.queue().map(item => item.id));
    this.formTitle = '課堂表單';
    this.formSeconds = 0;
    this.dialogError.set('');
    dialog.showModal();
  }

  toggleForForm(id: string): void {
    this.formSelection.update(list => list.includes(id) ? list.filter(item => item !== id) : [...list, id]);
  }

  async publishForm(dialog: HTMLDialogElement): Promise<void> {
    if (!this.canPublish() || this.formSelection().length < 2) return;
    await this.run(async () => {
      await publishActivityForm(this.database(), this.roomId(), this.formSelection(), this.formTitle, this.formSeconds);
      this.viewId.set(null);
      dialog.close();
    }, this.dialogError);
  }

  async resume(id: string): Promise<void> {
    if (!this.canPublish()) return;
    await this.run(async () => {
      await reopenActivity(this.database(), this.roomId(), id);
      this.viewId.set(null);
      this.message.set('已重新開放。原回覆已保留，收題後可重新公布結果。');
    });
  }

  async repeat(id: string, questionId?: string): Promise<void> {
    if (!this.canPublish()) return;
    await this.run(async () => {
      await republishActivity(this.database(), this.roomId(), id, questionId);
      this.viewId.set(null);
      this.message.set('已發布新輪次，所有人都能重新作答。');
    });
  }

  async close(): Promise<void> {
    const id = this.currentId();
    if (id) await this.run(() => closeActivity(this.database(), this.roomId(), id));
  }

  async release(): Promise<void> {
    const id = this.displayedId();
    const showAgain = id === this.currentId() && this.displayEnded();
    if (id) await this.run(() => publishActivityResult(this.database(), this.roomId(), id, this.revealAnswer(), showAgain));
  }

  async endDisplay(): Promise<void> {
    const id = this.displayedId();
    const round = this.displayed();
    if (!id || id !== this.currentId() || !round?.closedAt || this.phase() !== 'active') return;
    const {closedAt} = round;
    await this.run(() => endResultDisplay(this.database(), this.roomId(), id, closedAt));
  }

  private readonly report = (reason: unknown) => this.error.set(errorText(reason));

  private async run(action: () => Promise<void>, feedback = this.detail() ? this.dialogError : this.error): Promise<void> {
    if (this.locked()) return;
    const roomId = this.roomId();
    this.error.set('');
    this.dialogError.set('');
    this.message.set('');
    this.pending.set(true);
    try {
      await action();
    } catch (reason) {
      if (this.roomId() === roomId) feedback.set(errorText(reason));
    } finally {
      this.pending.set(false);
    }
  }
}
