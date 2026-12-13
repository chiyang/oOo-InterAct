import type {SavedAnswer, SharedAnswer} from './ai-answer';
import type {FloorResponses} from './question-floor';
import {Component, computed, effect, input, output, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {get, ref, type Database} from 'firebase/database';
import {bankPath, type PublicQuestion, type Question, type QuestionSet} from './activity-content';
import {repliesToQuestion, watchReplies, type ActivityResponses} from './activity-session';
import {errorText} from './firebase';
import {proposalQuestion, proposalText} from './proposal';
import {bankCategories, collectQuestions} from './question-bank';
import {decodeFields} from './question-formats';
import type {DisplayMember} from './rooms';

@Component({
  selector:'ooo-submitted-questions',
  imports:[FormsModule],
  styles:[`
    :host {display:block;flex:1 0 100%;min-width:0;color:var(--ink)}
    .submissions {margin-left:clamp(0px,2vw,24px);padding:.7rem;border-left:4px solid var(--accent);
      border-radius:8px;background:var(--quiet);display:grid;gap:.5rem}
    .entry,header {display:flex;gap:.5rem;align-items:center;justify-content:space-between;flex-wrap:wrap}
    .entry {padding:.5rem .75rem;background:var(--paper);border-radius:8px}
    details,.prompt {flex:1 1 15rem;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
    small {color:var(--muted)}
    p {margin:.5rem 0;white-space:pre-wrap}
    .past-answer {flex-basis:100%}
    form {display:grid;gap:.9rem}
  `],
  template:`
    <section class="submissions">
      <header>
        @let heading = title() || (isProposal() ? '出題' : '提問');
        @if (items().length) {
          <button type="button" class="question-toggle" [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())">
            <strong>{{ heading }} · {{ items().length }} 題</strong>
          </button>
        } @else {
          <strong>{{ heading }} · 0 題</strong>
        }
        @if (noQuestions()) { <small>{{ noQuestions() }} 人沒有問題</small> }
        @if (items().length) {
          <button type="button" class="button secondary" [disabled]="busy()" (click)="open(dialog)">整組收錄</button>
        }
      </header>
      @for (item of expanded() ? items() : []; track item.uid; let n=$index) {
        <div class="entry">
          @if (item.text) {
            <details>
              <summary>{{ n+1 }}. {{ item.question.prompt }}　<small>{{ item.name }}</small></summary>
              <p>{{ item.text }}</p>
            </details>
          } @else {
            <div class="prompt">{{ n+1 }}. {{ item.question.prompt }}　<small>{{ item.name }}</small></div>
          }
          @let saved = answers().get(item.question.prompt);
          @let visible = display()?.question===questionId() && display()?.round===round() && display()?.prompt===item.question.prompt;
          <div class="actions">
            @if (!isProposal() && allowPublish()) {
              <button type="button" class="button secondary" [disabled]="busy() || publishDisabled()"
                (click)="publish.emit(item.question.prompt)">讓全班回答</button>
              @if (!visible) {
                <button type="button" class="button secondary" [disabled]="busy() || aiDisabled() || (!saved && aiBusy())"
                  (click)="answer.emit(saved ?? item.question.prompt)">{{ saved ? '公布 AI 回答' : '讓 AI 回答' }}</button>
              }
            }
            <button type="button" class="button subtle" [disabled]="busy()" (click)="open(dialog,item.question)">收錄此題</button>
          </div>
          @if (saved && !visible) {
            <details class="past-answer"><summary>AI 回答</summary><p>{{ saved.text }}</p></details>
          }
        </div>
      }
      @if (message()) { <small role="status">{{ message() }}</small> }
      @if (error() && !dialog.open) { <p class="error" role="alert">{{ error() }}</p> }
    </section>
    <dialog #dialog class="activity-dialog" aria-label="收錄學員題目">
      <form (ngSubmit)="save(dialog)">
        <h2>收錄學員題目 · {{ selected.length }} 題</h2>
        <label>題庫分類
          <select name="category" [(ngModel)]="category">
            @for (c of categories; track c.id) { <option [value]="c.id">{{ c.name }}</option> }
            <option value="">＋ 新增分類</option>
          </select>
        </label>
        @if (!category) {
          <label>新分類名稱<input name="categoryName" [(ngModel)]="categoryName" maxlength="100" required></label>
        }
        <label>題組
          <select name="group" [(ngModel)]="group">
            <option value="">只加入題庫</option>
            <option value="new">＋ 新增題組</option>
            @for (g of groups; track g.id) { <option [value]="g.id">{{ g.name }}</option> }
          </select>
        </label>
        @if (group==='new') {
          <label>新題組名稱<input name="groupName" [(ngModel)]="groupName" maxlength="100" required></label>
          @if (selected.length>60) { <small>每 60 題分成一組。</small> }
        }
        @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
        <div class="actions">
          <button type="submit" class="button primary" [disabled]="busy() || (!category && !categoryName.trim()) || (group==='new' && !groupName.trim())">確認收錄</button>
          <button type="button" class="button subtle" [disabled]="busy()" (click)="dialog.close()">取消</button>
        </div>
      </form>
    </dialog>
  `
})
export class SubmittedQuestions {
  readonly database = input.required<Database>();
  readonly room = input.required<string>();
  readonly round = input.required<string>();
  readonly questionId = input.required<string>();
  readonly question = input.required<PublicQuestion>();
  readonly members = input.required<DisplayMember[]>();
  readonly title = input('');
  readonly allowPublish=input(false);
  readonly publishDisabled=input(false);
  readonly publish=output<string>();
  readonly aiDisabled=input(false);
  readonly aiBusy=input(false);
  readonly answer=output<string|SavedAnswer>();
  readonly display=input<SharedAnswer|null>(null);
  readonly history=input<SavedAnswer[]>([]);
  readonly closedAt=input<number>();
  readonly answers=computed(()=>new Map(this.history()
    .filter(item=>item.round===this.round() && item.question===this.questionId() && item.closedAt===this.closedAt())
    .map(item=>[item.prompt,item])));
  readonly followUps=input<FloorResponses>();
  readonly isProposal=computed(()=>!this.followUps() && this.question().kind==='author');
  readonly noQuestions=computed(()=>Object.values(this.followUps() ?? {}).filter(q=>q.none).length);
  readonly expanded = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly responses = signal<ActivityResponses>({});
  readonly items = computed(()=>{
    const names = new Map(this.members().map(m=>[m.uid,m.label]));
    const floor=this.followUps();
    const replies = floor ? {} : repliesToQuestion(this.responses(),this.questionId(),this.question());
    if (!this.isProposal()) {
      const entries:FloorResponses=floor ?? Object.fromEntries(Object.entries(replies).map(([id,r])=>[id,{text:r.value,receivedAt:r.receivedAt}]));
      return Object.entries(entries).sort(([,a],[,b])=>a.receivedAt-b.receivedAt).flatMap(([uid,r])=>{
        const prompt=r.text?.trim();
        const question:Question={kind:'qa',prompt:prompt ?? '',seconds:0};
        return prompt ? [{uid,name:names.get(uid) ?? '學員',question,text:''}] : [];
      });
    }
    return Object.entries(replies).sort(([,a],[,b])=>a.receivedAt-b.receivedAt).map(([uid,reply])=>{
      const fields = decodeFields(reply.value);
      return {uid,name:names.get(uid) ?? '學員',question:proposalQuestion(fields),text:proposalText(fields)};
    });
  });
  selected:Question[] = [];
  categories:{id:string;name:string}[] = [];
  groups:{id:string;name:string}[] = [];
  category = '';
  categoryName = '';
  group = '';
  groupName = '';

  constructor() {
    effect(cleanup=>{
      if (this.followUps()) return;
      this.responses.set({});
      cleanup(watchReplies(this.database(),this.room(),this.round(),value=>this.responses.set(value),
        reason=>this.error.set(errorText(reason))));
    });
  }

  async open(dialog:HTMLDialogElement, one?:Question) {
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    this.selected = one ? [one] : this.items().map(item=>item.question);
    try {
      const [categories,sets] = await Promise.all([bankCategories(this.database()),get(ref(this.database(),bankPath+'/sets'))]);
      this.categories = categories;
      this.groups = Object.entries<QuestionSet>(sets.val() ?? {}).map(([id,{name}])=>({id,name}));
      this.category = this.categories.find(c=>c.id===this.category)?.id ?? this.categories[0]?.id ?? '';
      this.categoryName = this.isProposal() ? '出題' : '提問';
      this.group = one ? '' : 'new';
      this.groupName = this.question().prompt.slice(0,100);
      dialog.showModal();
    } catch (e) { this.error.set(errorText(e)); }
    finally { this.busy.set(false); }
  }

  async save(dialog:HTMLDialogElement) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const id = this.category || this.categories.find(c=>c.name===this.categoryName.trim())?.id;
      const result = await collectQuestions(this.database(),this.selected,id ? {id} : {name:this.categoryName},
        !this.group ? undefined : this.group==='new' ? {name:this.groupName} : {id:this.group});
      this.message.set('已收錄 '+result.count+' 題，題庫新增 '+result.added+' 題。'+(result.groups ? '已加入題組。' : ''));
      dialog.close();
    } catch (e) { this.error.set(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
