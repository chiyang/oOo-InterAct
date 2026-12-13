import {Component, computed, effect, input, output, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {Database} from 'firebase/database';
import {teacherActivityLabels, type BankQuestion, type QuestionBank} from './activity-content';
import {errorText} from './firebase';
import {watchBank} from './question-bank';
import {competitionCopy} from './quiz-group';

export type PickedQuestion = BankQuestion & {id: string};

@Component({
  selector: 'class-pulse-question-picker',
  imports: [FormsModule],
  templateUrl: './question-picker.html'
})
export class QuestionPickerComponent {
  readonly database = input.required<Database>();
  readonly source = input.required<'category' | 'set'>();
  readonly limit = input.required<number>();
  readonly existing = input<string[]>([]);
  readonly quizOnly = input(false);
  readonly isQuizQuestion = competitionCopy;
  readonly busy = input(false);
  readonly picked = output<PickedQuestion[]>();
  readonly cancelled = output<void>();
  readonly bank = signal<QuestionBank>({});
  readonly sourceId = signal('');
  readonly checked = signal<string[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly labels = teacherActivityLabels;

  readonly sources = computed(() => Object.entries((this.source() === 'set' ? this.bank().sets : this.bank().categories) ?? {})
    .map(([id, {name}]) => ({id, name})).sort((a, b) => a.name.localeCompare(b.name, 'zh-TW')));
  readonly questions = computed(() => {
    const bank = this.bank();
    const id = this.sourceId();
    const all = bank.questions ?? {};
    const ids = this.source() === 'set'
      ? bank.sets?.[id]?.questionIds ?? []
      : Object.keys(all).filter(key => all[key].categoryId === id);
    return ids.filter(key => all[key]).map(key => ({...all[key], id: key}));
  });
  readonly sourceName = computed(() => this.sources().find(s => s.id === this.sourceId())?.name ?? '');
  readonly eligible = computed(() => this.questions().filter(q => !this.quizOnly() || !!competitionCopy(q)));
  readonly available = computed(() => this.eligible().filter(question => !this.existing().includes(question.id)));

  constructor() {
    effect(onCleanup => onCleanup(watchBank(this.database(), bank => {
      this.bank.set(bank);
      if (!this.sourceId()) this.chooseSource(this.sources()[0]?.id ?? '');
      this.loading.set(false);
    }, reason => {
      this.error.set(errorText(reason));
      this.loading.set(false);
    })));
  }

  chooseSource(id: string): void {
    this.sourceId.set(id);
    if (this.source() === 'set') this.checked.set(this.available().slice(0, this.limit()).map(question => question.id));
  }

  chooseVisible(checked: boolean): void {
    const visible = this.available().map(question => question.id);
    const kept = this.checked().filter(id => !visible.includes(id));
    this.checked.set(checked ? [...kept, ...visible].slice(0, this.limit()) : kept);
  }

  toggle(id: string): void {
    const checked = this.checked();
    if (checked.includes(id)) this.checked.set(checked.filter(current => current !== id));
    else if (checked.length < this.limit()) this.checked.set([...checked, id]);
  }

  confirm(): void {
    const checked = this.checked();
    const all = this.bank().questions ?? {};
    const ids = this.source() === 'set' ? this.available().map(question => question.id).filter(id => checked.includes(id)) : checked;
    if (!ids.length || ids.length > this.limit() || ids.some(id => !all[id] || this.existing().includes(id))) return;
    this.picked.emit(ids.map(id => {
      const q = all[id];
      const instructions = this.bank().categories?.[q.categoryId]?.instructions;
      return instructions ? {...q,id,notes:{...q.notes,categoryInstructions:instructions}} : {...q,id};
    }));
  }
}
