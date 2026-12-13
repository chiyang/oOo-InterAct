import {DrawingPreview} from './drawing-preview';
import {Component, input} from '@angular/core';
import type {PublicQuestion} from './activity-content';
import {showcaseLetters, type ShowcaseScores, type ShowcaseComments} from './answer-showcase';
import {FormatResponse} from './format-response';
import {answerText, decodeFields} from './question-formats';

@Component({
  selector: 'ooo-answer-gallery',
  imports: [DrawingPreview, FormatResponse],
  template: `
    @let q = question();
    <section class="answer-gallery" aria-label="學員回答展示">
      <p class="eyebrow">學員回答展示 · {{ values().length }} 份</p>
      <h2 class="activity-prompt"><ng-content />{{ q.prompt }}</h2>
      <div class="gallery-grid">
        @for (value of values(); track $index; let i = $index) {
          <article>
            <h3>{{ q.kind === 'drawing' ? '作品' : '回答' }} {{ letters[i] }} @if (names()?.[i]; as name) { · <bdi>{{ name }}</bdi> } @if (scores()?.[i] != null) { · {{ scores()![i] }} 分 }</h3>
            @if (q.kind === 'drawing') {
              <ooo-drawing-preview [fields]="decode(value)" [background]="q.image" alt="學員繪圖" />
            } @else if (q.kind === 'code') {
              <pre class="source-code">{{ text(q, value) }}</pre>
            } @else {
              @if (q.kind === 'hotspot' || q.kind === 'annotate') {
                <ooo-format-response [question]="q" [projected]="true" [value]="value" />
              }
              @if (q.kind !== 'hotspot') { <p class="activity-prompt">{{ text(q, value) }}</p> }
            }
            @if (comments()?.[i]; as text) {
              <section class="showcase-comment" aria-label="AI 評語">
                <strong>AI 評語</strong>
                @for (line of paragraphs(text); track $index) { <p>{{ line }}</p> }
              </section>
            }
          </article>
        }
      </div>
    </section>
  `
})
export class AnswerGallery {
  readonly letters = showcaseLetters;
  readonly question = input.required<PublicQuestion>();
  readonly values = input.required<string[]>();
  readonly names = input<string[]>();
  readonly scores = input<ShowcaseScores>();
  readonly comments = input<ShowcaseComments>();
  readonly paragraphs = (text: string) => text.split(/\n\s*\n/);
  readonly decode = decodeFields;
  readonly text = answerText;
}
