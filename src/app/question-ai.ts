import {Component, computed, effect, inject, input, signal, untracked} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {get, onValue, ref, type Database} from 'firebase/database';
import {taskPath, type ScoreTarget, type TaskInfo} from './ai-queue';
import {SCORE_STORE} from './ai-score-panel';
import {feedbackCapabilities} from './ai-assessment';
import type {Question} from './activity-content';
import {estimateFeedback} from './ai-feedback';
import {editResponses, feedbackAddress, planAssessment, reviewFeedback, type AssessmentAction, type FeedbackPlan, type FeedbackRecord} from './feedback-tasks';
import {errorText, isPermissionDenied} from './firebase';
import {geminiModels} from './gemini-connection';
import {DrivePicture} from './drive-picture';
import {DrawingPreview} from './drawing-preview';

@Component({
  selector:'ooo-question-ai',
  imports:[FormsModule, DrivePicture, DrawingPreview],
  templateUrl:'./question-ai.html',
  styles:`
    :host {display:contents}
    .confirm-retry {order:11;flex:1 0 100%;margin:0;padding-top:8px;border-top:1px solid var(--line)}
    .confirm-retry .status {margin-right:auto}
    .status {color:var(--muted);font-size:.86rem}
    .primary {min-height:38px;font-size:.92rem}
    details.review {padding-block:8px}
    summary {cursor:pointer;font-weight:600;color:var(--accent)}
    summary + * {margin-top:10px}
    .settings small {color:var(--muted)}
    .settings details {max-width:100%; min-width:0}
    .settings textarea {min-height:0}
    .review {order:12; flex:0 0 100%; min-width:0; display:grid; gap:10px; padding-top:10px; border-top:1px solid var(--line); color:var(--ink); text-align:left}
    section.review {border:1px solid var(--line);border-inline-start:4px solid var(--accent);border-radius:9px;background:var(--quiet);padding:10px 14px}
    .review header {display:flex; align-items:center; gap:6px 12px; flex-wrap:wrap}
    .review header strong {color:var(--accent)}
    .review header small {color:var(--muted)}
    .review header .button {margin-left:auto}
    .review p {white-space:pre-wrap; overflow-wrap:anywhere; margin:0; line-height:1.65; font-size:.96rem}
    .review textarea,.review select {width:100%; min-width:0; margin-top:4px; font:inherit; font-weight:400}
    .review label {display:grid;gap:4px;min-width:0}
    .settings {display:grid; gap:10px; min-width:0; background:var(--quiet); padding:12px; border-radius:10px}
    .ai-modal {width:min(580px,94vw); text-align:left}
    .ai-modal h2, .ai-modal p {margin:0}
    .ai-modal fieldset {border:0;margin:12px 0;padding:0;min-width:0;display:grid;gap:14px}
    .ai-modal label:not(.activity-check) {display:grid;gap:5px}
    .ai-modal select,.ai-modal textarea {width:100%;min-width:0}
    .ai-modal .actions {margin:0}
    .ai-modal .actions .button {margin:0}
    .settings summary {cursor:pointer}
    .settings small {line-height:1.5}
    .settings .activity-check {display:flex;align-items:center}
    .remove {margin-left:auto}
    .review > * {min-width:0}
    .review .actions {margin-block:0}
    .record {max-height:16rem; overflow:auto}
    .review.error {color:var(--danger)}
  `
})
export class QuestionAI {
  readonly database = input.required<Database>();
  readonly target = input.required<ScoreTarget>();
  readonly detail = input(false);
  readonly live = input(false);
  readonly visible = input(false);
  readonly reveal = input<boolean>();
  readonly references=input<Record<string,boolean>>();
  readonly source = input.required<Question>();
  readonly disabled = input(false);
  readonly ai = inject(SCORE_STORE).ai;
  readonly models = geminiModels;
  readonly model = signal(this.ai.model());
  readonly material = (value:unknown)=>JSON.stringify(value,null,2);
  readonly current = this.target;
  readonly address = computed(()=>feedbackAddress(this.current(),'class','all'));
  readonly sharedAddress = computed(()=>feedbackAddress(this.current(),'class','all',true));
  readonly draft = signal<FeedbackRecord|null>(null);
  readonly attached = signal('');
  readonly text = computed(()=>this.draft()?.text ?? this.attached());
  readonly linked = computed(()=>!!this.attached() && this.text()===this.attached());
  readonly capabilities = computed(()=>feedbackCapabilities(this.source()));
  readonly whole = signal(true);
  readonly personal = signal(false);
  readonly instructions = signal('');
  readonly choices = computed(()=>({
    classFeedback:this.whole(), individualFeedback:this.personal() && this.capabilities().individualFeedback,
    instructions:this.instructions()
  }));
  readonly selected = computed(()=>this.whole() || this.choices().individualFeedback || !!this.source().ai?.scoring);
  readonly info = signal<TaskInfo|null>(null);
  readonly working = computed(()=>{
    const t=this.ai.target();
    return this.ai.busy() && t && feedbackAddress(t,'class','all')===this.address();
  });
  readonly finished = computed(()=>this.info()?.state==='completed');
  readonly retryPrompt = signal<{key:string;label:string}|null>(null);
  readonly editing = signal<{text:string;rev:number}|null>(null);
  readonly error = signal('');
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly preview = signal<FeedbackPlan|null>(null);
  readonly extra = signal('');
  readonly parallel = signal(true);
  readonly estimate = computed(()=>{
    const entries=this.preview()?.entries ?? [];
    return entries.reduce((n,row)=>n+estimateFeedback(row.input,this.extra()).total,0);
  });
  readonly locked = computed(()=>this.disabled() || this.busy() || this.loading());
  readonly authorizing = signal(false);
  readonly canStart = computed(()=>!this.locked() && !this.ai.busy() && !this.ai.google.checking() &&
    !this.ai.google.authorizing() && !this.editing());
  readonly needsLogin = computed(()=>!this.ai.google.canReuse());
  readonly opened = signal(false);
  private dialog?: HTMLDialogElement;
  private version = 0;

  constructor() {
    effect(cleanup=>{
      const key=this.address(), db=this.database();
      const target=untracked(this.current);
      this.version++;
      this.dialog?.close();
      this.draft.set(null);
      this.attached.set('');
      this.info.set(null);
      this.retryPrompt.set(null);
      this.error.set('');
      this.preview.set(null);
      this.extra.set('');
      this.editing.set(null);
      this.busy.set(false);
      this.loading.set(false);
      cleanup(onValue(ref(db,taskPath(target,'assessment')+'/info'),snap=>{
        const task:TaskInfo|null=snap.val();
        this.info.set(task?.closedAt===target.closedAt ? task : null);
      },()=>this.info.set(null)));
      if (untracked(this.capabilities).classFeedback) {
        cleanup(onValue(ref(db,key),snapshot=>this.draft.set(snapshot.val()),()=>this.draft.set(null)));
        cleanup(onValue(ref(db,this.sharedAddress()),
          snapshot=>this.attached.set(snapshot.child('text').val() ?? ''),()=>this.attached.set('')));
      }
      cleanup(()=>{this.version++;});
    });
  }
  async open(dialog: HTMLDialogElement) {
    if (this.locked()) return;
    const current=this.current(), version=this.version, q=this.source();
    this.dialog=dialog;
    this.opened.set(true);
    this.error.set('');
    this.resetPreview();
    this.extra.set('');
    this.model.set(this.ai.model());
    this.whole.set(q.ai?.classFeedback ?? !q.ai?.individualFeedback);
    this.personal.set(!!q.ai?.individualFeedback);
    this.instructions.set(q.notes?.instructions ?? '');
    this.parallel.set(true);
    this.loading.set(true);
    dialog.showModal();
    try {
      const saved=(await get(ref(this.database(),taskPath(current,'assessment')+'/settings'))).val();
      if (this.version!==version || !dialog.open || saved?.closedAt!==current.closedAt) return;
      this.whole.set(!!saved.classFeedback);
      this.personal.set(!!saved.individualFeedback);
      this.instructions.set(saved.instructions ?? '');
      this.parallel.set(saved.parallel!==false);
      if (this.models.some(m=>m.name===saved.model)) this.model.set(saved.model);
    } catch (e) { if (version===this.version) this.fail(e); }
    finally { if (version===this.version) this.loading.set(false); }
  }
  resetPreview() {
    this.preview.set(null);
    this.retryPrompt.set(null);
    this.error.set('');
  }
  fail(reason:unknown) {
    this.error.set(isPermissionDenied(reason) ? '請確認 Firebase 規則與收題版本，或重新載入以取得最新點評。' : errorText(reason));
  }
  async prepare(action:AssessmentAction='resume') {
    if (this.loading()) return;
    const version=this.version, key=this.address();
    this.loading.set(true);
    this.error.set('');
    try {
      const plan=await planAssessment(this.database(),this.current(),{action,reveal:this.reveal(),references:this.references(),choices:this.choices()});
      if (version!==this.version || key!==this.address()) return;
      const previous=this.preview();
      for (const entry of plan.entries) {
        const edited=previous?.entries.find(e=>e.edited && e.key===entry.key && e.input.mode===entry.input.mode);
        if (edited && edited.prior?.rev===entry.prior?.rev) editResponses(entry,edited.input.responses);
      }
      if (!previous && !this.extra()) {
        const pending=plan.entries.find(e=>e.prior?.state==='pending' || e.prior?.state==='sending')?.prior;
        if (pending?.extra) this.extra.set(pending.extra);
      }
      this.preview.set(plan);
      return plan;
    } catch(e) { if (version===this.version) this.fail(e); }
    finally { if (version===this.version) this.loading.set(false); }
  }
  editAnswer(plan:FeedbackPlan,index:number,text:string) {
    editResponses(plan.entries[index],text);
    this.preview.set({...plan});
  }
  async generate(action:AssessmentAction='resume', confirmed?:string) {
    if (!this.canStart() || !this.selected() || !this.dialog?.open) return;
    const keyBefore=this.address(), version=this.version;
    if (this.needsLogin()) {
      this.authorizing.set(true);
      this.error.set('');
      try { await this.ai.google.authorizeForAssessment(); }
      catch (e) {
        if (version===this.version) this.fail(e);
        return;
      } finally { this.authorizing.set(false); }
      if (version!==this.version || keyBefore!==this.address() || !this.dialog?.open) return;
    }
    const plan=await this.prepare(action);
    if (!plan || !this.dialog?.open || feedbackAddress(plan.target,'class','all')!==this.address()) return;
    if (!this.canStart()) { this.error.set('目前無法開始點評，請確認連線與執行中的任務。'); return; }
    this.retryPrompt.set(null);
    if (!plan.entries.length) {
      this.error.set('沒有需要補做的點評或評分。');
      return;
    }
    if (action==='resume' && plan.unknown) {
      // Re-read on confirmation. A changed set of attempts needs fresh consent.
      const key=JSON.stringify([this.address(),...plan.entries.map(e=>[e.input.mode,e.key,e.receivedAt,e.prior?.rev,e.retryTask])]);
      if (confirmed!==key) {
        const onlyClass=plan.entries.every(entry=>entry.input.mode==='class');
        const last=this.ai.target();
        if (last && feedbackAddress(last,'class','all')===this.address()) {
          this.ai.error.set('');
          this.ai.status.set('');
        }
        this.retryPrompt.set({key,label:onlyClass ? '補做全班點評' : '補做未完成項目'});
        return;
      }
    }
    if (this.needsLogin()) {
      this.error.set('請在本題授權 Google 後繼續。');
      return;
    }
    this.preview.set(null);
    this.dialog.close();
    await this.ai.start({plan,model:this.model(),extra:this.extra(),parallel:this.parallel(),
      withResults:true,publish:this.live() && action==='resume',
      presentPast:!this.live() && action==='resume'});

  }
  async apply(action:'deliver'|'discard') {
    const record=this.draft(), edit=this.editing(), version=this.version;
    if (!record || this.locked() || this.working()) return;
    if (edit && edit.rev!==record.rev) {
      this.error.set('點評已在其他視窗更新。請先取消編輯並核對最新版本。');
      return;
    }
    const restore=action==='discard' && !!this.attached() && record.state==='draft';
    const text=restore ? this.attached() : edit?.text ?? this.text();
    this.busy.set(true);
    this.error.set('');
    try {
      await reviewFeedback(this.database(),this.current(),'class',[{key:'all',record,text}],restore?'deliver':action);
      if (version!==this.version) return;
      this.preview.set(null);
      this.editing.set(null);
    } catch(e) { if (version===this.version) this.fail(e); }
    finally { if (version===this.version) this.busy.set(false); }
  }
}
