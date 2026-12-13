import {Component,computed,effect,input,signal} from '@angular/core';
import type {Database} from 'firebase/database';
import {setResultReference,type PublishedActivity} from './activity-session';
import {errorText} from './firebase';

// Keep an unpublished selection local until the teacher presents the result.
// In a form the reference belongs to a single subquestion.
export class ReferenceChoices {
  private readonly pending=signal<Record<string,Record<string,boolean>>>({});
  forRound(id:string,closedAt:number) {
    return this.pending()[id+'/'+closedAt];
  }
  change(id:string,closedAt:number,question:string,value:boolean|undefined) {
    const key=id+'/'+closedAt;
    this.pending.update(old=>{
      const values={...old[key]};
      if (value===undefined) delete values[question];
      else values[question]=value;
      return {...old,[key]:values};
    });
  }
}

@Component({
  selector:'ooo-reference-toggle',
  template:`
    <label class="activity-check">
      <input type="checkbox" #control [checked]="checked()" [disabled]="disabled() || saving()" (change)="change(control)">含參考答案
    </label>
    @if(error()) { <small class="error" role="alert">{{ error() }}</small> }
  `,
  styles:':host {display:contents}'
})
export class ReferenceToggle {
  readonly choices=input.required<ReferenceChoices>();
  readonly database=input.required<Database>();
  readonly room=input.required<string>();
  readonly id=input.required<string>();
  readonly activity=input.required<PublishedActivity>();
  readonly question=input.required<string>();
  readonly initial=input(false);
  readonly showing=input.required<boolean>();
  readonly disabled=input.required<boolean>();
  readonly error=signal('');
  readonly saving=signal(false);
  readonly checked=computed(()=>{
    const q=this.question(), round=this.activity(), saved=round.form ? round.formResult?.questions[q] : round.result;
    const choice=this.choices().forRound(this.id(),round.closedAt!)?.[q];
    return !this.showing() && choice!==undefined ? choice : saved ? !!saved.reference : this.initial();
  });
  constructor() {
    effect(()=>{
      const id=this.id(),at=this.activity().closedAt!,q=this.question(),choices=this.choices();
      if (this.showing() && choices.forRound(id,at)?.[q]!==undefined) choices.change(id,at,q,undefined);
    });
  }
  async change(control:HTMLInputElement) {
    const id=this.id(),at=this.activity().closedAt!,question=this.question();
    this.error.set('');
    if (!this.showing()) return this.choices().change(id,at,question,control.checked);
    this.saving.set(true);
    try { await setResultReference(this.database(),this.room(),id,question,at,control.checked); }
    catch(e) { control.checked=this.checked(); this.error.set(errorText(e)); }
    finally { this.saving.set(false); }
  }
}
