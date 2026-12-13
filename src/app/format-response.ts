import {StudentQuestion} from './student-question';
import {DrivePicture} from './drive-picture';
import {Component, computed, linkedSignal, input, output} from '@angular/core';
import type {PublicQuestion} from './activity-content';
import {coord, decodeFields, hotspotPolygons, imagePoint, isMultiple, sequence, splitSelection} from './question-formats';
import {DrawingAnswer} from './drawing-answer';
import {optionColor} from './option-colors';

export function shuffled<T>(items: T[], random: boolean) {
  if (random) {
    for (let i = items.length-1; i > 0; i--) {
      const j = Math.floor(Math.random()*(i+1));
      [items[i],items[j]] = [items[j],items[i]];
    }
  }
  return items;
}

@Component({
  selector: 'ooo-format-response',
  imports: [DrivePicture, DrawingAnswer, StudentQuestion],
  templateUrl: './format-response.html'
})
export class FormatResponse {
  readonly question = input.required<PublicQuestion>();
  readonly value = input('');
  readonly projected = input(false);
  readonly hotspotKey = input<string>();
  readonly regions = computed(() => hotspotPolygons(this.hotspotKey()));
  readonly live = input<{counts:number[];total:number}>();
  readonly percent = (n: number, total: number) => total ? Math.round(n*1000/total)/10 : 0;
  readonly changed = output<string>();
  readonly fields = linkedSignal(() => decodeFields(this.value()));
  readonly coord = coord;
  readonly color = (index: number) => optionColor(this.question(),'i'+index);
  readonly split = splitSelection;
  readonly multiple = computed(() => isMultiple(this.question()));
  readonly order = linkedSignal({
    source: () => this.question().spec!,
    computation: (spec, previous): string[] => {
      const ids = sequence(spec.items?.length ?? 0);
      if (!spec.shuffle || this.projected()) return ids;
      if (this.question().allowNewOptions && previous) {
        const order = previous.value as string[];
        return [...order.filter(id => ids.includes(id)), ...ids.filter(id => !order.includes(id))];
      }
      return shuffled(ids, true);
    }
  });
  readonly sorted = computed(() => this.fields().length ? this.fields() : this.order());
  readonly allocated = computed(() => this.fields().reduce((sum,val) => sum + Number(val),0));
  readonly tokens = computed(() => (this.fields()[0] ?? this.question().spec?.starter ?? '').split(/(\b(?:if|else|for|in|while|def|class|function|let|const|var|return|from|import|as|try|except|print|int|void|select|where|group|order|by|join|true|false|null)\b)/gi));
  dragIndex = -1;
  initialWords = "";
  ngOnInit() { this.initialWords = this.fields().join("、"); }

  emit(values: string[]) {
    this.fields.set(values);
    this.changed.emit(values.some(v => v.trim()) ? JSON.stringify(values) : '');
  }

  update(i: number, value: string) {
    const q = this.question();
    const length = ['matrix','matching','classify','allocation','fill','annotate'].includes(q.kind) ? q.spec!.items!.length : 1;
    const values = Array.from({length},(_,index) => this.fields()[index] ?? '');
    values[i] = value;
    this.emit(values);
  }

  toggle(i: number, id: string) {
    if (!this.multiple()) return this.update(i,id);
    const values = new Set(splitSelection(this.fields()[i]));
    if (values.has(id)) values.delete(id);
    else values.add(id);
    this.update(i,[...values].sort((a,b) => Number(a)-Number(b)).join(','));
  }

  move(from: number, to: number) {
    const order = [...this.sorted()];
    if (from < 0 || from >= order.length || to < 0 || to >= order.length) return;
    order.splice(to,0,order.splice(from,1)[0]);
    this.emit(order);
  }

  locate(event: MouseEvent) {
    if (this.projected()) return;
    const limit = this.question().spec!.limit!;
    const current = limit === 1 ? [] : this.fields();
    if (current.length < limit) this.emit([...current,imagePoint(event)]);
  }

  words(text: string) {
    this.emit(text.split(/[,，、\n]/).map(s => s.trim()).filter(Boolean));
  }

  indent(event: Event, area: HTMLTextAreaElement) {
    if ((event as KeyboardEvent).shiftKey) return;
    event.preventDefault();
    area.setRangeText('    ',area.selectionStart,area.selectionEnd,'end');
    this.update(0,area.value);
  }
}
