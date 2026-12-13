import {Component, computed, input, linkedSignal, output} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {proposalKinds} from './proposal';

@Component({
  selector:'ooo-student-question',
  imports:[FormsModule],
  styles:[`
    :host {display:grid;gap:.75rem}
    .pick {display:flex;align-items:center;gap:.5rem}
    .pick input[type=text] {min-width:0;flex:1}
    .pick .activity-check {flex-shrink:0}
  `],
  template:`
    @let a = data();
    <label>題型
      <select [ngModel]="a[0]" [ngModelOptions]="{standalone:true}" (ngModelChange)="switchType($event)">
        @for (type of types; track type[0]) { <option [value]="type[0]">{{ type[1] }}</option> }
      </select>
    </label>
    <label>我的題目<textarea rows="3" maxlength="1000" [value]="a[1]" (input)="set(1,$any($event.target).value)"></textarea></label>
    @if (a[0]==='single' || a[0]==='multi' || a[0]==='binary') {
      <small>勾選正解（選填）</small>
      @for (v of options(); track $index; let i=$index) {
        <div class="pick">
          <label class="activity-check">
            <input type="checkbox" [checked]="a[2].split(',').includes(''+(i+1))" (change)="toggle(''+(i+1))">
            {{ a[0]==='binary' ? v : i+1 }}
          </label>
          @if (a[0]!=='binary') {
            <input type="text" maxlength="180" [attr.aria-label]="'選項 '+(i+1)" [value]="v" (input)="set(i+4,$any($event.target).value)">
            @if (a.length>6) {
              <button type="button" class="button subtle" (click)="remove(i)" [attr.aria-label]="'移除選項 '+(i+1)">移除</button>
            }
          }
        </div>
      }
      @if (a[0]!=='binary' && a.length<12) {
        <button class="button secondary" type="button" (click)="set(a.length,'')">新增選項</button>
      }
    } @else if (a[0]==='essay') {
      <label>參考答案（選填）<textarea rows="3" maxlength="1000" [value]="a[2]" (input)="set(2,$any($event.target).value)"></textarea></label>
    } @else {
      <label>正解（選填）<input [maxLength]="a[0]==='short' ? 300 : 1000" [value]="a[2]" (input)="set(2,$any($event.target).value)"></label>
    }
    <label>答案解析（選填）<textarea rows="2" maxlength="2000" [value]="a[3]" (input)="set(3,$any($event.target).value)"></textarea></label>
  `
})
export class StudentQuestion {
  readonly fields = input.required<string[]>();
  readonly changed = output<string[]>();
  readonly types = Object.entries(proposalKinds);
  readonly data = linkedSignal(()=>this.fields().length ? this.fields() : ['single','','','','','']);
  readonly options = computed(()=>this.data()[0]==='binary' ? ['正確','錯誤'] : this.data().slice(4));

  private emit(fields:string[]) {
    this.data.set(fields);
    this.changed.emit(fields);
  }

  switchType(type:string) {
    const a = this.data(), items = a.slice(4);
    const choices = ['single','multi'].includes(type);
    this.emit([type,a[1],'',a[3],...(choices ? (items.length ? items : ['','']) : [])]);
  }

  set(i:number,value:string) {
    const a = [...this.data()];
    a[i] = value;
    this.emit(a);
  }

  toggle(id:string) {
    const [kind,,key] = this.data();
    const keys = new Set(key.split(',').filter(Boolean));
    if (keys.has(id)) keys.delete(id);
    else {
      if (kind==='single' || kind==='binary') keys.clear();
      keys.add(id);
    }
    this.set(2,[...keys].sort().join(','));
  }

  remove(index:number) {
    const a = [...this.data()];
    a.splice(index+4,1);
    a[2] = a[2].split(',').filter(v=>v && +v!==index+1).map(v=>+v>index+1 ? +v-1 : v).join(',');
    this.emit(a);
  }
}
