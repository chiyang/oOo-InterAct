import {Component, computed, effect, input, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {Database} from 'firebase/database';
import {teacherActivityLabels, maxSetQuestions, type Question, type QuestionBank} from './activity-content';
import {errorText} from './firebase';
import {deleteBankQuestion, moveBankQuestion, deleteQuestionSet, saveBankQuestion, saveCategory, saveQuestionSet, watchBank} from './question-bank';
import {QuestionEditorComponent} from './question-editor';
import {QuestionPickerComponent, type PickedQuestion} from './question-picker';

@Component({
  selector: 'class-pulse-question-library',
  imports: [FormsModule, QuestionEditorComponent, QuestionPickerComponent],
  templateUrl: './question-library.html'
})
export class QuestionLibraryComponent {
  readonly database = input.required<Database>();
  readonly connected = input.required<boolean>();
  readonly bank = signal<QuestionBank>({});
  readonly view = signal<'bank' | 'sets'>('bank');
  readonly pickerOpen = signal(false);
  readonly categoryId = signal('');
  readonly editingCategory = signal<'new' | 'rename' | null>(null);
  readonly search = signal('');
  readonly editingQuestion = signal<string | null>(null);
  readonly managing = signal<{id: string; action: '移動' | '刪除'; snapshot: QuestionBank} | null>(null);
  targetCategory = '';
  readonly affectedSets = computed(() => {
    const item = this.managing();
    return item ? Object.values(item.snapshot.sets ?? {}).filter(set => set.questionIds.includes(item.id)) : [];
  });
  readonly setId = signal('');
  readonly setQuestions = signal<string[]>([]);
  readonly deletingSet = signal(false);
  readonly busy = signal(false);
  readonly feedback = signal('');
  readonly error = signal('');
  readonly modalError = signal('');
  readonly labels = teacherActivityLabels;
  readonly maxSetQuestions = maxSetQuestions;
  categoryName = '';
  categoryInstructions = '';
  setName = '';

  readonly categories = computed(() => Object.entries(this.bank().categories ?? {})
    .map(([id, category]) => ({id, ...category})).sort((a, b) => a.name.localeCompare(b.name, 'zh-TW')));
  readonly questions = computed(() => {
    const query = this.search().trim().toLocaleLowerCase();
    return Object.entries(this.bank().questions ?? {})
      .filter(([, question]) => question.categoryId === this.categoryId() && question.prompt.toLocaleLowerCase().includes(query))
      .map(([id, question]) => ({id, ...question}));
  });
  readonly materials = computed(() => [...new Set(this.questions().flatMap(q => q.material ? [q.material] : []))]);
  readonly sets = computed(() => Object.entries(this.bank().sets ?? {})
    .map(([id, item]) => ({id, ...item})).sort((a, b) => a.name.localeCompare(b.name, 'zh-TW')));

  constructor() {
    effect(onCleanup => onCleanup(watchBank(this.database(), bank => {
      this.bank.set(bank);
      if (!this.categoryId()) this.categoryId.set(this.categories()[0]?.id ?? '');
    }, reason => {
      this.error.set(/permission.denied/i.test(String(reason)) ? '請先在 Firebase 發布新版規則，再使用題庫。' : errorText(reason));
    })));
  }

  chooseCategory(id: string): void {
    this.categoryId.set(id);
    this.search.set('');
    this.editingQuestion.set(null);
    this.editingCategory.set(null);
  }

  editCategory(mode: 'new' | 'rename', dialog: HTMLDialogElement): void {
    this.categoryName = mode === 'rename' ? this.bank().categories?.[this.categoryId()]?.name ?? '' : '';
    this.categoryInstructions = mode === 'rename' ? this.bank().categories?.[this.categoryId()]?.instructions ?? '' : '';
    this.editingCategory.set(mode);
    this.modalError.set('');
    dialog.showModal();
  }

  async storeCategory(dialog: HTMLDialogElement): Promise<void> {
    await this.run(async () => {
      const id = await saveCategory(this.database(), this.categoryName, this.editingCategory() === 'rename' ? this.categoryId() : undefined,this.categoryInstructions);
      this.chooseCategory(id);
      this.categoryName = '';
      this.feedback.set('已儲存分類。');
      dialog.close();
    }, this.modalError);
  }

  manageQuestion(id: string, action: '移動' | '刪除', dialog: HTMLDialogElement) {
    this.modalError.set('');
    this.targetCategory = '';
    this.managing.set({id, action, snapshot: this.bank()});
    dialog.showModal();
  }

  async confirmQuestion(dialog: HTMLDialogElement) {
    const item = this.managing();
    if (!item) return;
    await this.run(async () => {
      if (item.action === '移動') {
        if (!this.targetCategory || !this.bank().categories?.[this.targetCategory]) throw new Error('請選擇分類。');
        await moveBankQuestion(this.database(), item.id, this.targetCategory);
        this.feedback.set('已移至「' + this.bank().categories![this.targetCategory].name + '」。');
      } else {
        await deleteBankQuestion(this.database(), item.id, item.snapshot);
        this.removeQuestion(item.id);
        if (this.setId() && !this.bank().sets?.[this.setId()]) this.chooseSet('');
        this.feedback.set('已刪除題目。');
      }
      dialog.close();
    }, this.modalError);
  }

  async duplicate(id: string) {
    const question = this.bank().questions?.[id];
    if (!question) return;
    await this.run(async () => {
      await saveBankQuestion(this.database(),{...question,prompt:('副本 · '+question.prompt).slice(0,1000)});
      this.feedback.set('已複製題目與設定。');
    });
  }

  editQuestion(id: string, dialog: HTMLDialogElement): void {
    this.editingQuestion.set(id);
    this.modalError.set('');
    dialog.showModal();
  }

  async storeQuestion(question: Question, dialog: HTMLDialogElement): Promise<void> {
    await this.run(async () => {
      await saveBankQuestion(this.database(), {...question, categoryId: this.categoryId()}, this.editingQuestion() || undefined);
      this.editingQuestion.set(null);
      this.feedback.set('已儲存題目。');
      dialog.close();
    }, this.modalError);
  }

  chooseSet(id: string): void {
    const set = this.bank().sets?.[id];
    this.setId.set(id);
    this.setName = set?.name ?? '';
    this.setQuestions.set([...(set?.questionIds ?? [])]);
    this.deletingSet.set(false);
  }

  addQuestions(picked: PickedQuestion[], dialog: HTMLDialogElement): void {
    this.setQuestions.update(current => [...new Set([...current, ...picked.map(question => question.id)])].slice(0, maxSetQuestions));
    dialog.close();
  }

  removeQuestion(id: string): void {
    this.setQuestions.update(current => current.filter(value => value !== id));
  }

  moveQuestion(index: number, offset: number): void {
    const list = [...this.setQuestions()];
    const target = index + offset;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    this.setQuestions.set(list);
  }

  async storeSet(): Promise<void> {
    await this.run(async () => {
      const id = await saveQuestionSet(this.database(), {name: this.setName, questionIds: this.setQuestions()}, this.setId() || undefined);
      this.setId.set(id);
      this.feedback.set('已儲存題組。');
    });
  }

  async removeSet(): Promise<void> {
    await this.run(async () => {
      await deleteQuestionSet(this.database(), this.setId());
      this.chooseSet('');
      this.feedback.set('已刪除題組。');
    });
  }

  private async run(action: () => Promise<void>, error = this.error): Promise<void> {
    if (this.busy() || !this.connected()) return;
    this.error.set('');
    this.modalError.set('');
    this.feedback.set('');
    this.busy.set(true);
    try {
      await action();
    } catch (reason) {
      error.set(errorText(reason));
    } finally {
      this.busy.set(false);
    }
  }
}
