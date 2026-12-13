import {ReferenceToggle,ReferenceChoices} from './reference-toggle';
import {AnalysisLink} from './analysis-link';
import {AnalysisControls, AnalysisToggle} from './analysis-display';
import {analysisSlides} from './analysis-slides';
import {FormsModule} from '@angular/forms';
import {TeacherAI} from './teacher-ai';
import {QuestionAI} from './question-ai';
import {PersonalResult} from './feedback-panel';
import {GoogleAuthorization, SCORE_STORE, ScoreStatus} from './ai-score-panel';
import {DrivePicture} from './drive-picture';
import {DecimalPipe, PercentPipe} from '@angular/common';
import {Component, computed, DestroyRef, effect, forwardRef, inject, input, signal} from '@angular/core';
import {ActivatedRoute, RouterLink} from '@angular/router';
import {onAuthStateChanged} from 'firebase/auth';
import type {Database} from 'firebase/database';
import {endReplay, endResultDisplay, presentActivityResult, answerPreference, setResultAnswers} from './activity-session';
import type {ScoreTarget} from './ai-queue';
import {feedbackCapabilities, type AssessmentOptions} from './ai-assessment';
import {displayOptionsFor, replaySelection} from './result-display';
import {optionLabel, type PublicQuestion} from './activity-content';
import {ActivityResultsComponent} from './activity-results';
import {loadSettings} from './config';
import {connectProject, errorText, type ProjectSession} from './firebase';
import {filterLabels, reportQuestions, roomReport, statusLabels, type ActivityFilter, type AnswerCell, type ReportQuestion} from './room-report';
import {checkOwner, phaseLabel, readRoomSnapshot, watchConnection, watchRoomSnapshot} from './rooms';
import {hideSpeedLeaderboard, lastQuiz, publishSpeedLeaderboard, watchSpeedLeaderboard, type SpeedLeaderboard} from './speed-leaderboard';
import {DriveSession} from './drive';
import {saveRoomSpreadsheet} from './sheets-archive';
import {analysisTableNames, exportReport, includesRanking} from './report-export';

export interface ReportPanel {session:ProjectSession; room:string; analysis:AnalysisLink; drive:DriveSession}

const tabs = {overview: '活動總覽', questions: '逐題分析', people: '參與者表現', heatmap: '作答熱圖', ranking: '競答排名', export: '資料匯出'};
type Tab = keyof typeof tabs;

@Component({
  selector: 'ooo-session-analytics',
  providers: [{provide: SCORE_STORE, useExisting: forwardRef(() => RoomReportComponent)}],
  imports: [ReferenceToggle, AnalysisControls, AnalysisToggle, FormsModule, GoogleAuthorization, QuestionAI, PersonalResult, ScoreStatus, DrivePicture, ActivityResultsComponent, DecimalPipe, PercentPipe, RouterLink],
  templateUrl: './room-report-view.html',
  styleUrl: './room-report-view.css'
})
export class RoomReportComponent {
  readonly references=new ReferenceChoices();
  readonly embedded=input<ReportPanel>();
  readonly roomBusy=input(false);
  private readonly route=inject(ActivatedRoute);
  private readonly destroy=inject(DestroyRef);
  private readonly workspace=inject(SCORE_STORE,{skipSelf:true,optional:true});
  private readonly standalone=new AnalysisLink();
  get analysis() { return this.embedded()?.analysis ?? this.standalone; }
  readonly labels = statusLabels;
  readonly statuses = Object.keys(statusLabels) as (keyof typeof statusLabels)[];
  readonly symbols = {correct: '✓', partial: '◐', wrong: '×', answered: '●', missing: '—', ineligible: '·'};
  readonly phases = phaseLabel;
  readonly tabs = Object.entries(tabs) as [Tab, string][];
  readonly filters = Object.entries(filterLabels) as [ActivityFilter, string][];
  readonly filter = signal<ActivityFilter>('all');
  readonly currentTab = signal<Tab>('overview');
  readonly roomId = signal('');
  readonly records = signal<Awaited<ReturnType<typeof readRoomSnapshot>> | null>(null);
  readonly questions = computed(() => this.records() ? reportQuestions(this.records()!) : []);
  readonly groupId = signal('');
  readonly groups = computed(() => Array.from(new Map(this.questions().flatMap(q => q.quizGroup ? [[q.quizGroup.id, q.quizGroup.title] as const] : []))));
  readonly hasRanking = computed(() => {
    const room = this.records();
    return !!room && Object.values(room.published).some(round => round.speedScoring && round.quizSettings?.mode !== 'none' && (round.closedAt || room.state.phase === 'ended'));
  });
  readonly allowVisitorNames = computed(()=>{
    const data=this.records();
    if (data?.room.mode!=='visitor') return false;
    // Preserve the quiz's explicit anonymity setting, including in a combined ranking.
    if (this.currentTab()==='ranking') {
      return !Object.values(data.published).some(round=>round.speedScoring && round.quizSettings?.anonymous &&
        (!this.groupId() || round.quizGroup?.id===this.groupId()));
    }
    return !this.report()?.questions.some(q=>q.speed && q.config?.anonymous);
  });
  readonly report = computed(() => this.records() ? roomReport(this.records()!, this.filter(), this.questions(), this.groupId() || undefined) : null);
  readonly questionKey = signal('');
  readonly personId = signal('');
  readonly question = computed(() => this.report()?.questions.find(q => q.key === this.questionKey()) ?? this.report()?.questions[0]);
  readonly feedbackCapabilities = feedbackCapabilities;
  readonly displayOptionsFor = displayOptionsFor;
  readonly person = computed(() => this.report()?.participants.find(p => p.uid === this.personId()));
  readonly search = signal('');
  readonly correctFilter = signal<number | null>(null);
  readonly scoreFilter = signal<{speed:boolean; index:number} | null>(null);
  readonly scoreBin = computed(()=>{
    const choice=this.scoreFilter();
    return choice ? this.report()?.scoreGroups.find(g=>g.speed===choice.speed)?.bins[choice.index] : undefined;
  });
  readonly sort = signal('correct');
  readonly page = signal(1);
  readonly people = computed(() => {
    const bin=this.scoreBin();
    const ids=bin ? new Set(bin.ids) : null;
    const list = (this.report()?.participants ?? []).filter(p => (!ids || ids.has(p.uid)) && p.label.toLocaleLowerCase().includes(this.search().trim().toLocaleLowerCase()) &&
      (this.correctFilter() === null || (p.gradedEligible > 0 && p.correct === this.correctFilter())));
    if (this.sort() === 'name') list.sort((a, b) => a.label.localeCompare(b.label, 'zh-Hant'));
    if (this.sort() === 'completion') list.sort((a, b) => (a.completion ?? 2) - (b.completion ?? 2));
    return list;
  });
  readonly pages = computed(() => Math.max(1, Math.ceil(this.people().length / 25)));
  readonly currentPage = computed(() => Math.min(this.page(), this.pages()));
  readonly visiblePeople = computed(() => this.people().slice((this.currentPage() - 1) * 25, this.currentPage() * 25));
  readonly review = computed(() => (this.report()?.questions ?? []).filter(q => q.accuracy !== null && q.accuracy < 0.5)
    .sort((a, b) => a.accuracy! - b.accuracy!));
  readonly distributionPeak = computed(() => Math.max(1, ...(this.report()?.distribution.map(b => b.count) ?? [])));
  readonly loadError = signal('');
  readonly actionError = signal('');
  readonly busy = signal(false);
  readonly connected = signal(false);
  readonly csvTable = signal('作答明細');
  readonly csvTables = computed(() => this.report() && includesRanking(this.report()!) ? [...analysisTableNames, '競答排名'] : analysisTableNames);
  protected db?: Database;
  private session?: ProjectSession;
  private projectId = '';
  private drive:DriveSession = new DriveSession(()=>this.ai.google.expired());
  private readonly account=signal<string|undefined>(undefined);
  readonly driveAccount=()=>this.workspace ? this.workspace.driveAccount() : this.account();
  readonly ai:TeacherAI = this.workspace?.ai ?? new TeacherAI(
    () => this.connected() && this.records() ? this.session : undefined,
    this.drive, account => this.account.set(account)
  );
  private readonly board = signal<SpeedLeaderboard | null>(null);
  readonly allowFinal = computed(() => (!this.groups().length || !!this.groupId()) && lastQuiz(this.records()?.published ?? {}, this.groupId())?.quizSettings?.frequency !== 'off');
  readonly shared = computed(() => !!this.board() && !this.board()?.activityId && (this.board()?.groupId ?? '') === this.groupId() && this.board()?.cutoff === this.records()?.state.endedAt);

  private readonly slides = computed(() => {
    const report=this.report();
    if (!report) return [];
    const tab=this.currentTab(), group=this.groups().find(([id])=>id===this.groupId());
    const byPerson=tab==='people' || tab==='heatmap';
    let scope=group?.[1] ?? filterLabels[this.filter()];
    if (byPerson && this.scoreBin()) scope+=' · '+this.scoreBin()!.label+' 分';
    if (byPerson && this.correctFilter()!==null) scope+=' · 答對 '+this.correctFilter()+' 題';
    return analysisSlides(report,tab,scope,
      tab==='questions' ? this.question() : undefined,
      byPerson ? this.visiblePeople() : [],
      tab==='people' ? this.personId() : '',
      this.allowVisitorNames() && this.analysis.showVisitorNames() ? this.records() : null);
  });

  readonly firstFrame = computed(() => {
    const slides = this.slides();
    return slides.length ? {slide: slides[0], index: 0, total: slides.length} : null;
  });

  constructor() {
    effect(()=>{
      // A new selection starts at page one. Live changes to the counts keep the current page.
      this.currentTab(); this.filter(); this.groupId(); this.questionKey(); this.personId();
      this.search(); this.sort(); this.scoreFilter(); this.correctFilter(); this.currentPage();
      this.analysis.index.set(0);
    });
    effect(()=>{
      if (!this.analysis.sending()) return;
      const slides=this.slides();
      if (!slides.length) return;
      const index=Math.min(this.analysis.index(),slides.length-1);
      this.analysis.show({slide:slides[index],index,total:slides.length});
    });
  }

  ngOnInit() {
    const {route,destroy}=this;
    const panel=this.embedded();
    if (panel) this.drive=panel.drive;
    const settings = loadSettings();
    if (!panel && !settings) { this.loadError.set('請先到活動工作台連接教師的 Firebase 專案並登入。'); return; }
    const session = panel?.session ?? connectProject(settings!.firebase, 'teacher');
    this.db = session.db; this.session = session; this.projectId = session.db.app.options.projectId!;
    let stopAuth = () => {};
    let stops: Array<() => void> = [];
    let generation = 0;
    const clear = () => {
      generation++;
      stops.forEach(stop => stop());
      stops = [];
      this.standalone.close();
      if (!this.workspace) this.ai.reset();
      this.records.set(null);
      this.board.set(null);
    };
    const sub = route.paramMap.subscribe(params => {
      stopAuth();
      clear();
      const id = panel?.room ?? params.get('id') ?? '';
      this.roomId.set(id);
      this.tab('overview');
      this.setFilter('all');
      const questionKey = !panel && route.snapshot.queryParamMap.get('question');
      if (questionKey && /^[a-f0-9]{32}\/[a-f0-9]{32}$/.test(questionKey)) {
        this.questionKey.set(questionKey);
        this.tab('questions');
      }
      if (!/^[a-f0-9]{32}$/.test(id)) { this.loadError.set('房間連結無效。'); return; }
      stopAuth = onAuthStateChanged(session.auth, async user => {
        clear();
        const version = generation;
        this.loadError.set('');
        try {
          if (!user || !await checkOwner(session.db, user.uid)) throw new Error('請先到活動工作台，以本房間的教師帳號登入。');
          if (version !== generation) return;
          if (!panel) this.standalone.connect(session.db,id);
          const fail = (e: Error) => {
            if (version !== generation) return;
            if (this.analysis.sending()) this.analysis.stop();
            this.records.set(null);
            this.loadError.set(errorText(e));
          };
          stops.push(watchRoomSnapshot(session.db, id, data => { this.records.set(data); this.loadError.set(''); }, fail),
            watchConnection(session.db, online => {
              this.connected.set(online);
              if (!online && !this.workspace) this.ai.disconnect();
            }),
            watchSpeedLeaderboard(session.db, id, value => this.board.set(value), e => this.actionError.set(errorText(e))));
        } catch (e) {
          if (version !== generation) return;
          if (this.analysis.sending()) this.analysis.stop();
          this.loadError.set(errorText(e));
        }
      });
    });
    destroy.onDestroy(() => { sub.unsubscribe(); stopAuth(); clear(); });
  }

  readonly optionLabel = optionLabel;
  answerLabel(question: PublicQuestion, cell: AnswerCell): string | null {
    if (cell.value && cell.answer && (question.kind === 'poll' || question.kind === 'quiz')) {
      return cell.value.toUpperCase() + '. ' + cell.answer;
    }
    return cell.answer;
  }
  tab(value: Tab): void {
    if (value === 'ranking' && this.filter() !== 'live') this.selectQuizGroup(this.groups()[0]?.[0] ?? '');
    this.currentTab.set(value); this.actionError.set('');
  }
  setFilter(value: string): void {
    if (!Object.hasOwn(filterLabels, value)) return;
    this.filter.set(value as ActivityFilter);
    if (value !== 'live') this.groupId.set('');
    if (this.csvTable() === '競答排名' && !this.csvTables().some(name => name === '競答排名')) this.csvTable.set('作答明細');
    this.questionKey.set(''); this.personId.set(''); this.scoreFilter.set(null); this.correctFilter.set(null); this.page.set(1);
  }
  selectQuizGroup(id: string): void { this.groupId.set(id); this.setFilter('live'); }
  showQuestion(q: ReportQuestion, uid = ''): void {
    this.questionKey.set(q.key); this.personId.set(uid); this.tab('questions');
  }
  showPerson(uid: string): void { this.personId.set(uid); this.tab('people'); }
  showScore(speed:boolean,index:number): void {
    this.correctFilter.set(null);
    this.scoreFilter.set({speed,index});
    this.search.set(''); this.personId.set(''); this.page.set(1); this.tab('people');
  }
  showGroup(correct: number): void {
    this.scoreFilter.set(null);
    this.correctFilter.set(correct); this.search.set(''); this.personId.set(''); this.page.set(1); this.tab('people');
  }
  async share(): Promise<void> {
    const db = this.db;
    if (!db || this.busy() || !this.connected() || this.records()?.state.phase !== 'ended') return;
    this.busy.set(true); this.actionError.set('');
    try {
      const board = this.board();
      if (board && this.shared()) await hideSpeedLeaderboard(db, this.roomId(), board);
      else await publishSpeedLeaderboard(db, this.roomId(), null, false, this.groupId() || undefined);
    } catch (e) { this.actionError.set(errorText(e)); }
    finally { this.busy.set(false); }
  }
  private readonly keyChoices = new Map<string,boolean>();
  private keyScope(target:ScoreTarget) {
    return this.records()?.currentActivityId===target.round ? undefined : target.question;
  }
  reveal(target:ScoreTarget,showing:boolean) {
    const activity=this.records()?.published[target.round],scope=this.keyScope(target);
    const preferred=this.keyChoices.get([target.round,target.closedAt,scope].join('/'));
    return !showing && preferred!==undefined ? preferred : !!activity && answerPreference(activity,scope);
  }
  async changeReveal(target:ScoreTarget,showing:boolean,checkbox:HTMLInputElement) {
    const {room,round,closedAt}=target, scope=this.keyScope(target), checked=checkbox.checked;
    const key=[round,closedAt,scope].join('/');
    if (!showing) { this.keyChoices.set(key,checked); return; }
    if (!this.db || this.busy()) { checkbox.checked=!checked; return; }
    this.busy.set(true);
    this.actionError.set('');
    try {
      await setResultAnswers(this.db,room,round,closedAt,checked,scope);
      this.keyChoices.delete(key);
    } catch(e) { checkbox.checked=!checked; this.actionError.set(errorText(e)); }
    finally { this.busy.set(false); }
  }

  async toggleResults(target:ScoreTarget, showing:boolean, ai?:AssessmentOptions) {
    const db=this.db, data=this.records();
    if (!db || !data || !this.connected() || this.busy()) return;
    const {room,round,closedAt}=target;
    const activity=data.published[round];
    if (activity?.closedAt!==closedAt) return;
    this.busy.set(true);
    this.actionError.set('');
    try {
      if (showing) {
        if (data.replay) await endReplay(db,room);
        else await endResultDisplay(db,room,round,closedAt);
      } else {
        const scope=this.keyScope(target);
        await presentActivityResult(db,room,round,{presentation:target,replay:scope ? replaySelection(target,ai) : undefined,
          references:this.references.forRound(round,closedAt),revealAnswer:this.reveal(target,false)});
        this.keyChoices.delete([round,closedAt,scope].join('/'));
      }
    } catch (e) { this.actionError.set(errorText(e)); }
    finally { this.busy.set(false); }
  }
  private async authorizeDrive() {
    const session = this.session, user = session?.auth.currentUser;
    if (!session || !user?.email || !this.records() || !this.connected()) throw new Error('請確認房主登入狀態。');
    if (this.drive.account === user.email) return;
    await this.ai.google.login(session);
    if (this.drive.account !== user.email) throw new Error('請用本場次的教師帳號授權 Google Drive。');
  }
  async login() {
    this.actionError.set('');
    if (!this.session || this.busy() || this.ai.busy()) return;
    this.busy.set(true);
    try { await this.ai.google.login(this.session); }
    catch (e) { this.actionError.set(errorText(e)); }
    finally { this.busy.set(false); }
  }
  async saveSheet(): Promise<void> {
    const session = this.session, user = session?.auth.currentUser, id = this.roomId();
    if (!session || !user?.email || this.busy() || !this.connected() || this.records()?.state.phase !== 'ended') return;
    this.busy.set(true); this.actionError.set('');
    try {
      await this.authorizeDrive();
      if (session.auth.currentUser?.uid === user.uid && id === this.roomId()) await saveRoomSpreadsheet(session.db, this.drive, this.projectId, id);
    } catch (e) { this.actionError.set(errorText(e)); }
    finally { this.busy.set(false); }
  }
  async download(format: 'csv' | 'json' | 'xlsx'): Promise<void> {
    const report = this.report(), room = this.records();
    if (!report || !room || this.busy()) return;
    this.busy.set(true); this.actionError.set('');
    try {
      const groupTitle = this.groups().find(([id]) => id === this.groupId())?.[1];
      await exportReport(format, report, {id: this.roomId(), title: room.room.title, scope: groupTitle ?? filterLabels[this.filter()], phase: room.state.phase}, this.csvTable());
    } catch (e) { this.actionError.set(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
