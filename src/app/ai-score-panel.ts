import {Component, inject, InjectionToken, input} from '@angular/core';
import type {TeacherAI} from './teacher-ai';

export const SCORE_STORE = new InjectionToken<{
  ai: TeacherAI;
  driveAccount(): string | undefined;
  login(): Promise<void>;
}>('Teacher scoring');

@Component({
  selector:'ooo-google-authorization',
  template:`
    <section class="actions" aria-label="Google 授權">
      <strong>Google 授權</strong>
      <span [class.ready]="store.driveAccount()">Drive {{ store.driveAccount() ? '已連線' : '未連線' }}</span>
      <span [class.ready]="google.ready()">Gemini {{ google.checking() ? '檢查中…' : google.ready() ? '專案已驗證' : '尚未驗證' }}</span>
      <button type="button" class="button secondary" (click)="store.login()"
        [disabled]="disabled() || store.ai.busy() || google.checking() || google.authorizing()">
        {{ store.driveAccount() && google.ready() ? '重新授權' : '授權 Drive 與 Gemini' }}
      </button>
      @if (google.driveIssue()) { <small role="alert">{{ google.driveIssue() }}</small> }
      @if (google.issue()) { <small role="alert">{{ google.issue() }}</small> }
    </section>
  `,
  styles:`
    :host {display:block}
    section {padding:9px 0;font-size:.9rem;gap:8px 16px}
    span {color:var(--muted)}
    span.ready {color:var(--ink)}
    span.ready::before {content:'✓ ';color:var(--accent);font-weight:bold}
    .button {font-size:.88rem;padding:5px 10px;min-height:36px;margin-left:auto}
    small {flex:0 0 100%;color:var(--accent)}
  `
})
export class GoogleAuthorization {
  readonly store = inject(SCORE_STORE);
  readonly google = this.store.ai.google;
  readonly disabled = input(false);
}

@Component({
  selector:'ooo-score-status',
  template:`
    @if (store.ai.error()) {
      <p role="alert" class="notice error">{{ store.ai.error() }}</p>
    } @else if (store.ai.status()) {
      <div role="status" class="actions notice">
        <span>{{ store.ai.title() }} · {{ store.ai.status() }}</span>
        @if (store.ai.counts(); as counts) { <span>{{ counts.done }} / {{ counts.total }} 項</span> }
        @if (store.ai.busy()) {
          <button type="button" class="button secondary" (click)="store.ai.cancel()">{{ store.ai.action() }}</button>
        }
      </div>
    }
  `
})
export class ScoreStatus {
  readonly store = inject(SCORE_STORE);
}
