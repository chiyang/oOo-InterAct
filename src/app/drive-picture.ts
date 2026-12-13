import {Component, computed, input, linkedSignal, output} from '@angular/core';
import {imageSources, isQuestionImage} from './question-image';

@Component({
  selector: 'ooo-drive-picture',
  styles: ':host {display:contents} .missing-image {display:block; font-size:.9rem; padding:.45rem}',
  template: `
    @if (sources()[attempt()]; as url) {
      <img [class]="css()" [src]="url" [alt]="alt()" referrerpolicy="no-referrer" decoding="async"
        (load)="loaded.emit()" (error)="next()">
    } @else {
      <span class="missing-image" (click)="$event.stopPropagation()">
        無法載入圖片，請確認已登入有權限的 Google 帳號。
        @if (link(); as original) {
          <a [href]="original" target="_blank" rel="noopener noreferrer">在 Drive 開啟</a>
          <button type="button" class="button subtle" (click)="attempt.set(0)">重試</button>
        }
      </span>
    }
  `
})
export class DrivePicture {
  readonly src = input.required<string | undefined>();
  readonly alt = input('題目圖片');
  readonly css = input('');
  readonly width = input(2560);
  readonly loaded = output<void>();
  readonly failed = output<void>();
  readonly link = computed(() => isQuestionImage(this.src() ?? '') ? this.src() : undefined);
  readonly sources = computed(() => imageSources(this.src() ?? '', this.width()));
  readonly attempt = linkedSignal({source: this.sources, computation: () => 0});

  next() {
    this.attempt.update(n => n+1);
    if (!this.sources()[this.attempt()]) this.failed.emit();
  }
}
