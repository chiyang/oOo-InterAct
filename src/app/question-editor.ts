import {answerChoices, answerFields, editAnswer, matchChoice} from './question-answer';
import {DrivePicture} from './drive-picture';
import {ImagePicker} from './image-picker';
import {isInlineImage} from './question-image';
import {FormatResponse} from './format-response';
import {teachingInstructions, assessmentCapabilities, type AssessmentOptions} from './ai-assessment';
import {multiScoringLabels, multiScoringMode, keyText, autoKinds, coord, hotspotPolygons, imagePoint, isFormat, lines, listKinds, tableKinds, type FormatSpec, type TeachingNotes} from './question-formats';
import {automaticColor, optionColor} from './option-colors';
import {precisionLabel, scoreSteps, type ScoreStep} from './score-precision';
import {Component, computed, effect, input, output, signal, untracked} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {
  activityKindFor, cleanQuestion, optionKeys, questionType, questionTypeLabels, ratingMaximum, ratingOptions, ratingScales,
  type QuestionType, type Question, type RatingDisplay, type RatingMaximum
} from './activity-content';

@Component({
  selector: 'class-pulse-question-editor',
  imports: [DrivePicture, ImagePicker, FormsModule, FormatResponse],
  templateUrl: './question-editor.html'
})
export class QuestionEditorComponent {
  readonly question = input<Question>();
  readonly materials = input<string[]>([]);
  readonly otherMaterials = computed(()=>this.materials().filter(text=>text!==this.question()?.material));
  readonly quizOnly = input(false);
  readonly questionId = input('');
  readonly inRoom = input(false);
  readonly readOnly = input(false);
  readonly busy = input(false);
  readonly saved = output<Question>();
  readonly cancelled = output<void>();
  readonly formats = isFormat;
  readonly listKinds = listKinds;
  readonly tableKinds = tableKinds;
  readonly autoKinds = autoKinds;
  readonly lines = lines;
  readonly coord = coord;
  readonly hotspotPolygons = hotspotPolygons;
  readonly groups: {name: string; kinds: QuestionType[]}[] = [
    {name: '選擇', kinds: ['single','multi','binary','picture']},
    {name: '文字與數值', kinds: ['short','essay','fill','numeric','cloud']},
    {name: '量表與調查', kinds: ['rating','scale','matrix','allocation']},
    {name: '關係與邏輯', kinds: ['order','matching','classify']},
    {name: '圖像與空間', kinds: ['hotspot','annotate','drawing']},
    {name: '程式設計', kinds: ['code']},
    {name: '課堂活動', kinds: ['checkin','qa','author']}
  ];
  readonly availableGroups = computed(() => this.quizOnly() ? this.groups.slice(0,1) : this.groups);
  readonly multiModes = Object.entries(multiScoringLabels);
  items = '';
  columns = '';
  key = '';
  custom?: string;
  get choices() { return answerChoices(this.kind,this.options); }
  get useCustom() { return this.mode!=='auto' && this.custom!==undefined; }
  get answerLabel() { return this.mode==='auto' ? '標準答案' : '參考答案（選填）'; }
  get hasReference() { return this.mode!=='auto' && !!(this.custom ?? this.key).trim(); }
  chooseAnswer(value:string) {
    if (value==='custom') { this.key=''; this.region=[]; this.custom=''; }
    else { this.key=value; this.custom=undefined; }
  }
  get previewRegion() {
    const q=this.preview();
    return q?.kind==='hotspot' && !this.useCustom ? q.correct ?? q.notes?.reference : undefined;
  }
  material = '';
  copyMaterial(select:HTMLSelectElement) {
    if (select.value) this.material=select.value;
    select.selectedIndex=0;
  }
  reason: Question['reason'];
  confidence: Question['confidence'];
  otherOption = '';
  allowNewOptions = false;
  spec: FormatSpec = {version: 1};
  notes: TeachingNotes = {};
  shareReference = true;
  ai: AssessmentOptions = {};
  get activityKind() {
    return activityKindFor(this.kind, this.mode === 'auto');
  }
  get supportsAIScore() {
    return !this.quizOnly() && assessmentCapabilities(this.activityKind, !!this.reason, false).scoring;
  }
  get capabilities() {
    return assessmentCapabilities(this.activityKind, !!this.reason, this.mode === 'auto');
  }
  changeScoring(mode: string) {
    this.error.set('');
    if (mode === 'ai' && this.mode === 'none') this.points = 10;
    if (mode==='auto' && this.custom) {
      const match=matchChoice(this.kind,this.options,this.custom);
      if (match) this.chooseAnswer(match);
    }
    this.mode = mode;
    this.ai.directScore = mode === 'ai';
    this.ai.scoring = mode === 'ai';
  }
  mode = 'none';
  region: string[] = [];
  pictureUrls: string[] = [];
  weights = '';
  circle = false;
  private aspect = 1;
  readonly noteFields: [keyof TeachingNotes,string][] = [
    ['objective','學習目標'], ['explanation','答案解析'],
    ['rubric','評分規準'], ['misconceptions','常見迷思']
  ];


  changeKind(kind: QuestionType) {
    this.kind = kind;
    this.ai = {};
    this.otherOption = '';
    this.allowNewOptions = false;
    this.weights = '';
    this.circle = false;
    this.items = kind === 'scale' ? '非常不同意\n不同意\n普通\n同意\n非常同意' : '';
    this.columns = this.key = '';
    this.custom=undefined;
    this.shareReference=true;
    this.mode = this.quizOnly() ? 'auto' : 'none';
    this.colorMode = 'auto';
    this.colors = {};
    this.spec = {version: 1, shuffle: kind === 'order'};
    if (kind === 'multi' || kind === 'picture') this.spec.multiScoring = 'proportional';
    if (kind === 'picture' && this.quizOnly()) this.spec.multiple = true;
    this.error.set('');
    this.region = [];
    this.pictureUrls = [];
  }

  mark(event: MouseEvent) {
    if (this.readOnly() || this.busy()) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.aspect = rect.width / rect.height;
    const position = imagePoint(event);
    if (this.kind === 'annotate') (this.spec.anchors ??= []).push(position);
    else this.region.push(position);
  }

  finishRegion() {
    if (this.circle) {
      const [[x,y],[u,v]] = this.region.map(coord);
      const radius = Math.hypot(u-x,(v-y)/this.aspect);
      const pct = (n:number) => Math.max(0,Math.min(100,n)).toFixed(3);
      const polygon = Array.from({length:40},(_,i) => {
        const angle = 2*Math.PI*i/40;
        return pct(x+radius*Math.cos(angle))+','+pct(y+this.aspect*radius*Math.sin(angle));
      });
      this.region = [...new Set(polygon)];
    }
    this.key = [...lines(this.key), this.region.join(' ')].join('\n');
    this.region = [];
  }
  readonly labels = questionTypeLabels;
  readonly optionKeys = optionKeys;
  readonly ratingScales = ratingScales;
  readonly image = signal('');
  readonly error = signal('');
  kind: QuestionType = 'single';
  prompt = '';
  seconds = 0;
  points = 1;
  readonly scoreSteps = scoreSteps;
  readonly precisionLabel = precisionLabel;
  scoreStep: ScoreStep = 0.1;
  options = ['', ''];
  colorMode: 'auto' | 'theme' | 'manual' = 'auto';
  colors: Partial<Record<string, string>> = {};
  readonly automaticColor = automaticColor;

  get colorKeys(): string[] {
    if (isFormat(this.kind)) return (this.kind === 'binary' ? ['1','2'] : lines(this.items)).map((_,i) => 'i'+i);
    return this.kind === 'rating' ? Object.keys(ratingOptions(this.maximumRating)) : optionKeys.slice(0, this.options.length);
  }
  maximumRating: RatingMaximum = 5;
  ratingDisplay: RatingDisplay = 'numbers';

  constructor() {
    effect(() => {
      this.questionId();
      // A draft published from another tab must switch back to its saved values.
      const question = this.readOnly() ? this.question() : untracked(this.question);
      this.changeKind(question ? questionType(question.kind) : 'single');
      if (question?.spec) {
        this.spec = structuredClone(question.spec);
        if (this.kind === 'multi' || this.kind === 'picture') {
          this.spec.multiScoring = question.correct ? multiScoringMode(question.spec) : 'proportional';
        }
      }
      if (question?.shuffle) this.spec.shuffle = true;
      this.weights = this.spec.weights?.join(',') ?? '';
      this.items = this.spec.items?.join('\n') ?? this.items;
      this.columns = (this.spec.labels ?? this.spec.columns)?.join('\n') ?? '';
      this.otherOption = question?.otherOption ?? '';
      this.allowNewOptions = !!question?.allowNewOptions;
      this.pictureUrls = question?.optionImages ? optionKeys.map(key => question.optionImages?.[key] ?? '') : [...(this.spec.media ?? [])];
      const answer=editAnswer(question);
      this.notes=answer.notes;
      this.key=answer.key;
      this.custom=answer.custom;
      // Existing references were entered as private teaching notes.
      this.shareReference = !question?.notes?.reference || !!question.shareReference;
      this.ai = {...question?.ai};
      this.material = question?.material ?? '';
      this.confidence = question?.confidence;
      this.reason = question?.reason;
      this.mode = this.quizOnly() || question?.kind === 'quiz' || question?.correct ? 'auto'
        : question?.ai?.directScore ? 'ai' : question?.manualPoints ? 'manual' : 'none';
      this.prompt = question?.prompt ?? '';
      this.seconds = question?.seconds ?? 0;
      this.points = question?.points ?? question?.manualPoints ?? 1;
      this.scoreStep = question?.manualPoints ? question.scoreStep ?? 1 : 0.1;
      this.options = question?.options && question.kind !== 'rating' ? Object.values(question.options) : ['', ''];
      const colors = question?.optionColors;
      this.colorMode = colors === 'theme' ? 'theme' : colors ? 'manual' : 'auto';
      this.colors = typeof colors === 'object' ? {...colors} : {};
      this.maximumRating = question?.kind === 'rating' ? ratingMaximum(question) : 5;
      this.ratingDisplay = question?.ratingDisplay ?? 'numbers';
      this.image.set(question?.image ?? '');
      this.error.set('');
    });
  }

  removeOption(index: number): void {
    const answer = optionKeys.indexOf(this.key);
    const other = optionKeys.indexOf(this.otherOption);
    if (other === index) this.otherOption = '';
    else if (other > index) this.otherOption = optionKeys[other - 1];
    if (answer === index) this.key = '';
    else if (answer > index) this.key = optionKeys[answer - 1];
    if (this.colorMode === 'manual' || Object.keys(this.colors).length) {
      const keys = this.colorKeys;
      for (let i = index; i < keys.length - 1; i++) {
        this.colors[keys[i]] = this.colors[keys[i + 1]] ?? automaticColor(keys[i + 1]);
      }
      delete this.colors[keys[keys.length - 1]];
    }
    this.pictureUrls.splice(index,1);
    this.options.splice(index, 1);
  }

  readonly legacyImage = isInlineImage;
  readonly imageAction = (src?: string) => !src ? '加入圖片' : isInlineImage(src) ? '將舊圖轉存至 Drive' : '更換圖片';

  useImage({url,index,migrated}: {url: string; index?: number; migrated?: boolean}) {
    if (this.readOnly()) return;
    this.error.set('');
    if (index !== undefined) {
      this.pictureUrls[index] = url;
      return;
    }
    if (this.image() === url) return;
    this.image.set(url);
    if (migrated && url) return;
    this.region = [];
    this.spec.anchors = [];
    if (this.kind === 'hotspot') this.key = '';
  }

  readonly entries = Object.entries;
  readonly optionColor = optionColor;
  readonly preview = signal<Question | null>(null);
  readonly keyText = keyText;
  readonly previewInstructions = input<{categoryInstructions?:string;courseInstructions?:string}>();
  readonly previewNotes = () => {
    const q = this.preview();
    if (!q) return [];
    const context = this.previewInstructions();
    return teachingInstructions({...q,notes:{...context,...q.notes}});
  };
  readonly previewValue = signal('');
  readonly currentQuestion = (): Question => {
    if (this.readOnly() && this.question()) return this.question()!;
    if (this.kind==='hotspot' && !this.useCustom && this.region.length) throw new Error('請先完成目前區域。');
    if (this.kind==='hotspot' && !this.useCustom && lines(this.key).length>(this.spec.limit ?? 1)) {
      throw new Error('區域數不可超過點選上限。');
    }
    return cleanQuestion({
      kind: this.activityKind,
      prompt: this.prompt,
      seconds: this.seconds,
      options: this.kind === 'rating' ? ratingOptions(this.maximumRating)
        : Object.fromEntries(this.options.map((value, index) => [optionKeys[index], value])),
      optionImages:Object.fromEntries(this.options.flatMap((_,i) => this.pictureUrls[i] ? [[optionKeys[i],this.pictureUrls[i]]] : [])),
      optionColors: this.colorMode === 'manual'
        ? Object.fromEntries(this.colorKeys.map(key => [key, this.colors[key] ?? automaticColor(key)]))
        : this.colorMode === 'theme' ? 'theme' : undefined,
      ratingDisplay: this.ratingDisplay,
      points: this.mode === 'auto' ? this.points : undefined,
      ...answerFields(this.kind,this.mode==='auto',this.key,this.options,this.notes,this.shareReference,this.custom),
      spec: {...this.spec, weights:this.weights.trim() ? this.weights.split(/[,，]/).map(Number) : undefined,
        items: lines(this.items), columns: lines(this.columns), labels: lines(this.columns), media: this.kind === 'picture' ? this.pictureUrls.slice(0,lines(this.items).length) : undefined},
      allowNewOptions: !this.quizOnly() && this.mode !== 'auto' && this.allowNewOptions,
      otherOption: this.quizOnly() ? undefined : this.otherOption,
      material: this.kind==='checkin' ? undefined : this.material, shuffle: this.spec.shuffle,
      ai: this.ai,
      reason: this.quizOnly() ? undefined : this.reason, confidence: this.quizOnly() ? undefined : this.confidence,
      scoreStep: this.scoreStep,
      manualPoints: this.mode === 'manual' || this.mode === 'ai' ? this.points : undefined,
      image: this.image()
    });
  };

  submit(preview?: HTMLDialogElement): void {
    if (this.readOnly() || this.busy()) return;
    this.previewValue.set('');
    this.error.set('');
    try {
      const question = this.currentQuestion();
      if (preview) {
        this.preview.set(question);
        preview.showModal();
      } else this.saved.emit(question);
    } catch (reason) {
      this.error.set((reason as Error).message);
    }
  }
}
