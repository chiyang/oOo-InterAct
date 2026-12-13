import {Component, input, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {Database} from 'firebase/database';
import type {Question} from './activity-content';
import {errorText, isPermissionDenied} from './firebase';
import {addRoomQuestionToBank, bankCategories} from './question-bank';

@Component({
  selector: 'ooo-add-to-bank',
  imports: [FormsModule],
  templateUrl: './add-to-bank.html'
})
export class AddToBank {
  readonly database = input.required<Database>();
  readonly source = input.required<Question | (() => Question)>();
  readonly disabled = input(false);
  readonly choosing = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly categories = signal<Awaited<ReturnType<typeof bankCategories>>>([]);
  category = '';
  name = '';

  async chooseCategory() {
    if (this.busy() || this.disabled()) return;
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    try {
      const categories = await bankCategories(this.database());
      this.categories.set(categories);
      this.category = categories[0]?.id ?? '';
      this.name = '';
      this.choosing.set(true);
    } catch (reason) {
      this.error.set(errorText(reason));
    } finally {
      this.busy.set(false);
    }
  }

  async save() {
    const source = this.source();
    if (this.busy() || this.disabled() || !this.choosing()) return;
    const categories = this.categories();
    const existing = categories.find(c => this.category ? c.id === this.category : c.name === this.name.trim());
    const name = existing?.name ?? this.name.trim();
    this.busy.set(true);
    this.error.set('');
    try {
      const question = typeof source === 'function' ? source() : source;
      const added = await addRoomQuestionToBank(this.database(), question, existing ? {id: existing.id} : {name});
      this.message.set(added ? '已加入題庫「' + name + '」。' : '「' + name + '」已有相同題目。');
      this.choosing.set(false);
    } catch (reason) {
      this.error.set(isPermissionDenied(reason) ? '無法加入題庫，請確認已發布新版 Firebase 規則。' : errorText(reason));
    } finally {
      this.busy.set(false);
    }
  }
}
