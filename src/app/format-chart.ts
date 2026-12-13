import {DrivePicture} from './drive-picture';
import {Component,computed,input} from '@angular/core';
import {PercentPipe} from '@angular/common';
import {optionColor} from './option-colors';
import type {FormatSummary} from './format-summary';
import type {PublicQuestion} from './activity-content';

@Component({
  selector: 'ooo-format-chart',
  templateUrl: './format-summary.html',
  imports: [DrivePicture, PercentPipe]
})
export class FormatChart {
  readonly question = input.required<PublicQuestion>();
  readonly total = input.required<number>();
  readonly summary = input.required<string>();
  readonly data = computed<FormatSummary | null>(() => {
    try { return JSON.parse(this.summary()); } catch { return null; }
  });
  readonly peak = computed(() => Math.max(1,...(this.data()?.points ?? this.data()?.rows ?? []).map(row => row.count)));
  readonly color = (i:number) => optionColor(this.question(),'i'+i) ?? 'var(--accent)';
  readonly segments = computed(() => {
    const rows = this.data()?.rows ?? [];
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    if (!total || !['scale', 'allocation'].includes(this.question().kind)) return [];
    // Anchor the middle category (or the boundary between two halves) at the center.
    const middle = Math.floor(rows.length / 2);
    const left = rows.slice(0, middle).reduce((sum, row) => sum + row.count, 0) +
      (rows.length % 2 ? rows[middle].count / 2 : 0);
    const range = this.question().kind === 'scale' ? Math.max(left, total - left) * 2 : total;
    let offset = this.question().kind === 'scale' ? range / 2 - left : 0;
    return rows.map(row => {
      const start = offset;
      offset += row.count;
      return {label: row.label, start: 100 * start / range, width: 100 * row.count / range};
    });
  });
}
