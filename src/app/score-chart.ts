import {Component, computed, input} from '@angular/core';
import {DecimalPipe} from '@angular/common';
import {scoreChart, type ScoreDistribution} from './score-distribution';

@Component({
  selector:'ooo-score-chart',
  imports:[DecimalPipe],
  template:`
    @let summary = chart();
    <section aria-label="分數分布" class="distribution">
      <header>
        <strong>分數分布</strong>
        <span>已評 {{ summary.graded }} / {{ total() }} 份</span>
        @if (summary.average !== null) {
          <span>平均 <strong>{{ summary.average | number:'1.0-2' }}</strong> / {{ summary.maximum }} 分</span>
        } @else {
          <span>等待評分</span>
        }
      </header>
      <div class="bars" [class.wide]="summary.grouped" [class.decimal]="scores().scoreStep" role="list" aria-label="各分數人數">
        @for (bar of summary.bars; track bar.range) {
          <div class="column" role="listitem" [attr.aria-label]="bar.range+' 分，'+bar.count+' 人'">
            <div class="track">
              <b>{{ bar.count || '' }}</b>
              <span [style.--bar]="bar.count / summary.peak * 82 + '%'" [style.height.%]="bar.count / summary.peak * 82"></span>
            </div>
            <small>{{ bar.range }}</small>
          </div>
        }
      </div>
    </section>
  `,
  styles:`
    :host {display:block; min-width:0; container-type:inline-size; margin-block:12px}
    .distribution {color:var(--ink); background:var(--quiet); border-radius:14px; padding:14px 16px}
    header {display:flex;align-items:baseline;gap:5px 18px;flex-wrap:wrap}
    header strong {color:var(--accent);font-size:1.16em}
    header span:last-child {margin-left:auto}
    .bars {display:flex; margin:10px 0 0;gap:clamp(1px,1cqw,14px)}
    .column {min-width:0;flex:1;text-align:center;font-variant-numeric:tabular-nums}
    .track {height:clamp(130px,23cqw,285px);display:flex;flex-direction:column;justify-content:flex-end;align-items:center;border-bottom:1px solid var(--line)}
    .track b {font-size:clamp(12px,2.5cqw,30px); line-height:1.3; color:var(--accent)}
    .track span {width:76%;max-width:90px;border-radius:6px 6px 0 0;background:var(--accent);transition:height .45s ease-out}
    small {display:block;margin-top:6px;font-size:clamp(11px,2cqw,24px)}
    @container (max-width:460px) {
      .distribution {padding:10px 6px}
      header {gap:4px 12px;padding-inline:4px}
      header span:last-child {margin-left:0}
      small {overflow-wrap:normal;line-height:1.1}
      .wide small {writing-mode:vertical-rl; margin-inline:auto}
    }
    @container (max-width:700px) {
      .decimal.wide {display:grid; gap:5px}
      .decimal.wide .column {display:flex; align-items:center; gap:8px}
      .decimal.wide small {order:-1; width:6em; flex:none; text-align:right; margin:0; writing-mode:horizontal-tb; font-size:.84em}
      .decimal.wide .track {flex:1; flex-direction:row-reverse; align-items:center; height:1.15em; border-bottom:none; border-left:1px solid var(--line)}
      .decimal.wide .track span {width:var(--bar); max-width:none; height:78% !important; border-radius:0 5px 5px 0; transition-property:width}
      .decimal.wide .track b {margin-left:5px; font-size:.84em}
    }
    @media (prefers-reduced-motion:reduce) {.track span {transition:none}}
  `
})
export class ScoreChart {
  readonly scores=input.required<ScoreDistribution>();
  readonly total=input.required<number>();
  readonly chart=computed(()=>scoreChart(this.scores()));
}
