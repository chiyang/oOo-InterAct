import {Component, computed, input} from '@angular/core';
import {boardHeight, boardWidth, drawingRect} from './drawing-layer';
import {DrivePicture} from './drive-picture';

@Component({
  selector: 'ooo-drawing-preview',
  imports: [DrivePicture],
  template: `
    @if (rect(); as box) {
      <div class="drawing-stage">
        @if (background() && fields().length > 1) {
          <ooo-drive-picture css="drawing-background" [src]="background()" alt="繪圖底圖" />
        }
        <img class="drawing-ink" [alt]="alt()" [src]="fields()[0]" [style.left.%]="box.x * 100 / width"
          [style.top.%]="box.y * 100 / height" [style.width.%]="box.width * 100 / width"
          [style.height.%]="box.height * 100 / height">
      </div>
    }
  `,
  styles: ':host {display:block;width:min(100%,780px);margin-inline:auto}'
})
export class DrawingPreview {
  readonly background = input<string>();
  readonly fields = input.required<string[]>();
  readonly alt = input('繪圖作品');
  readonly rect = computed(() => drawingRect(this.fields()));
  readonly width = boardWidth;
  readonly height = boardHeight;
}
