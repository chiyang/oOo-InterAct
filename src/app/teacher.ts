import {RoomReportComponent,type ReportPanel} from './room-report-view';
import {AnalysisLink} from './analysis-link';
import {ProjectionSurface} from './projection-surface';
import {DatePipe, Location} from '@angular/common';
import {afterNextRender, effect, Component, computed, forwardRef, DestroyRef, inject, Injector, signal, viewChild, type ElementRef} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {Router, RouterLink} from '@angular/router';
import {onAuthStateChanged, signOut, type User} from 'firebase/auth';
import {toDataURL} from 'qrcode';
import {RulesCopy} from './rules-copy';
import {checkWorkspaceRules, type RulesStatus} from './rules-version';
import {GoogleAuthorization, SCORE_STORE, ScoreStatus} from './ai-score-panel';
import {AITasks} from './ai-tasks';
import {TeacherAI} from './teacher-ai';
import type {QuestionSet} from './activity-content';
import {
  databaseRoot,
  firebaseRulesUrl,
  loadSettings,
  loadWorkspaceTab,
  makeRoomKey,
  parseFirebase,
  saveSettings,
  saveWorkspaceTab,
  type TeacherSettings,
  type WorkspaceTab
} from './config';
import {courseNameMaxLength, newCourseChoice, saveCourse, setCourseInstructions, watchCourses, type Courses} from './courses';
import {DriveSession} from './drive';
import {IMAGE_STORE} from './image-picker';
import {connectProject, errorText, isPermissionDenied, signInTeacherGoogle, type ProjectSession} from './firebase';
import {watchQuestionSets} from './question-bank';
import {QuestionLibraryComponent} from './question-library';
import {RoomDisplaySettings} from './room-display-settings';
import {RoomActivitiesComponent} from './room-activities';
import {RoomListComponent, type RoomListEntry} from './room-list';
import {prepareImageFolder} from './drive-folders';
import {saveRoomSpreadsheet} from './sheets-archive';
import {backupTeachingData} from './teaching-backup';
import {
  archiveIsCurrent,
  changePhase,
  checkOwner,
  createRoom,
  deleteRoom,
  DeletedRoomRequestError,
  displayRoomMembers,
  newRoomIdentity,
  phaseLabel,
  reopenRoom,
  roomToken,
  setProjectedQr, projectRoster, watchProjectedRoster,
  watchConnection,
  watchInvite,
  watchMembers,
  watchOnline,
  watchProjectedQr,
  watchRoomIndex,
  watchRoomState,
  watchSheetArchive,
  type AccessMode,
  type DisplayMember,
  type RoomInfo,
  type RoomState,
  type SheetArchive
} from './rooms';

@Component({
  selector: 'class-pulse-teacher',
  host: {
    '(window:focus)': 'onWorkspaceFocus()',
    '(document:visibilitychange)': 'onWorkspaceFocus()'
  },
  providers: [
    {provide: IMAGE_STORE, useExisting: forwardRef(() => TeacherComponent)},
    {provide: SCORE_STORE, useExisting: forwardRef(() => TeacherComponent)}
  ],
  imports: [RoomReportComponent, ProjectionSurface, FormsModule, DatePipe, RouterLink, QuestionLibraryComponent, RoomActivitiesComponent, RoomDisplaySettings, RoomListComponent, RulesCopy, ScoreStatus, AITasks, GoogleAuthorization],
  templateUrl: './teacher.html'
})
export class TeacherComponent {
  readonly analysis=new AnalysisLink();
  readonly previewOpen = signal(false);
  readonly reportPanel=signal<ReportPanel|null>(null);

  toggleReport() {
    if (this.reportPanel()) {
      if (this.analysis.active()) this.analysis.stop();
      this.reportPanel.set(null);
      return;
    }
    const room=this.selected()?.id;
    if (!this.session || !room) return;
    this.reportPanel.set({session:this.session,room,analysis:this.analysis,drive:this.drive});
  }

  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly injector = inject(Injector);
  private readonly drive:DriveSession = new DriveSession(()=>this.ai.google.expired());
  private readonly permissionStep = viewChild<ElementRef<HTMLDetailsElement>>('permissionStep');
  private readonly createDialog = viewChild<ElementRef<HTMLDialogElement>>('createDialog');
  private readonly roomList = viewChild(RoomListComponent);
  readonly activities = viewChild(RoomActivitiesComponent);
  protected session?: ProjectSession;
  private stopAuth?: () => void;
  private stopWorkspace: Array<() => void> = [];
  private stopRoom: Array<() => void> = [];
  private inviteTimer?: ReturnType<typeof setTimeout>;
  private workspaceScope = '';
  private tab: WorkspaceTab = {};
  private destroyed = false;

  readonly settings = signal<TeacherSettings | null>(loadSettings());
  protected readonly rulesUrl = computed(() => {
    const settings = this.settings();
    return settings && firebaseRulesUrl(settings.firebase);
  });
  readonly user = signal<User | null>(null);
  readonly owner = signal(false);
  readonly checkingOwner = signal(false);
  readonly assessmentSupported = signal(false);
  readonly rulesStatus = signal<RulesStatus | null>(null);
  readonly checkingRules = signal(false);
  private rulesCheck = 0;
  readonly ownerCheckError = signal('');
  readonly setupOpen = signal(false);
  readonly busy = signal('');
  readonly error = signal('');
  readonly message = signal('');
  readonly connected = signal(false);
  readonly driveAccount = signal<string | undefined>(undefined);
  readonly backupFolder = signal<string | null>(null);
  readonly rooms = signal<RoomListEntry[]>([]);
  readonly courses = signal<Courses>({});
  readonly libraryOpen = signal(false);
  readonly roomListOpen = signal(false);
  readonly questionSets = signal<Record<string, QuestionSet>>({});
  readonly questionSetOptions = computed(() => Object.entries(this.questionSets()).map(([id, set]) => ({id, ...set}))
    .sort((first, second) => first.name.localeCompare(second.name, 'zh-TW')));
  readonly courseOptions = computed(() => Object.entries(this.courses())
    .map(([id, course]) => ({id, name: course.name}))
    .sort((first, second) => first.name.localeCompare(second.name, 'zh-TW')));
  readonly newCourseChoice = newCourseChoice;
  readonly courseNameMaxLength = courseNameMaxLength;
  readonly roomListWorkspace = signal<{db: ProjectSession['db']; scope: string} | null>(null);
  readonly selected = signal<RoomListEntry | null>(null);
  readonly state = signal<RoomState | null>(null);
  readonly online = signal(0);
  readonly members = signal<DisplayMember[]>([]);
  readonly sheetArchive = signal<SheetArchive | null>(null);
  readonly sheetCurrent = computed(() => this.sheetArchive()?.analyticsVersion === 1 && archiveIsCurrent(this.sheetArchive(), this.state()));
  readonly roomKey = signal('');
  readonly inviteUrl = signal('');
  readonly inviteExpiresAt = signal<number | undefined>(undefined);
  readonly inviteExpired = signal(false);
  readonly qr = signal('');
  readonly rosterVisible=signal(false);
  readonly projectedQrUntil = signal<number | null>(null);
  readonly qrOnScreen = computed(() => !!this.inviteExpiresAt() && !this.inviteExpired() &&
    this.projectedQrUntil() === this.inviteExpiresAt() && this.state()?.phase !== 'ended');
  readonly phaseLabel = phaseLabel;
  readonly websiteDomain = window.location.hostname;
  readonly databaseRoot = databaseRoot;

  firebaseText = this.settings() ? JSON.stringify(this.settings()?.firebase, null, 2) : '';
  title = '';
  mode: AccessMode = 'visitor';
  courseChoice = '';
  newCourseName = '';
  questionSetChoice = '';

  get retryingRoom(): boolean {
    const request = this.tab.pendingRoom;
    return request?.title === this.title.trim() && request.mode === this.mode && (request.courseId ?? '') === this.courseChoice &&
      (request.questionSetId ?? '') === this.questionSetChoice;
  }

  constructor() {
    effect(cleanup=>{
      const db=this.roomListWorkspace()?.db, room=this.selected()?.id;
      if (!db || !room) return;
      this.analysis.connect(db,room);
      cleanup(()=>this.analysis.close());
    });
    effect(cleanup=>{
      // Stopping from either tab closes the workbench's projected report.
      if (this.analysis.active()) cleanup(()=>this.reportPanel.set(null));
    });
    const settings = this.settings();
    if (settings) this.useSettings(settings);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.stopAuth?.();
      this.clearWorkspace();
    });
  }

  async applySettings(): Promise<void> {
    await this.run('settings', async () => {
      const settings = {firebase: parseFirebase(this.firebaseText)};
      const session = connectProject(settings.firebase, 'teacher');
      const saved = saveSettings(settings);
      this.settings.set(settings);
      this.firebaseText = JSON.stringify(settings.firebase, null, 2);
      this.setupOpen.set(false);
      this.useSettings(settings, session);
      this.message.set(saved ? '已儲存 Firebase 設定。' : '已套用 Firebase 設定。此瀏覽器無法儲存，重新載入時請再貼一次。');
    });
  }

  async login(): Promise<void> {
    const session = this.session;
    if (!session || this.ai.busy() || this.ai.google.checking()) return;
    await this.run('login', async () => {
      const {user,accessToken} = await signInTeacherGoogle(session.auth);
      const current = () => !this.destroyed && this.session===session && session.auth.currentUser===user;
      if (!current()) return;
      await this.ai.google.accept(session,user,accessToken);
      if (!current()) return;
      this.message.set(this.ai.google.ready() && this.driveAccount() ? 'Drive 與 Gemini 授權檢查已完成。' : 'Google 登入成功。');
    });
  }

  async logout(): Promise<void> {
    const session = this.session;
    if (session) await this.run('logout', () => signOut(session.auth));
  }

  openPermissionStep(): void {
    this.setupOpen.set(true);
    afterNextRender({write: () => {
      const step = this.permissionStep()?.nativeElement;
      if (!step) return;
      step.open = true;
      step.querySelector('summary')?.focus({preventScroll: true});
      step.scrollIntoView({block: 'start'});
    }}, {injector: this.injector});
  }

  async recheckOwner(): Promise<void> {
    const session = this.session;
    const user = this.user();
    if (!session || !user || this.checkingOwner()) return;
    await this.run('owner', async () => {
      this.ownerCheckError.set('');
      if (await this.loadOwner(session, user) === false) {
        this.ownerCheckError.set('管理權限未通過。請核對資料庫網址、管理帳號 UID 及已發布的規則。');
      }
    });
  }

  onWorkspaceFocus(): void {
    if (!document.hidden && (this.rulesStatus() === 'outdated' || this.rulesStatus() === 'unavailable')) {
      void this.checkRules();
    }
  }

  async checkRules(): Promise<void> {
    const session = this.session;
    const user = this.user();
    if (!session || !user || !this.owner() || !this.connected() || this.checkingRules()) return;
    const check = ++this.rulesCheck;
    this.checkingRules.set(true);
    const result = await checkWorkspaceRules(session.db, user.uid);
    if (check !== this.rulesCheck) return;
    if (result.status === 'notOwner') {
      this.clearWorkspace();
      this.ownerCheckError.set('無法確認管理權限，請核對帳號與管理者 UID。');
      return;
    }
    this.checkingRules.set(false);
    this.rulesStatus.set(result.status);
    this.assessmentSupported.set(result.assessment);
  }

  showCreateRoom(): void {
    this.error.set('');
    this.createDialog()?.nativeElement.showModal();
  }

  toggleLibrary(): void {
    if (!this.libraryOpen()) this.setupOpen.set(false);
    this.libraryOpen.update(open => !open);
  }

  showRoomList(open: boolean): void {
    this.libraryOpen.set(false);
    this.roomListOpen.set(open);
    afterNextRender({write: () => document.getElementById(open ? 'rooms-title' : 'selected-title')?.focus()}, {injector: this.injector});
  }

  async saveInstructions(course: string, text: string) {
    const db = this.session?.db;
    if (!db || !this.owner()) return;
    await this.run('instructions', async () => {
      await setCourseInstructions(db,course,text);
      this.message.set('課程指示已儲存，新帶入的題目會套用。');
    });
  }

  async openRoom(dialog: HTMLDialogElement): Promise<void> {
    const session = this.session;
    if (!session || !this.owner()) return;
    await this.run('create', async () => {
      const title = this.title.trim();
      if (!title) throw new Error('請輸入房間名稱。');
      const tab = this.tab;
      const scope = this.workspaceScope;
      const mode = this.mode;
      const questionSetId = this.questionSetChoice || undefined;
      let courseId = this.courseChoice || undefined;
      if (courseId === newCourseChoice) {
        try {
          courseId = await saveCourse(session.db, this.newCourseName);
        } catch (reason) {
          if (/permission.denied/i.test(String(reason))) throw new Error('請先發布新版 Firebase 規則，再新增課程。');
          throw reason;
        }
        if (this.tab !== tab || this.destroyed) return;
        this.courseChoice = courseId;
        this.newCourseName = '';
      }
      if (tab.pendingRoom?.title !== title || tab.pendingRoom.mode !== mode || tab.pendingRoom.courseId !== courseId ||
          tab.pendingRoom.questionSetId !== questionSetId) {
        tab.pendingRoom = {identity: newRoomIdentity(), title, mode, courseId, questionSetId};
        saveWorkspaceTab(scope, tab);
      }
      const request = tab.pendingRoom;
      try {
        await createRoom(session.db, request);
      } catch (reason) {
        if (reason instanceof DeletedRoomRequestError) {
          tab.pendingRoom = undefined;
          saveWorkspaceTab(scope, tab);
        }
        throw reason;
      }
      const id = request.identity.id;
      tab.roomId = id;
      tab.pendingRoom = undefined;
      saveWorkspaceTab(scope, tab);
      if (this.tab !== tab || this.destroyed) return;
      this.title = '';
      this.roomList()?.showRecent();
      const info = this.rooms().find(room => room.id === id)?.info;
      dialog.close();
      await this.chooseRoom({id, info: info ?? {title, mode, courseId, createdAt: Date.now()}});
    });
  }

  async selectRoom(id: string, info: RoomInfo): Promise<void> {
    const session = this.session;
    const settings = this.settings();
    if (!session || !settings || !this.owner()) return;
    this.clearRoom();
    const room = {id, info};
    this.selected.set(room);
    if (this.tab.roomId !== id) {
      this.tab.roomId = id;
      saveWorkspaceTab(this.workspaceScope, this.tab);
    }
    const reportError = (reason: unknown) => {
      if (this.selected() === room) this.error.set(errorText(reason));
    };
    this.stopRoom = [
      watchRoomState(session.db, id, value => this.state.set(value), reportError),
      watchProjectedRoster(session.db,id,visible=>this.rosterVisible.set(visible)),
      watchProjectedQr(session.db, id, until => this.projectedQrUntil.set(until)),
      watchMembers(session.db, id, members => this.members.set(displayRoomMembers(members)), reportError),
      watchOnline(session.db, id, count => this.online.set(count), reportError),
      watchSheetArchive(session.db, id, value => this.sheetArchive.set(value), reportError)
    ];
    try {
      const token = await roomToken(session.db, id);
      if (this.selected() !== room) return;
      const key = makeRoomKey(settings.firebase, token);
      const route = this.router.createUrlTree(['/join'], {queryParams: {key}});
      const url = new URL(this.location.prepareExternalUrl(this.router.serializeUrl(route)), document.baseURI).href;
      this.stopRoom.push(watchInvite(session.db, token, invite => {
        if (this.selected() !== room) return;
        clearTimeout(this.inviteTimer);
        this.inviteExpiresAt.set(invite?.expiresAt);
        const remaining = (invite?.expiresAt ?? 0) - Date.now();
        this.inviteExpired.set(remaining <= 0);
        this.roomKey.set(remaining > 0 ? key : '');
        this.inviteUrl.set(remaining > 0 ? url : '');
        if (remaining > 0) this.inviteTimer = setTimeout(() => this.inviteExpired.set(true), remaining);
      }, reportError));
      const qr = await toDataURL(url, {scale: 12, margin: 4, errorCorrectionLevel: 'M'});
      if (this.selected() === room) this.qr.set(qr);
    } catch (reason) {
      reportError(reason);
    }
  }

  async chooseRoom(room: RoomListEntry): Promise<void> {
    this.showRoomList(false);
    await this.selectRoom(room.id, room.info);
  }

  async toggleRoster() {
    const db=this.session?.db, room=this.selected()?.id;
    if (!db || !room) return;
    const visible=!this.rosterVisible();
    await this.run('roster',()=>projectRoster(db,room,visible));
  }

  async toggleProjectedQr(): Promise<void> {
    const room = this.selected(), db = this.session?.db, expiresAt = this.inviteExpiresAt();
    if (!db || !room || !expiresAt || this.inviteExpired() || this.state()?.phase === 'ended') return;
    const until = this.qrOnScreen() ? null : expiresAt;
    await this.run('projectQr', async () => {
      try {
        await setProjectedQr(db, room.id, until);
      } catch (error) {
        if (isPermissionDenied(error)) throw new Error('無法切換投影 QR Code。請確認邀請仍有效，並發布新版 Firebase 規則。');
        throw error;
      }
    });
  }

  async startRoom(): Promise<void> {
    const session = this.session;
    const room = this.selected();
    if (!session || !room || this.state()?.phase !== 'waiting') return;
    await this.run('active', () => changePhase(session.db, room.id, 'active'));
  }

  async confirmEndRoom(dialog: HTMLDialogElement): Promise<void> {
    const session = this.session;
    const room = this.selected();
    if (!dialog.open || !session || !room || !this.owner() || !this.connected() || this.busy()) return;
    dialog.close();
    await this.run('ended', async () => {
      await changePhase(session.db, room.id, 'ended');
      if (this.session === session && this.selected()?.id === room.id) this.analysis.stop();
    });
  }

  async reopenSelectedRoom(): Promise<void> {
    const session = this.session;
    const room = this.selected();
    if (!session || !room || this.state()?.phase !== 'ended') return;
    await this.run('reopen', async () => {
      await reopenRoom(session.db, room.id);
      if (this.selected() === room) this.message.set('房間已續開，原邀請連結已更新有效期限。');
    });
  }

  async confirmDeleteRoom(dialog: HTMLDialogElement): Promise<void> {
    const session = this.session;
    const room = this.selected();
    if (!session || !room || !this.owner() || !this.connected() || this.busy()) return;
    dialog.close();
    await this.run('delete', async () => {
      try {
        await deleteRoom(session.db, room.id);
      } catch (reason) {
        if (/permission.denied/i.test(String(reason))) {
          throw new Error('Firebase 拒絕刪除。請從「設定 → 設定並檢查管理權限」複製新版規則，在 Firebase 發布後重試。');
        }
        throw reason;
      }
      if (this.session === session) {
        this.forgetSelectedRoom(room.id);
        this.message.set('已刪除房間「' + room.info.title + '」。');
      }
    });
  }

  async copy(value: string, kind: string): Promise<void> {
    await this.run('copy', async () => {
      try {
        await navigator.clipboard.writeText(value);
        this.message.set('已複製' + kind + '。');
      } catch {
        throw new Error('無法存取剪貼簿。可從下方欄位手動選取與複製。');
      }
    });
  }

  async imageAccount(authorize: boolean) {
    if (!this.owner()) throw new Error('只有房主可以上傳題目圖片。');
    if (authorize && !this.drive.account) await this.login();
    if (!this.drive.account) return;
    if (!this.owner() || this.drive.account !== this.session?.auth.currentUser?.email) throw new Error('請重新確認房主帳號。');
    try { return await this.drive.imageAccount(); }
    finally { this.driveAccount.set(this.drive.account); }
  }

  async uploadImage(file: Blob, account: string, sharing: string, progress: (pct: number) => void, signal: AbortSignal) {
    const session = this.session;
    const uid = session?.auth.currentUser?.uid;
    const project = this.settings()?.firebase.projectId;
    const authorized = () => this.owner() && this.session === session && session?.auth.currentUser?.uid === uid &&
      session?.auth.currentUser?.email === account &&
      this.drive.account === account && !this.destroyed;
    if (!session || !uid || !project || !authorized()) throw new Error('請重新確認房主及 Drive 授權。');
    try {
      const folder = await prepareImageFolder(session.db, this.drive, account, project, uid);
      signal.throwIfAborted();
      if (!authorized()) throw new Error('房主或授權已變更，請重新確認。');
      return await this.drive.shareImage(file, folder, account, sharing, progress, signal);
    } finally { this.driveAccount.set(this.drive.account); }
  }

  readonly ai = new TeacherAI(
    () => !this.destroyed && this.owner() && this.connected() ? this.session : undefined,
    this.drive, account => this.driveAccount.set(account)
  );

  async backupTeaching(): Promise<void> {
    const session = this.session;
    const project = this.settings()?.firebase.projectId;
    const user = session?.auth.currentUser;
    if (!session || !project || !user?.email || !this.owner() || !this.connected()) return;
    await this.run('backup', async () => {
      if (!this.drive.account) await this.ai.google.login(session);
      if (session !== this.session || session.auth.currentUser !== user || !this.owner() || this.destroyed) return;
      if (this.drive.account !== user.email) throw new Error('請確認 Google Drive 已授權給目前的管理帳號。');
      const folder = await backupTeachingData(session.db, this.drive, project);
      if (session !== this.session || session.auth.currentUser !== user || this.destroyed) return;
      this.backupFolder.set(folder);
      this.message.set('已備份至「oOo InterAct／教學資料備份」。');
    });
  }

  async saveToDrive(): Promise<void> {
    const session = this.session;
    const settings = this.settings();
    const room = this.selected();
    if (!session || !settings || !room || this.state()?.phase !== 'ended') return;
    await this.run('archive', async () => {
      try {
        const updating = !!this.sheetArchive()?.savedAt;
        await saveRoomSpreadsheet(session.db, this.drive, settings.firebase.projectId, room.id);
        this.message.set(updating ? '續場紀錄已更新至原 Google Sheets。' : '房間紀錄已儲存為 Google Sheets。');
      } catch (reason) {
        if (/permission.denied/i.test(String(reason))) throw new Error('請先發布新版 Firebase 規則，再儲存房間紀錄。');
        throw reason;
      } finally {
        this.driveAccount.set(this.drive.account);
      }
    });
  }

  private useSettings(settings: TeacherSettings, session = connectProject(settings.firebase, 'teacher')): void {
    this.stopAuth?.();
    this.clearWorkspace();
    this.session = session;
    this.user.set(null);
    this.checkingOwner.set(true);
    this.stopAuth = onAuthStateChanged(session.auth, user => {
      if (this.session !== session || this.destroyed) return;
      this.clearWorkspace();
      this.user.set(user);
      if (!user) {
        this.checkingOwner.set(false);
        return;
      }
      void this.loadOwner(session, user).catch(reason => this.error.set(errorText(reason)));
    }, reason => {
      this.checkingOwner.set(false);
      this.error.set(errorText(reason));
    });
  }

  private async loadOwner(session: ProjectSession, user: User): Promise<boolean | undefined> {
    this.checkingOwner.set(true);
    try {
      const owner = await checkOwner(session.db, user.uid);
      if (this.session !== session || this.user()?.uid !== user.uid || this.destroyed) return;
      this.owner.set(owner);
      for (const stop of this.stopWorkspace.splice(0)) stop();
      this.resetRulesCheck();
      if (!owner) return false;
      if (!this.workspaceScope) {
        const firebase = this.settings()?.firebase;
        this.workspaceScope = JSON.stringify([firebase?.projectId, firebase?.databaseURL, user.uid]);
        this.tab = loadWorkspaceTab(this.workspaceScope);
        this.roomListWorkspace.set({db: session.db, scope: this.workspaceScope});
        if (this.tab.pendingRoom) {
          this.title = this.tab.pendingRoom.title;
          this.mode = this.tab.pendingRoom.mode;
          this.courseChoice = this.tab.pendingRoom.courseId ?? '';
          this.questionSetChoice = this.tab.pendingRoom.questionSetId ?? '';
        }
      }
      this.stopWorkspace = [
        watchConnection(session.db, value => {
          this.connected.set(value);
          if (!value) {
            this.resetRulesCheck();
            this.ai.disconnect();
          } else {
            void this.checkRules();
            void this.ai.google.prepare();
          }
        }),
        watchCourses(session.db, value => this.courses.set(value), () => this.courses.set({})),
        watchQuestionSets(session.db, value => this.questionSets.set(value), () => this.questionSets.set({})),
        watchRoomIndex(session.db, values => {
          const rooms = Object.entries(values).map(([id, info]) => ({id, info}));
          rooms.sort((a, b) => b.info.createdAt - a.info.createdAt);
          this.rooms.set(rooms);
          const selected = this.selected();
          if (selected && !values[selected.id] && this.busy() !== 'delete') this.forgetSelectedRoom(selected.id);
          const roomId = this.tab.roomId;
          if (!this.selected() && roomId && values[roomId]) void this.selectRoom(roomId, values[roomId]);
        }, reason => this.error.set(errorText(reason)))
      ];
      return true;
    } finally {
      if (this.session === session && this.user()?.uid === user.uid) this.checkingOwner.set(false);
    }
  }

  private clearRoom(): void {
    this.previewOpen.set(false);
    for (const stop of this.stopRoom.splice(0)) stop();
    clearTimeout(this.inviteTimer);
    this.reportPanel.set(null);
    this.selected.set(null);
    this.state.set(null);
    this.members.set([]);
    this.online.set(0);
    this.sheetArchive.set(null);
    this.roomKey.set('');
    this.inviteUrl.set('');
    this.inviteExpiresAt.set(undefined);
    this.inviteExpired.set(false);
    this.rosterVisible.set(false);
    this.projectedQrUntil.set(null);
    this.qr.set('');
  }

  private forgetSelectedRoom(id: string): void {
    if (this.selected()?.id === id) this.clearRoom();
    if (this.tab.roomId === id) {
      this.tab.roomId = undefined;
      saveWorkspaceTab(this.workspaceScope, this.tab);
    }
  }

  private resetRulesCheck(): void {
    this.rulesCheck++;
    this.checkingRules.set(false);
    this.rulesStatus.set(null);
    this.assessmentSupported.set(false);
  }

  private clearWorkspace(): void {
    this.ai.reset();
    this.backupFolder.set(null);
    for (const stop of this.stopWorkspace.splice(0)) stop();
    this.clearRoom();
    this.owner.set(false);
    this.resetRulesCheck();
    this.ownerCheckError.set('');
    this.connected.set(false);
    this.rooms.set([]);
    this.courses.set({});
    this.questionSets.set({});
    this.libraryOpen.set(false);
    this.roomListOpen.set(false);
    this.roomListWorkspace.set(null);
    this.workspaceScope = '';
    this.tab = {};
    this.title = '';
    this.mode = 'visitor';
    this.courseChoice = '';
    this.newCourseName = '';
    this.questionSetChoice = '';
  }

  private async run(action: string, operation: () => Promise<unknown>): Promise<void> {
    if (this.busy()) return;
    this.error.set('');
    this.message.set('');
    this.busy.set(action);
    try {
      await operation();
    } catch (reason) {
      this.error.set(errorText(reason));
    } finally {
      this.busy.set('');
    }
  }
}
