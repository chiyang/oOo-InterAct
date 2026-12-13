import {Component,computed,effect,input,signal} from '@angular/core';
import {onValue,ref,type Database} from 'firebase/database';
import {ask,responsePath,type AudienceQuestion,type QuestionFloor} from './question-floor';

@Component({
  selector:'ooo-ask-question',
  template:`
    <section class="notice" aria-label="向老師提問">
      @if (saved(); as reply) {
        @if (!editing()) {
          <div class="actions">
            <strong role="status">{{ reply.none ? '已回覆沒有問題' : '已發問' }}</strong>
            <button type="button" class="button subtle" [disabled]="busy()" (click)="edit()">修改</button>
          </div>
          @if (reply.text) { <p class="activity-prompt">{{ reply.text }}</p> }
        }
      }
      @if (editing() || saved()===null) {
        <label>提問（選填）
          @if (prompt()) { <small class="activity-prompt">{{ prompt() }}</small> }
          <textarea #question rows="2" maxlength="1000" placeholder="想問老師什麼？" [disabled]="busy()"
            [value]="draft()" (input)="draft.set(question.value)"></textarea>
        </label>
        <div class="actions">
          <button type="button" class="button primary" [disabled]="busy() || !connected() || !draft().trim()" (click)="send(draft())">發問</button>
          <button type="button" class="button secondary" [disabled]="busy() || !connected()" (click)="send(null)">沒有問題</button>
        </div>
      }
      @if (error()) { <p role="alert" class="error">{{ error() }}</p> }
    </section>
  `,
  styles:`
    section {margin:0 0 1rem;border-inline-start:4px solid var(--accent)}
    label {display:grid;gap:.4rem;margin-bottom:.5rem}
    .activity-prompt {overflow-wrap:anywhere;margin:.25rem 0}
  `
})
export class AskQuestion {
  readonly database=input.required<Database>();
  readonly room=input.required<string>();
  readonly uid=input.required<string>();
  readonly target=input.required<QuestionFloor>();
  readonly prompt=input<string>();
  readonly connected=input.required<boolean>();
  readonly draft=signal('');
  readonly busy=signal(false);
  readonly editing=signal(false);
  readonly saved=signal<AudienceQuestion | null | undefined>(undefined);
  readonly error=signal('');
  private readonly path=computed(()=>responsePath(this.room(),this.target(),this.uid()));
  constructor() {
    effect(cleanup=>{
      const path=this.path();
      this.draft.set(''); this.error.set(''); this.editing.set(false); this.saved.set(undefined); this.busy.set(false);
      cleanup(onValue(ref(this.database(),path),snapshot=>this.saved.set(snapshot.val()),()=>this.error.set('無法讀取你的提問。')));
    });
  }
  edit() {
    this.draft.set(this.saved()?.text ?? '');
    this.editing.set(true);
  }
  async send(text:string|null) {
    if (this.busy() || !this.connected()) return;
    const path=this.path();
    this.busy.set(true);
    this.error.set('');
    try {
      await ask(this.database(),this.room(),this.target(),this.uid(),text);
      if (this.path()===path) this.editing.set(false);
    } catch {
      if (this.path()===path) this.error.set('提問未送出，請確認老師是否仍開放提問。');
    } finally {
      if (this.path()===path) this.busy.set(false);
    }
  }
}
