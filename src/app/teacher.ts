import {DatePipe, Location} from '@angular/common';
import {afterNextRender, Component, computed, DestroyRef, inject, Injector, signal, viewChild, type ElementRef} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {Router, RouterLink} from '@angular/router';
import {onAuthStateChanged, signOut, type User} from 'firebase/auth';
import {toDataURL} from 'qrcode';
import databaseRules from '../../database.rules.json';
import type {QuestionSet} from './activity-content';
import {
  loadSettings,
  loadWorkspaceTab,
  makeRoomKey,
  parseFirebase,
  saveSettings,
  saveWorkspaceTab,
  type TeacherSettings,
  type WorkspaceTab
} from './config';
import {courseNameMaxLength, newCourseChoice, saveCourse, watchCourses, type Courses} from './courses';
import {DriveSession} from './drive';
import {connectProject, errorText, signInTeacherGoogle, type ProjectSession} from './firebase';
import {watchQuestionSets} from './question-bank';
import {QuestionLibraryComponent} from './question-library';
import {RoomActivitiesComponent} from './room-activities';
import {RoomListComponent, type RoomListEntry} from './room-list';
import {saveRoomSpreadsheet} from './sheets-archive';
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
  setOnlineVisibility,
  watchConnection,
  watchInvite,
  watchMembers,
  watchOnline,
  watchOnlineVisibility,
  watchRoomIndex,
  watchRoomState,
  watchSheetArchive,
  type AccessMode,
  type DisplayMember,
  type OnlineCountScreen,
  type OnlineCountVisibility,
  type RoomInfo,
  type RoomState,
  type SheetArchive
} from './rooms';

@Component({
  selector: 'class-pulse-teacher',
  imports: [FormsModule, DatePipe, RouterLink, QuestionLibraryComponent, RoomActivitiesComponent, RoomListComponent],
  templateUrl: './teacher.html'
})
export class TeacherComponent {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly injector = inject(Injector);
  private readonly drive = new DriveSession();
  private readonly permissionStep = viewChild<ElementRef<HTMLDetailsElement>>('permissionStep');
  private readonly createDialog = viewChild<ElementRef<HTMLDialogElement>>('createDialog');
  private readonly roomList = viewChild(RoomListComponent);
  private session?: ProjectSession;
  private stopAuth?: () => void;
  private stopWorkspace: Array<() => void> = [];
  private stopRoom: Array<() => void> = [];
  private inviteTimer?: ReturnType<typeof setTimeout>;
  private workspaceScope = '';
  private tab: WorkspaceTab = {};
  private destroyed = false;

  readonly settings = signal<TeacherSettings | null>(loadSettings());
  readonly user = signal<User | null>(null);
  readonly owner = signal(false);
  readonly checkingOwner = signal(false);
  readonly ownerCheckError = signal('');
  readonly setupOpen = signal(false);
  readonly busy = signal('');
  readonly error = signal('');
  readonly message = signal('');
  readonly connected = signal(false);
  readonly driveAccount = signal<string | undefined>(undefined);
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
  readonly onlineVisibility = signal<OnlineCountVisibility | null>(null);
  readonly members = signal<DisplayMember[]>([]);
  readonly sheetArchive = signal<SheetArchive | null>(null);
  readonly sheetCurrent = computed(() => archiveIsCurrent(this.sheetArchive(), this.state()));
  readonly roomKey = signal('');
  readonly inviteUrl = signal('');
  readonly inviteExpiresAt = signal<number | undefined>(undefined);
  readonly inviteExpired = signal(false);
  readonly qr = signal('');
  readonly phaseLabel = phaseLabel;
  readonly websiteDomain = window.location.hostname;
  readonly rulesText = JSON.stringify(databaseRules, null, 2);
  readonly rulesCopyStatus = signal<'idle' | 'copied' | 'error'>('idle');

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
    const settings = this.settings();
    if (settings) this.useSettings(settings);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.stopAuth?.();
      this.clearWorkspace();
      this.clearDrive();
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
    if (!session) return;
    await this.run('login', async () => {
      const {user, driveToken} = await signInTeacherGoogle(session.auth);
      if (this.destroyed || this.session !== session || session.auth.currentUser?.uid !== user.uid) return;
      this.clearDrive();
      if (!driveToken || !user.email) {
        this.message.set('Google 登入成功。請在 Google 同意畫面允許 Drive 權限，以便儲存房間紀錄。');
        return;
      }
      try {
        const account = await this.drive.connect(driveToken, user.email);
        if (account) {
          this.driveAccount.set(account);
          this.message.set('Google 登入與 Drive 授權已完成。');
        }
      } catch (error) {
        if (!this.destroyed && this.session === session && session.auth.currentUser?.uid === user.uid) {
          this.error.set('Google 登入成功。' + errorText(error));
        }
      }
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

  showCreateRoom(): void {
    this.error.set('');
    this.createDialog()?.nativeElement.showModal();
  }

  showRoomList(open: boolean): void {
    this.libraryOpen.set(false);
    this.roomListOpen.set(open);
    afterNextRender({write: () => document.getElementById(open ? 'rooms-title' : 'selected-title')?.focus()}, {injector: this.injector});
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
      watchMembers(session.db, id, members => this.members.set(displayRoomMembers(members)), reportError),
      watchOnline(session.db, id, count => this.online.set(count), reportError),
      watchOnlineVisibility(session.db, id, value => this.onlineVisibility.set(value), reportError),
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
      const qr = await toDataURL(url, {width: 360, margin: 3, errorCorrectionLevel: 'M'});
      if (this.selected() === room) this.qr.set(qr);
    } catch (reason) {
      reportError(reason);
    }
  }

  async chooseRoom(room: RoomListEntry): Promise<void> {
    this.showRoomList(false);
    await this.selectRoom(room.id, room.info);
  }

  async transition(phase: 'active' | 'ended'): Promise<void> {
    const session = this.session;
    const room = this.selected();
    if (!session || !room) return;
    await this.run(phase, () => changePhase(session.db, room.id, phase));
  }

  async changeOnlineVisibility(screen: OnlineCountScreen, checkbox: HTMLInputElement): Promise<void> {
    const room = this.selected();
    const session = this.session;
    if (!room || !session) return;
    await this.run('onlineVisibility', async () => {
      try {
        await setOnlineVisibility(session.db, room.id, screen, checkbox.checked);
      } catch (reason) {
        if (/permission.denied/i.test(String(reason))) throw new Error('無法儲存人數設定。請從設定指南複製最新版資料庫規則，在 Firebase 發布後重試。');
        throw reason;
      }
    });
    if (this.selected() === room) checkbox.checked = this.onlineVisibility()?.[screen] === true;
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

  async copyRules(): Promise<void> {
    this.rulesCopyStatus.set('idle');
    try {
      await navigator.clipboard.writeText(this.rulesText);
      this.rulesCopyStatus.set('copied');
    } catch {
      this.rulesCopyStatus.set('error');
    }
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
    this.clearDrive();
    this.session = session;
    this.user.set(null);
    this.checkingOwner.set(true);
    this.stopAuth = onAuthStateChanged(session.auth, user => {
      if (this.session !== session || this.destroyed) return;
      const previous = this.user();
      if (!user || (previous && previous.uid !== user.uid)) this.clearDrive();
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
        watchConnection(session.db, value => this.connected.set(value)),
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
    for (const stop of this.stopRoom.splice(0)) stop();
    clearTimeout(this.inviteTimer);
    this.selected.set(null);
    this.state.set(null);
    this.members.set([]);
    this.online.set(0);
    this.onlineVisibility.set(null);
    this.sheetArchive.set(null);
    this.roomKey.set('');
    this.inviteUrl.set('');
    this.inviteExpiresAt.set(undefined);
    this.inviteExpired.set(false);
    this.qr.set('');
  }

  private forgetSelectedRoom(id: string): void {
    if (this.selected()?.id === id) this.clearRoom();
    if (this.tab.roomId === id) {
      this.tab.roomId = undefined;
      saveWorkspaceTab(this.workspaceScope, this.tab);
    }
  }

  private clearWorkspace(): void {
    for (const stop of this.stopWorkspace.splice(0)) stop();
    this.clearRoom();
    this.owner.set(false);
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

  private clearDrive(): void {
    this.drive.clear();
    this.driveAccount.set(undefined);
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
