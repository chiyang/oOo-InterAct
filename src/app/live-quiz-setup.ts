import {DecimalPipe, NgTemplateOutlet} from '@angular/common';
import {Component, computed, input, OnInit, output, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {Database} from 'firebase/database';
import {keyText, isMultiChoice, multiScoringLabels, multiScoringMode} from './question-formats';
import {maxSetQuestions, newActivityId, optionLabel, type Question, type RoomDraft} from './activity-content';
import {publishQuizGroupItem, saveQuizGroup} from './activity-session';
import {errorText} from './firebase';
import {competitionCopy, makeQuizGroup, orderedQuizItems, type QuizGroup, type QuizGroupPick, type QuizItemScoring} from './quiz-group';
import {QuestionEditorComponent} from './question-editor';
import {QuestionPickerComponent, type PickedQuestion} from './question-picker';
import type {Phase} from './rooms';
import {defaultQuizSettings, quizAdvanceSeconds, quizModes, validAdvanceSeconds, validQuizSettings, type QuizMode, type QuizSettings} from './speed-quiz';

@Component({
  selector: 'ooo-live-quiz-setup',
  imports: [FormsModule, DecimalPipe, NgTemplateOutlet, QuestionPickerComponent, QuestionEditorComponent],
  templateUrl: './live-quiz-setup.html'
})
export class LiveQuizSetupComponent implements OnInit {
  quizDescription(q: Question) {
    if (!isMultiChoice(q)) return '正解 ' + optionLabel(q,q.correct!);
    return (q.kind === 'picture' ? '圖片多選' : '多選') + ' · ' + multiScoringLabels[multiScoringMode(q.spec!)] + ' · 正解 ' + keyText(q,q.correct!);
  }
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly queue = input.required<Array<RoomDraft & {id: string}>>();
  readonly phase = input.required<Phase>();
  readonly canPublish = input.required<boolean>();
  readonly locked = input.required<boolean>();
  readonly courseInstructions = input<string>();
  readonly preferred = input('');
  readonly existingGroup = input<(QuizGroup & {id: string}) | null>(null);
  readonly started = input(false);
  readonly closed = output<void>();
  readonly saved = output<string>();
  readonly modes = Object.entries(quizModes) as [QuizMode, typeof quizModes[QuizMode]][];
  readonly modeLabels = quizModes;
  readonly validAdvanceSeconds = validAdvanceSeconds;

  readonly view = signal<'group' | 'room' | 'bank' | 'editor'>('group');
  readonly title = signal('');
  readonly settings = signal<QuizSettings>({...defaultQuizSettings});
  readonly picks = signal<QuizGroupPick[]>([]);
  readonly capacity = computed(() => maxSetQuestions - this.picks().length);
  readonly bankIds = computed(() => this.picks().flatMap(p => p.source?.startsWith('bank/') ? [p.source.slice(5)] : []));
  readonly roomIds = computed(() => new Set(this.picks().map(p => p.source)));
  readonly eligibleRoom = computed(() => this.queue().flatMap(q => {
    const question = competitionCopy(q.question);
    return question ? [{...q,question}] : [];
  }));
  readonly checked = signal<string[]>([]);
  readonly editId = signal('');
  readonly editQuestion = computed(() => this.picks().find(p => p.id === this.editId())?.question);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly itemScoring = signal<QuizItemScoring | undefined>(undefined);
  readonly scoring = computed(() => (this.view() === 'editor' && this.itemScoring()) || this.settings());
  readonly slowest = computed(() => Math.round(this.scoring().maxPoints * (1 - this.scoring().weight)));
  readonly valid = computed(() => !!this.title().trim() && !!this.picks().length && validQuizSettings(this.settings()));
  private id = newActivityId();
  private revision = 0;

  ngOnInit(): void {
    const group = this.existingGroup();
    if (group) {
      this.id = group.id;
      this.revision = group.revision;
      this.title.set(group.title);
      this.settings.set({...group.settings, advanceSeconds: quizAdvanceSeconds(group.settings)});
      this.picks.set(orderedQuizItems(group));
    } else {
      const draft = this.eligibleRoom().find(item => item.id === this.preferred());
      if (draft) {
        this.title.set(draft.question.prompt.slice(0, 100));
        this.picks.set([{id: newActivityId(), source: 'room/' + draft.id, question: draft.question}]);
      }
    }
  }

  openRoom(): void {
    this.checked.set([]);
    this.view.set('room');
  }
  toggleRoom(id: string): void {
    this.checked.update(ids => ids.includes(id) ? ids.filter(key => key !== id) : ids.length < this.capacity() ? [...ids, id] : ids);
  }
  addRoom(): void {
    const selected = this.eligibleRoom().filter(item => this.checked().includes(item.id) && !this.roomIds().has('room/' + item.id));
    this.append(selected.map(item => ({id: newActivityId(), source: 'room/' + item.id, question: item.question})));
  }
  addBank(questions: PickedQuestion[], name: string): void {
    if (!this.title().trim()) this.title.set(name);
    this.append(questions.filter(q => competitionCopy(q) && !this.bankIds().includes(q.id))
      .map(q => ({id: newActivityId(), source: 'bank/' + q.id, question: competitionCopy({...q,notes:{...q.notes,courseInstructions:this.courseInstructions()}})!})));
  }
  edit(id = ''): void {
    this.editId.set(id);
    this.itemScoring.set(this.picks().find(p => p.id === id)?.scoring);
    this.view.set('editor');
  }
  setItemOverride(enabled: boolean): void {
    const {mode, weight, maxPoints} = this.settings();
    this.itemScoring.set(enabled ? {mode, weight, maxPoints} : undefined);
  }
  acceptQuestion(source: Question): void {
    const question = competitionCopy(source);
    if (!question) {
      this.error.set('請選擇已設定正解的單選題或多選題。');
      return;
    }
    if (!this.editId() && this.courseInstructions()) question.notes = {...question.notes,courseInstructions:this.courseInstructions()};
    const scoring = this.itemScoring();
    if (this.editId()) {
      this.picks.update(items => items.map(p => p.id === this.editId() ? {...p, question, scoring} : p));
      this.view.set('group');
    } else this.append([{id: newActivityId(), question, scoring}]);
  }
  private append(items: QuizGroupPick[]): void {
    if (this.started() || !items.length || items.length > this.capacity()) return;
    this.picks.update(picks => [...picks, ...items]);
    this.view.set('group');
  }
  move(index: number, offset: number): void {
    const items = [...this.picks()];
    const to = index + offset;
    if (to < 0 || to >= items.length) return;
    [items[index], items[to]] = [items[to], items[index]];
    this.picks.set(items);
  }
  remove(id: string): void { this.picks.update(items => items.filter(p => p.id !== id)); }
  mode(mode: QuizMode): void { this.changeScoring({mode, weight: quizModes[mode].weight}); }
  changeScoring(patch: Partial<QuizItemScoring>): void {
    if (this.view() === 'editor') this.itemScoring.update(item => item && {...item, ...patch});
    else this.settings.update(group => ({...group, ...patch}));
  }
  toggleAutoAdvance(enabled: boolean): void {
    this.settings.update(settings => ({...settings, autoAdvance: enabled, advanceSeconds: quizAdvanceSeconds(settings)}));
  }
  change<K extends keyof QuizSettings>(key: K, value: QuizSettings[K]): void { this.settings.update(s => ({...s, [key]: value})); }
  async save(start: boolean): Promise<void> {
    if (this.started() || this.busy() || this.locked() || !this.valid() || (start && !this.canPublish())) return;
    this.busy.set(true); this.error.set('');
    let stored = false;
    try {
      const group = makeQuizGroup(this.title(), this.settings(), this.picks(), this.revision + 1);
      await saveQuizGroup(this.database(), this.roomId(), this.id, group);
      this.revision = group.revision;
      stored = true;
      if (start) await publishQuizGroupItem(this.database(), this.roomId(), this.id, group, group.firstId);
      this.saved.emit(start ? '已開始「' + group.title + '」。' : '已儲存「' + group.title + '」，共 ' + group.total + ' 題。');
    } catch (e) {
      this.error.set(stored ? '競答已儲存。' + errorText(e) : errorText(e) + ' 若競答已在其他分頁更新，請關閉後重開。');
    } finally { this.busy.set(false); }
  }
}
