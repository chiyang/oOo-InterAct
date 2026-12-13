import {Component,input,signal} from '@angular/core';
import type {Database} from 'firebase/database';
import {replaceRoomDisplay} from './activity-session';
import {errorText} from './firebase';
import type {AnalysisLink} from './analysis-link';
import type {AnalysisSlide} from './analysis-slides';

@Component({
  selector:'ooo-analysis-toggle',
  template:`
    <button type="button" class="button" [class.primary]="link().active()" [class.secondary]="!link().active()"
      [disabled]="!link().active() && (disabled() || link().preparing())"
      [attr.aria-pressed]="link().active()" (click)="toggle()">
      {{ link().active() ? '停止投影分析' : '投影分析' }}
    </button>
    @if (error()) { <span class="error" role="alert">{{ error() }}</span> }
  `,
  styles:':host{display:contents} button{min-inline-size:calc(6em + 34px);white-space:nowrap}'
})
export class AnalysisToggle {
  readonly link=input.required<AnalysisLink>();
  readonly database=input.required<Database>();
  readonly room=input.required<string>();
  readonly disabled=input(false);
  readonly error=signal('');

  async toggle() {
    this.error.set('');
    const link=this.link(), db=this.database(), room=this.room();
    if (link.active()) return link.stop();
    if (this.disabled()) return;
    try {
      await link.present(()=>replaceRoomDisplay(db,room));
    } catch(e) {
      if (room===this.room() && db===this.database()) this.error.set(errorText(e));
    }
  }
}

@Component({
  selector:'ooo-analysis-controls',
  template:`
    @if (link().frame(); as frame) {
      @if (frame.total>1) {
        <div class="projection-pages" role="group" aria-label="分析投影分頁">
          <button type="button" aria-label="分析上一頁" [disabled]="!frame.index" (click)="link().turn(-1)">‹</button>
          <span>{{ frame.index+1 }} / {{ frame.total }}</span>
          <button type="button" aria-label="分析下一頁" [disabled]="frame.index+1>=frame.total" (click)="link().turn(1)">›</button>
        </div>
      }
    }
  `,
  styles:':host{display:contents}'
})
export class AnalysisControls {
  readonly link=input.required<AnalysisLink>();
}

@Component({
  selector:'ooo-analysis-display',
  template:`
    @let page=slide();
    <section class="analysis-screen" aria-label="活動結果分析投影">
      <header>
        <p class="eyebrow">{{ page.scope }}</p>
        <h2>{{ page.title }}</h2>
      </header>
      <div class="totals">
        @for (metric of page.metrics; track metric.label) {
          <article><span>{{ metric.label }}</span><strong>{{ metric.value }}</strong></article>
        }
      </div>
      <div class="panels">
        @for (panel of page.panels; track $index) {
          <section>
            <h3>{{ panel.title }}</h3>
            @if (panel.columns) {
              <div class="row heat"><span></span>
                <div class="cells">@for (c of panel.columns; track c) { <span>{{ c }}</span> }</div>
              </div>
            }
            @for (bar of panel.bars; track $index) {
              <div class="row" [class.heat]="bar.cells">
                <span>{{ bar.label }}</span>
                @if (bar.cells; as cells) {
                  <div class="cells">
                    @for (c of cells; track $index) { <b [class]="c">{{ symbols[c] }}</b> }
                  </div>
                } @else {
                  <div class="track"><i [style.width.%]="bar.fraction*100"></i></div>
                  <strong>{{ bar.value }}</strong>
                }
              </div>
            } @empty { <p>尚無資料</p> }
          </section>
        }
      </div>
      @if (page.panels[0]?.bars?.[0]?.cells) {
        <small>✓ 答對　◐ 部分正確　× 答錯　● 已回覆　— 未答　· 截止後加入</small>
      }
    </section>
  `,
  styles:`
    :host {display:block;min-width:0}
    .analysis-screen {display:grid;gap:1.8vh;min-width:0;font-size:clamp(14px,min(1.55vw,2.5vh),30px);padding-top:1vh}
    h2,h3,p {margin:0;line-height:1.3}
    h2 {font-size:1.75em;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
    h3 {font-size:1.12em;margin-bottom:1vh}
    .eyebrow {color:var(--accent);font-size:.8em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    header,.panels>section,.totals>article {min-width:0}
    .totals,.panels {display:grid;gap:1.4vw;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}
    .totals>article {padding:1.5vh 1vw;background:var(--quiet);border-radius:12px;display:grid;gap:.4vh}
    .totals strong {font-size:1.65em;color:var(--accent);line-height:1.2;font-variant-numeric:tabular-nums}
    .totals span,small {color:var(--muted);font-size:.84em}
    .panels>section {border:1px solid var(--line);border-radius:12px;padding:1.6vh 1.3vw}
    .row {display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) minmax(4.5em,auto);align-items:center;gap:.8vw;min-height:4.8vh;font-variant-numeric:tabular-nums}
    .row>span {white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .row strong {text-align:right;white-space:nowrap}
    .track {background:var(--quiet);border-radius:1em;overflow:hidden;height:.62em}
    i {display:block;background:var(--accent);height:100%;border-radius:inherit;transition:width .25s}
    .row.heat {grid-template-columns:5em 1fr}
    .row.heat:has(.cells>:only-child) {grid-template-columns:minmax(0,1fr) 3em}
    .cells {display:grid;grid-auto-columns:minmax(0,1fr);grid-auto-flow:column;gap:3px;text-align:center}
    .cells span {font-size:.72em}
    .cells b {background:var(--quiet);border-radius:4px}
    .cells .correct {background:#c9e8da;color:#164f3e}
    .cells .partial {background:#ffedb8;color:#6d4400}
    .cells .wrong {background:#f5d4c4;color:#78311b}
    .cells .answered {background:#d6e6f2;color:#244862}
    @media(max-aspect-ratio:1/1) {
      .panels {grid-auto-flow:row}
      .row {min-height:3.1vh}
      .totals strong {font-size:1.2em}
      .analysis-screen {gap:1vh}
    }
  `
})
export class AnalysisDisplay {
  readonly slide=input.required<AnalysisSlide>();
  readonly symbols={correct:'✓',partial:'◐',wrong:'×',answered:'●',missing:'—',ineligible:'·'};
}
