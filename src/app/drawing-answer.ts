import {boardHeight, boardWidth, captureInk, drawingRect} from './drawing-layer';
import {DrivePicture} from './drive-picture';
import {Component, ElementRef, input, output, viewChild, AfterViewInit} from '@angular/core';

@Component({
  selector: 'ooo-drawing',
  imports: [DrivePicture],
  template: `
    <div class="drawing-tools actions">
      <select #tool (change)="label = ''" aria-label="繪圖工具">
        @for (name of tools; track name) { <option>{{ name }}</option> }
      </select>
      <input #color type="color" aria-label="畫筆顏色" value="#264f86">
      @if (tool.value === '文字') { <input #text aria-label="文字內容" maxlength="80" (input)="label = text.value"> }
      <button type="button" class="button subtle" [disabled]="!undo.length" (click)="restore(undo,redo)">復原</button>
      <button type="button" class="button subtle" [disabled]="!redo.length" (click)="restore(redo,undo)">重做</button>
      <button type="button" class="button subtle" (click)="clear()">清除</button>
    </div>
    <div class="drawing-stage">
      @if (image()) {
        <ooo-drive-picture [src]="image()" css="drawing-background" alt="繪圖底圖" (loaded)="ready = true" (failed)="ready = false" />
      }
      <canvas #board [width]="width" [height]="height" aria-label="作答畫布" [style.pointer-events]="image() && !ready ? 'none' : 'auto'"
        (pointerdown)="start($event,tool.value,color.value)" (pointermove)="move($event)"
        (pointerup)="end($event)" (pointercancel)="end($event)"></canvas>
    </div>
    @if (error) { <p role="alert" class="notice error">{{ error }}</p> }
  `,
  styles: `
    canvas { position:absolute; inset:0; width:100%; height:100%; display:block; touch-action:none; cursor:crosshair; }
    .drawing-tools :is(select,input) { width:auto; max-width:100%; }
    .drawing-tools input[type=color] { width:44px; padding:2px; }
    .drawing-tools { margin-bottom:.5rem; }
  `
})
export class DrawingAnswer implements AfterViewInit {
  readonly board = viewChild.required<ElementRef<HTMLCanvasElement>>('board');
  readonly image = input<string>();
  readonly width = boardWidth;
  readonly height = boardHeight;
  ready = false;
  readonly initial = input.required<string[]>();
  readonly answer = output<string[]>();
  readonly tools = ['畫筆','直線','箭頭','矩形','圓形','文字','橡皮擦'];
  readonly undo: string[][] = [];
  readonly redo: string[][] = [];
  private ctx!: CanvasRenderingContext2D;
  private pointer?: number;
  private original?: ImageData;
  private tool = '';
  private origin = [0,0];
  private saved: string[] = [];
  label = '';
  error = '';
  private loading = false;

  ngAfterViewInit() {
    this.ctx = this.board().nativeElement.getContext('2d', {willReadFrequently: true})!;
    this.paint(this.initial());
  }

  private paint(data: string[]) {
    this.saved = data;
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0,0,boardWidth,boardHeight);
    const rect = drawingRect(data);
    if (!rect) return;
    const img = new Image();
    this.loading = true;
    img.onload = () => {
      ctx.drawImage(img, rect.x,rect.y,rect.width,rect.height);
      this.loading = false;
    };
    img.onerror = () => { this.loading = false; this.error = '無法還原筆跡。'; };
    img.src = data[0];
  }

  private point(e: PointerEvent) {
    const box = this.ctx.canvas.getBoundingClientRect();
    return [(e.clientX-box.left)*boardWidth/box.width,(e.clientY-box.top)*boardHeight/box.height];
  }

  start(e: PointerEvent, tool: string, color: string) {
    if (this.loading || this.pointer !== undefined) return;
    this.pointer = e.pointerId;
    const c = this.ctx;
    c.canvas.setPointerCapture(e.pointerId);
    this.original = c.getImageData(0,0,boardWidth,boardHeight);
    this.origin = this.point(e);
    this.tool = tool;
    c.globalCompositeOperation = tool === '橡皮擦' ? 'destination-out' : 'source-over';
    c.lineWidth = tool === '橡皮擦' ? 36 : 6;
    c.lineCap = 'round';
    c.strokeStyle = tool === '橡皮擦' ? '#ffffff' : color;
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(this.origin[0],this.origin[1]);
  }

  move(e: PointerEvent) {
    if (this.pointer !== e.pointerId) return;
    const c = this.ctx;
    const [x,y] = this.point(e);
    const [a,b] = this.origin;
    if (this.tool === '畫筆' || this.tool === '橡皮擦') {
      c.lineTo(x,y);
      c.stroke();
      c.beginPath();
      c.moveTo(x,y);
      return;
    }
    c.putImageData(this.original!,0,0);
    c.beginPath();
    if (this.tool === '文字') {
      c.font = '42px sans-serif';
      c.fillText(this.label,x,y);
    } else if (this.tool === '矩形') c.rect(a,b,x-a,y-b);
    else if (this.tool === '圓形') c.ellipse((a+x)/2,(b+y)/2,Math.abs(x-a)/2,Math.abs(y-b)/2,0,0,2*Math.PI);
    else {
      c.moveTo(a,b);
      c.lineTo(x,y);
      if (this.tool === '箭頭') {
        for (const offset of [-.45,.45]) {
          const angle = Math.atan2(y-b,x-a)+offset;
          c.moveTo(x,y);
          c.lineTo(x-27*Math.cos(angle),y-27*Math.sin(angle));
        }
      }
    }
    c.stroke();
  }

  end(e: PointerEvent) {
    if (this.pointer !== e.pointerId) return;
    this.move(e);
    this.pointer = undefined;
    this.original = undefined;
    this.undo.push(this.saved);
    if (this.undo.length > 16) this.undo.shift();
    this.redo.length = 0;
    try {
      this.saved = captureInk(this.ctx);
      this.emit();
    } catch (error) {
      this.error = (error as Error).message;
      this.answer.emit([]);
    }
  }

  clear() {
    if (this.loading || this.pointer !== undefined) return;
    this.undo.push(this.saved);
    this.redo.length = 0;
    this.paint([]);
    this.emit();
  }

  restore(from: string[][], to: string[][]) {
    if (this.loading || this.pointer !== undefined || !from.length) return;
    to.push(this.saved);
    this.paint(from.pop()!);
    this.emit();
  }

  private emit() {
    this.error = '';
    this.answer.emit(this.saved);
  }
}
