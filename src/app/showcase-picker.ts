import {DrawingPreview} from './drawing-preview';
import {Component, computed, input, output, signal} from '@angular/core';
import type {PublicQuestion} from './activity-content';
import type {Database} from 'firebase/database';
import type {ScoreTarget} from './ai-queue';
import {maxShowcaseAnswers, readShowcaseComments, type ShowcaseScores, type ShowcaseComments, type ShowcaseSelection} from './answer-showcase';
import {AnswerGallery} from './answer-gallery';
import {FormatResponse} from './format-response';

interface Candidate {
  id: string;
  receivedAt: number;
  name: string;
  displayName: string;
  value: string;
  raw: string;
  drawing?: string[];
  score?: number;
}

@Component({
  selector: 'ooo-showcase-picker',
  imports: [DrawingPreview, AnswerGallery, FormatResponse],
  template: `
    <button type="button" class="button secondary" [disabled]="busy()" (click)="open(dialog)">挑選回答展示</button>
    <dialog #dialog class="activity-dialog showcase-picker" aria-label="挑選回答展示" (close)="picking.set(false)">
      @if (picking()) {
      <div class="detail-heading">
        <h2>{{ preview() ? '展示預覽' : '挑選回答展示' }}</h2>
        <button type="button" class="button subtle" (click)="dialog.close()">取消</button>
      </div>
      @if (preview()) {
        <div class="showcase-options">
          @if (availableScores()) {
            <label class="activity-check">
              <input #points type="checkbox" [checked]="includeScores()" (change)="includeScores.set(points.checked)">
              顯示分數
            </label>
          }
          @if (available()) {
            <label class="activity-check">
              <input #feedback type="checkbox" [checked]="includeComments()" (change)="includeComments.set(feedback.checked)">
              顯示 AI 評語
            </label>
          }
          <label class="activity-check" title="匿名加入者使用顯示名稱">
            <input #identify type="checkbox" [checked]="named()" (change)="named.set(identify.checked)">
            顯示學員名稱
          </label>
          <label class="activity-check">
            <input #sync type="checkbox" [checked]="phones()" (change)="phones.set(sync.checked)">
            同步到學員手機
          </label>
        </div>
        @if (failed()) { <p class="error" role="alert">無法讀取 AI 評語，這次只展示回答。</p> }
        <ooo-answer-gallery [question]="question()" [values]="values()" [names]="names()" [comments]="comments()" [scores]="scores()" />
        <p class="muted">展示前請確認內容不含個資。</p>
        <div class="actions">
          <button type="button" class="button secondary" (click)="preview.set(null); dialog.scrollTop=0">重新挑選</button>
          <button type="button" class="button primary" [disabled]="busy() || !values().length"
            (click)="present.emit({values:values(),phones:phones(),names:names(),comments:comments(),scores:scores()}); dialog.close()">
            開始展示
          </button>
        </div>
      } @else {
        <p class="muted">最多選 {{ limit }} 份，依勾選順序展示。</p>
        <div class="showcase-candidates">
          @if (!items().length) { <p role="status">{{ loading() ? "讀取回答中…" : loadError() || "尚無回答。" }}</p> }
          @for (reply of items(); track reply.id) {
            @let chosen = selection().includes(reply.id);
            <label [class.chosen]="chosen">
              <input type="checkbox" [checked]="chosen" [disabled]="loading() || (!chosen && selection().length >= limit)"
                (change)="toggle(reply.id)">
              <strong>{{ reply.name }} @if (reply.score != null) { · {{ reply.score }} 分 }</strong>
              @if (reply.drawing) {
                <ooo-drawing-preview [fields]="reply.drawing" [background]="question().image" alt="繪圖作答" />
              } @else if (question().kind === 'hotspot') {
                <ooo-format-response [question]="question()" [projected]="true" [value]="reply.raw" />
              } @else {
                <span class="activity-prompt">{{ reply.value }}</span>
              }
            </label>
          }
        </div>
        <div class="actions">
          <button type="button" class="button primary" [disabled]="loading() || !selected().length"
            (click)="prepare(dialog)">{{ loading() ? '準備預覽…' : '預覽展示（' + selected().length + ' 份）' }}</button>
        </div>
      }
      }
    </dialog>
  `
})
export class ShowcasePicker {
  readonly database = input.required<Database>();
  readonly feedbackTarget = input<ScoreTarget>();
  readonly question = input.required<PublicQuestion>();
  readonly candidates = input<Candidate[]>([]);
  readonly load = input<(target:ScoreTarget)=>Promise<Candidate[]>>();
  readonly fetched = signal<Candidate[] | null>(null);
  readonly items = computed(()=>this.fetched() ?? this.candidates());
  readonly loadError = signal('');
  readonly includeScores = signal(true);
  readonly availableScores = computed(() => {
    const scores:ShowcaseScores = {};
    this.preview()?.forEach(({score},i)=>{ if (score != null) scores[i]=score; });
    return Object.keys(scores).length ? scores : undefined;
  });
  readonly scores = computed(()=>this.includeScores() ? this.availableScores() : undefined);
  readonly busy = input(false);
  readonly present = output<ShowcaseSelection>();
  readonly selection = signal<string[]>([]);
  readonly preview = signal<Candidate[] | null>(null);
  readonly loading = signal(false);
  readonly failed = signal(false);
  readonly available = signal<ShowcaseComments | undefined>(undefined);
  readonly includeComments = signal(true);
  readonly comments = computed(() => this.includeComments() ? this.available() : undefined);
  readonly picking = signal(false);
  readonly phones = signal(false);
  readonly limit = maxShowcaseAnswers;
  readonly named = signal(false);
  readonly selected = computed(() => this.selection().flatMap(id => {
    const item = this.items().find(candidate => candidate.id === id);
    return item ? [item] : [];
  }));
  readonly values = computed(() => this.preview()?.map(item => item.raw) ?? []);
  readonly names = computed(() => this.named() ? this.preview()?.map(item => item.displayName) : undefined);

  async open(dialog: HTMLDialogElement) {
    if (this.loading()) return;
    this.selection.set([]);
    this.loadError.set('');
    this.fetched.set(null);
    this.includeScores.set(true);
    this.phones.set(false);
    this.named.set(false);
    this.includeComments.set(true);
    this.preview.set(null);
    this.picking.set(true);
    dialog.showModal();
    const load = this.load(), target = this.feedbackTarget();
    if (load && target) {
      this.loading.set(true);
      try {
        this.fetched.set(await load(target));
      } catch {
        this.loadError.set('無法讀取回答，請稍後再試。');
      } finally {
        this.loading.set(false);
      }
    }
  }

  async prepare(dialog: HTMLDialogElement) {
    const ids = this.selection(), selected = this.selected(), target = this.feedbackTarget();
    if (this.loading() || !selected.length) return;
    this.available.set(undefined);
    this.failed.set(false);
    if (target) {
      this.loading.set(true);
      try {
        this.available.set(await readShowcaseComments(this.database(), target, selected));
      } catch {
        this.failed.set(true);
      } finally {
        this.loading.set(false);
      }
    }
    if (!dialog.open || this.selection() !== ids) return;
    this.preview.set(selected);
    dialog.scrollTop = 0;
  }

  toggle(id: string) {
    this.selection.update(ids => ids.includes(id) ? ids.filter(other => id !== other) :
      ids.length < this.limit ? [...ids, id] : ids);
  }
}
