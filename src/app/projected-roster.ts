import {Component,computed,effect,ElementRef,input,signal,viewChild} from '@angular/core';
import type {Database} from 'firebase/database';
import {watchRoomSnapshot} from './rooms';
import {roster} from './roster';

const emptyRoster:ReturnType<typeof roster>={rows:[],hasScores:false,hasPoints:false,byQuiz:false,quizTitle:undefined};

@Component({
  selector:'ooo-projected-roster',
  template:`
    @let listData = data();
    <aside aria-label="學員名單" [class.dual]="listData.hasScores && listData.hasPoints">
      <header>
        <span>@if (!listData.hasScores && !listData.hasPoints) { 學員名單 } {{ listData.rows.length }} 人</span>
        @if (listData.hasScores) {
          <span class="column" [class.sorted]="!listData.byQuiz">一般<span>得分</span></span>
        }
        @if (listData.hasPoints) {
          <span class="column" [class.sorted]="listData.byQuiz" [attr.title]="listData.quizTitle">競答<span>積分</span></span>
        }
      </header>
      <ol #list>
        @for (row of visible(); track $index) {
          <li>
            <span>{{ page()*size()+$index+1 }}</span><b>{{ row.name }}</b>
            @if (listData.hasScores) { <strong class="column" [class.sorted]="!listData.byQuiz">{{ row.score ?? '—' }}</strong> }
            @if (listData.hasPoints) { <strong class="column" [class.sorted]="listData.byQuiz">{{ row.points ?? '—' }}</strong> }
          </li>
        } @empty { <li>{{ error() ? '名單讀取失敗' : '等候學員加入' }}</li> }
      </ol>
      @if (pages()>1) {
        <div class="projection-pages">
          <button type="button" aria-label="名單上一頁" [disabled]="page()===0" (click)="index.set(page()-1)">‹</button>
          <small>{{ page()+1 }} / {{ pages() }}</small>
          <button type="button" aria-label="名單下一頁" [disabled]="page()+1===pages()" (click)="index.set(page()+1)">›</button>
        </div>
      }
    </aside>
  `,
  styles:`
    :host{display:block;min-width:0;container-type:inline-size}
    aside{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) 40px;gap:6px;background:var(--quiet);
      padding:.75em;border-radius:12px;font-size:clamp(14px,min(1.4vw,2.6vh),25px)}
    header,li,.projection-pages{display:flex;align-items:center;gap:.45em}
    .projection-pages{justify-content:center}
    header{font-weight:700;color:var(--muted)}
    header>span:first-child{flex:1;font-weight:500;white-space:nowrap}
    .column{flex:0 0 4.5em;text-align:right;white-space:nowrap}
    .sorted{color:var(--accent)}
    .dual{font-size:clamp(12px,5.9cqw,22px);padding:.55em}
    .dual header,.dual li{gap:.3em}
    .dual header .sorted::before{content:'↓';font-size:.8em}
    small,li span{color:var(--muted)}
    li span{font-size:.8em;min-width:1.45em}
    ol{list-style:none;margin:0;padding:0;overflow:hidden}
    li{height:2.35em;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}
    b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}
    strong{font-weight:600}
    @container (max-width:215px){
      .dual{padding:.4em;font-size:12px}
      .dual header,.dual li{gap:.2em}
      .dual .column{flex-basis:4.1em}
      .dual header .sorted::before{content:none}
      .dual li span{display:none}
    }
    @container (max-width:175px){
      .dual header .column span{display:none}
      .dual .column{flex-basis:3.25em}
    }
    @media(max-width:760px){aside{font-size:12px;padding:.4em}.projection-pages button{width:28px}}
  `
})
export class ProjectedRoster {
  readonly database=input.required<Database>();
  readonly roomId=input.required<string>();
  readonly data=signal(emptyRoster);
  readonly error=signal(false);
  private readonly list=viewChild.required<ElementRef<HTMLOListElement>>('list');
  readonly size=signal(8);
  readonly index=signal(0);
  readonly pages=computed(()=>Math.max(1,Math.ceil(this.data().rows.length/this.size())));
  readonly page=computed(()=>Math.min(this.pages()-1,this.index()));
  readonly visible=computed(()=>this.data().rows.slice(this.page()*this.size(),(this.page()+1)*this.size()));
  constructor() {
    effect(cleanup=>{
      this.index.set(0);
      cleanup(watchRoomSnapshot(this.database(),this.roomId(),room=>{
        this.error.set(false);
        this.data.set(roster(room));
      },()=>{
        this.error.set(true);
        this.data.set(emptyRoster);
      }));
    });
    effect(cleanup=>{
      const el=this.list().nativeElement;
      const observer=new ResizeObserver(()=>{
        this.size.set(Math.max(1,Math.floor(el.clientHeight/(parseFloat(getComputedStyle(el).fontSize)*2.35))));
      });
      observer.observe(el);
      cleanup(()=>observer.disconnect());
    });
  }
}
