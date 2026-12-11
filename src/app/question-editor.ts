import {Component, effect, input, output, signal, untracked} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {
  activityKinds, activityLabels, cleanQuestion, maxImageBytes, optionKeys, ratingMaximum, ratingOptions, ratingScales,
  type ActivityKind, type Question, type RatingDisplay, type RatingMaximum
} from './activity-content';

@Component({
  selector: 'class-pulse-question-editor',
  imports: [FormsModule],
  templateUrl: './question-editor.html'
})
export class QuestionEditorComponent {
  readonly question = input<Question>();
  readonly questionId = input('');
  readonly busy = input(false);
  readonly saved = output<Question>();
  readonly cancelled = output<void>();
  readonly kinds = activityKinds;
  readonly labels = activityLabels;
  readonly optionKeys = optionKeys;
  readonly ratingScales = ratingScales;
  readonly image = signal('');
  readonly error = signal('');
  readonly readingImage = signal(false);
  private imageLoad = 0;
  kind: ActivityKind = 'poll';
  prompt = '';
  seconds = 0;
  points = 1;
  correct = '';
  options = ['', ''];
  maximumRating: RatingMaximum = 5;
  ratingDisplay: RatingDisplay = 'numbers';

  constructor() {
    effect(() => {
      this.questionId();
      ++this.imageLoad;
      this.readingImage.set(false);
      const question = untracked(this.question);
      this.kind = question?.kind ?? 'poll';
      this.prompt = question?.prompt ?? '';
      this.seconds = question?.seconds ?? 0;
      this.points = question?.points ?? 1;
      this.correct = question?.correct ?? '';
      this.options = question?.options && question.kind !== 'rating' ? Object.values(question.options) : ['', ''];
      this.maximumRating = question?.kind === 'rating' ? ratingMaximum(question) : 5;
      this.ratingDisplay = question?.ratingDisplay ?? 'numbers';
      this.image.set(question?.image ?? '');
      this.error.set('');
    });
  }

  removeOption(index: number): void {
    const answer = optionKeys.indexOf(this.correct);
    if (answer === index) this.correct = '';
    else if (answer > index) this.correct = optionKeys[answer - 1];
    this.options.splice(index, 1);
  }

  async loadImage(element: HTMLInputElement): Promise<void> {
    const file = element.files?.[0];
    element.value = '';
    if (!file) return;
    this.error.set('');
    if (file.size > maxImageBytes || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      this.error.set('請選擇 96 KB 以下的 PNG、JPEG 或 WebP。');
      return;
    }
    this.readingImage.set(true);
    const load = ++this.imageLoad;
    try {
      const image = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      if (load === this.imageLoad) this.image.set(image);
    } catch {
      if (load === this.imageLoad) this.error.set('無法讀取圖片。');
    } finally {
      if (load === this.imageLoad) this.readingImage.set(false);
    }
  }

  submit(): void {
    this.error.set('');
    try {
      this.saved.emit(cleanQuestion({
        kind: this.kind,
        prompt: this.prompt,
        seconds: this.seconds,
        options: this.kind === 'rating' ? ratingOptions(this.maximumRating)
          : Object.fromEntries(this.options.map((value, index) => [optionKeys[index], value])),
        ratingDisplay: this.ratingDisplay,
        points: this.points,
        correct: this.correct,
        image: this.image()
      }));
    } catch (reason) {
      this.error.set((reason as Error).message);
    }
  }
}
