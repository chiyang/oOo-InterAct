import {Component, signal} from '@angular/core';
import databaseRules from '../../database.rules.json';

@Component({
  selector: 'ooo-rules-copy',
  template: `
    <div class="actions rule-copy-controls">
      <button class="button secondary" type="button" (click)="copy()">複製整份規則</button>
      <ng-content />
      <span role="status">@if (status() === 'copied') { 已複製規則。 }</span>
    </div>
    @if (status() === 'error') {
      <p role="alert">請從下方選取規則，手動複製。</p>
      <textarea aria-label="整份 The oOo InterAct Project 資料庫規則" [value]="rulesText" readonly rows="8" spellcheck="false"></textarea>
    }
  `
})
export class RulesCopy {
  readonly rulesText = JSON.stringify(databaseRules, null, 2);
  readonly status = signal<'idle' | 'copied' | 'error'>('idle');

  async copy() {
    this.status.set('idle');
    try {
      await navigator.clipboard.writeText(this.rulesText);
      this.status.set('copied');
    } catch {
      this.status.set('error');
    }
  }
}
