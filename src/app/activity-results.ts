import {ScoreChart} from './score-chart';
import {DrivePicture} from './drive-picture';
import {FormatChart} from './format-chart';
import {hotspotPolygons, keyText, referenceText, validRegions} from './question-formats';
import {optionColor} from './option-colors';
import {Component, computed, effect, ElementRef, input, signal, viewChild} from '@angular/core';
import {DecimalPipe} from '@angular/common';
import {displayOptions, optionLabel, ratingMaximum, ratingUnit, type PublicQuestion} from './activity-content';
import type {ActivityResult} from './activity-session';

type Plotly = typeof import('plotly.js-basic-dist-min').default;
type ResultRow = {id: string; label: string; count: number; unit: string; correct: boolean; percent: number};

const chartText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

@Component({
  selector: 'class-pulse-activity-results',
  imports: [ScoreChart, DrivePicture, DecimalPipe, FormatChart],
  template: `
    <figure class="activity-results">
      <figcaption>
        @if (averageRating() !== null) {
          <strong class="rating-average">平均 {{ averageRating() | number:'1.0-2' }} / {{ maximumRating() }} {{ ratingUnit(question()) }}</strong><span aria-hidden="true"> · </span>
        }
        {{ result().total }} 份{{ question().kind === 'checkin' ? '簽到' : '回覆' }}
      </figcaption>
      @if (result().correct; as correct) {
        <div class="result-key"><strong>正確答案</strong><span>{{ question().spec ? keyText(question(),correct) : optionLabel(question(),correct) }}</span></div>
      }
      @if (result().reference; as reference) {
        <div class="result-key reference"><strong>參考答案</strong><span>{{ referenceText(question(),reference) }}</span></div>
      }
      @if (regions().length) {
        <div class="image-map readonly">
          <ooo-drive-picture [src]="question().image" [alt]="result().correct ? '正解區域' : '參考區域'" />
          <svg viewBox="0 0 100 100" preserveAspectRatio="none">
            @for (region of regions(); track $index) { <polygon [attr.points]="region" /> }
          </svg>
        </div>
      }
      @if (result().scoreDistribution; as scores) {
        <ooo-score-chart [scores]="scores" [total]="result().total" />
      }
      @if (result().summary; as summary) {
        <ooo-format-chart [question]="question()" [summary]="summary" [total]="result().total" />
      } @else if (!result().scoreDistribution) {
      <div #plot class="result-plot" [hidden]="plotFailed()" role="img" aria-label="作答結果直立柱狀圖"></div>
      <details class="result-data" [open]="plotFailed()">
        <summary>數據明細</summary>
        <table>
          <thead><tr><th scope="col">項目</th><th scope="col">數量</th><th scope="col">比例</th></tr></thead>
          <tbody>
            @for (row of rows(); track row.id) {
              <tr><th scope="row">{{ row.label }} @if (row.correct) { <span class="result-correct">正解</span> }</th>
                <td>{{ row.count }} {{ row.unit }}</td><td>{{ row.percent }}%</td></tr>
            }
          </tbody>
        </table>
      </details>
      }
    </figure>
  `
})
export class ActivityResultsComponent {
  readonly keyText = keyText;
  readonly optionLabel = optionLabel;
  readonly referenceText = referenceText;
  readonly regions = computed(() => {
    const q=this.question();
    const {correct,reference}=this.result();
    if (q.kind!=='hotspot') return [];
    return hotspotPolygons(correct || (reference && validRegions(reference,q.spec?.limit ?? 1) ? reference : undefined));
  });
  readonly question = input.required<PublicQuestion>();
  readonly result = input.required<ActivityResult>();
  readonly plotFailed = signal(false);
  private readonly plot = viewChild<ElementRef<HTMLDivElement>>('plot');
  private readonly width = signal(0);
  private readonly projectedHeight = signal(0);
  private readonly inView = signal(false);
  private readonly theme = signal(0);
  private library?: Plotly;
  private drawing = Promise.resolve();

  readonly maximumRating = computed(() => ratingMaximum(this.question()));
  readonly ratingUnit = ratingUnit;
  readonly averageRating = computed(() => {
    const question = this.question();
    const result = this.result();
    if (question.kind !== 'rating' || !result.total) return null;
    const points = Object.entries(question.options ?? {}).reduce((sum, [id, score]) =>
      sum + Number(score) * (result.counts?.[id] ?? 0), 0);
    return points / result.total;
  });

  readonly rows = computed<ResultRow[]>(() => {
    const question = this.question();
    const result = this.result();
    const audience = Math.max(result.total, result.audience ?? 0);
    const unit = question.kind === 'poll' ? '票' : '人';
    const rows = question.options
      ? displayOptions(question).map(([id, label]) => ({id, label, count: result.counts?.[id] ?? 0, unit, correct: result.correct === id}))
      : [{id: 'answered', label: question.kind === 'checkin' ? '已簽到' : '已回覆', count: result.total, unit, correct: false}];
    if (audience > result.total) {
      rows.push({id: 'unanswered', label: question.kind === 'checkin' ? '未簽到' : '未作答', count: audience - result.total, unit: '人', correct: false});
    }
    return rows.map(row => ({...row, percent: audience ? Math.round(row.count * 1000 / audience) / 10 : 0}));
  });

  constructor() {
    effect(onCleanup => {
      const element = this.plot()?.nativeElement;
      if (!element) return;
      const projected = !!element.closest('.projected-activity');
      const size = new ResizeObserver(([entry]) => {
        this.width.set(Math.floor(entry.contentRect.width));
        if (projected) this.projectedHeight.set(Math.floor(entry.contentRect.height));
      });
      size.observe(element);
      const visibility = new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting) {
          this.inView.set(true);
          visibility.disconnect();
        }
      }, {rootMargin: '100px'});
      visibility.observe(element);
      const appearance = new MutationObserver(() => this.theme.update(value => value + 1));
      appearance.observe(document.documentElement, {attributeFilter: ['data-theme']});
      onCleanup(() => {
        size.disconnect();
        visibility.disconnect();
        appearance.disconnect();
        void this.drawing.then(() => this.library?.purge(element));
      });
    });
    effect(onCleanup => {
      const element = this.plot()?.nativeElement;
      const width = this.width(), height = this.projectedHeight();
      const rows = this.rows();
      this.theme();
      if (!element || !width || !this.inView()) return;
      let stale = false;
      onCleanup(() => { stale = true; });
      this.drawing = this.drawing.then(async () => {
        if (stale) return;
        const plotly = this.library ??= (await import('plotly.js-basic-dist-min')).default;
        if (stale || !element.isConnected) return;
        await this.draw(plotly, element, rows, width, height);
      }).catch(() => {
        if (!stale && element.isConnected) this.plotFailed.set(true);
      });
    });
  }

  private async draw(plotly: Plotly, element: HTMLDivElement, rows: ResultRow[], width: number, height: number): Promise<void> {
    const style = getComputedStyle(element);
    const cap = Math.max(3, Math.min(26, Math.floor((width - 56) / rows.length / (element.closest('.projected-activity') ? 17 : 11))));
    const peak = Math.max(1, ...rows.map(row => row.count));
    const tickLabels = rows.map(row => {
      const characters = Array.from(row.label);
      const label = characters.length > cap ? characters.slice(0, cap - 1).join('') + '…' : row.label;
      return chartText(label) + (row.correct ? ' ✓' : '');
    });
    const keys = rows.map(row => row.id);
    const ink = style.getPropertyValue('--ink').trim();
    const line = style.getPropertyValue('--line').trim();
    const accent = style.getPropertyValue('--accent').trim();
    const muted = style.getPropertyValue('--muted').trim();
    const projected = !!element.closest('.projected-activity');
    await plotly.react(element, [{
      type: 'bar', orientation: 'v', x: keys, y: rows.map(row => row.count),
      marker: {color: rows.map(row => row.id === 'unanswered' ? muted : optionColor(this.question(), row.id) ?? accent), line: {color: 'rgba(0,0,0,.18)', width: 1}},
      text: rows.map(row => projected ? row.count + ' ' + row.unit : String(row.count)), textposition: 'outside', cliponaxis: false,
      customdata: rows.map(row => [chartText(row.label) + (row.correct ? '（正解）' : ''), row.unit, row.percent + '%']),
      hovertemplate: '%{customdata[0]}<br>%{y} %{customdata[1]}（%{customdata[2]}）<extra></extra>'
    }], {
      width, height: height || (width < 430 ? 252 : 288), margin: {l: 45, r: 12, t: 18, b: 52},
      font: {family: style.fontFamily, color: ink, size: width < 430 ? 11 : projected ? 18 : 13},
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', showlegend: false, bargap: .32,
      xaxis: {type: 'category', tickmode: 'array', tickvals: keys, ticktext: tickLabels, tickangle: 0, showline: true, linecolor: muted, fixedrange: true},
      yaxis: {title: {text: '人數', standoff: 6}, range: [0, peak * 1.23], dtick: Math.ceil(peak / 5), tickformat: ',d',
        showgrid: true, gridcolor: line, showline: true, linecolor: muted, fixedrange: true}
    }, {displayModeBar: false, displaylogo: false});
  }
}
