import {Component, computed, effect, input, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {onValue, ref, type Database} from 'firebase/database';
import {adoptSuggestion, feedbackAddress, reviewFeedback, type FeedbackRecord} from './feedback-tasks';
import type {ScoreTarget} from './ai-queue';
import {errorText, isPermissionDenied} from './firebase';

@Component({
  selector:'ooo-personal-result',
  imports:[FormsModule],
  template:`
    @if (record(); as value) {
      @if (value.text) {
        <div class="comment">
          <small>{{ value.state==='delivered' ? '個人評語' : '評語草稿' }}</small>
          @if (edit(); as draft) {
            <textarea aria-label="編輯個人評語" rows="3" maxlength="4000" [(ngModel)]="draft.text"></textarea>
            <div class="actions">
              <button type="button" class="button secondary" [disabled]="busy() || !draft.text.trim()" (click)="apply('deliver')">儲存並更新結果</button>
              <button type="button" class="button subtle" (click)="edit.set(null)">取消</button>
              @if (value.state==='delivered') {
                <button type="button" class="button subtle" [disabled]="busy()" (click)="apply('withdraw')">從結果移除</button>
              } @else {
                <button type="button" class="button subtle" [disabled]="busy()" (click)="apply('discard')">捨棄草稿</button>
              }
            </div>
          } @else {
            <p>{{ value.text }}</p>
            <button type="button" class="button subtle" [disabled]="busy()" (click)="edit.set({rev:value.rev,text:value.text})">編輯評語</button>
          }
        </div>
      }
      @if (value.suggestion!==undefined && !value.adopted && !graded()) {
        <small>{{ value.basis }}</small>
        <button type="button" class="button secondary" [disabled]="busy()" (click)="apply('adopt')">採用建議分數 {{ value.suggestion }}</button>
      } @else if (value.basis && !value.text && !graded()) {
        <small>待教師處理　{{ value.basis }}</small>
      }
    }
    @if (error()) { <small class="error" role="alert">{{ error() }}</small> }
  `,
  styles:`
    :host:empty {display:none}
    :host {min-width:0;flex-basis:100%;text-align:left}
    .comment {padding-block:8px;overflow-wrap:anywhere}
    .comment p {white-space:pre-wrap;margin:4px 0;line-height:1.5}
    .comment small {font-weight:700;color:var(--accent)}
    .comment textarea {width:100%;min-width:0}
    button {font-size:.88rem}
  `
})
export class PersonalResult {
  readonly database=input.required<Database>();
  readonly target=input.required<ScoreTarget>();
  readonly uid=input.required<string>();
  readonly graded=input(false);
  readonly record=signal<FeedbackRecord|null>(null);
  readonly busy=signal(false);
  readonly error=signal('');
  readonly edit=signal<{rev:number;text:string}|null>(null);
  constructor() {
    const path=computed(()=>feedbackAddress(this.target(),'individual',this.uid()));
    effect(cleanup=>{
      this.record.set(null);
      this.edit.set(null);
      this.error.set('');
      cleanup(onValue(ref(this.database(),path()),snap=>this.record.set(snap.val()),()=>this.record.set(null)));
    });
  }
  async apply(action:'deliver'|'withdraw'|'discard'|'adopt') {
    const record=this.record(),draft=this.edit(),key=this.uid();
    if (this.busy() || !record) return;
    if (draft && draft.rev!==record.rev) { this.error.set('評語已變更，請取消編輯再試。');return; }
    this.busy.set(true);
    this.error.set('');
    try {
      if (action==='adopt') await adoptSuggestion(this.database(),this.target(),key,record);
      else await reviewFeedback(this.database(),this.target(),'individual',[{key,record,text:draft?.text ?? ''}],action);
      this.edit.set(null);
    } catch (e) {
      this.error.set(isPermissionDenied(e)?'成績或評語已變更，請重新確認。':errorText(e));
    } finally { this.busy.set(false); }
  }
}
