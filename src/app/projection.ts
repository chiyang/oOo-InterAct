import {ProjectionSurface} from './projection-surface';
import {AnalysisLink} from './analysis-link';
import {Component, computed, DestroyRef, ElementRef, effect, inject, signal, viewChild} from '@angular/core';
import {Location} from '@angular/common';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {onAuthStateChanged} from 'firebase/auth';
import {get, ref} from 'firebase/database';
import {toDataURL} from 'qrcode';
import {OnlineCountComponent} from './online-count';
import {loadSettings, makeRoomKey} from './config';
import {connectProject, errorText, type ProjectSession} from './firebase';
import {checkOwner, projectRoster, watchProjectedRoster, roomPath, roomToken, watchInvite, watchProjectedQr, watchRoomState, type RoomState} from './rooms';

@Component({
  selector: 'class-pulse-projection',
  imports: [ProjectionSurface, OnlineCountComponent, RouterLink],
  templateUrl: './projection.html'
})
export class ProjectionComponent {
  readonly analysis=new AnalysisLink();
  readonly rosterVisible=signal(false);
  async toggleRoster() {
    const room=this.context();
    if (!room) return;
    try { await projectRoster(room.db,room.roomId,!this.rosterVisible()); }
    catch(e) { this.error.set(errorText(e)); }
  }
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  readonly context = signal<{db: ProjectSession['db']; roomId: string} | null>(null);
  readonly title = signal('');
  readonly state = signal<RoomState | null>(null);
  private readonly inviteQr = signal<{src: string; expiresAt: number} | null>(null);
  private readonly projectedQrUntil = signal<number | null>(null);
  private readonly qrDialog = viewChild<ElementRef<HTMLDialogElement>>('qrDialog');
  readonly projectedQr = computed(() => {
    const invite = this.inviteQr(), state = this.state();
    return state && state.phase !== 'ended' && invite && invite.expiresAt === this.projectedQrUntil() ? invite.src : '';
  });
  readonly error = signal('');
  constructor() {
    effect(cleanup=>{
      this.rosterVisible.set(false);
      const room=this.context();
      if(room) cleanup(watchProjectedRoster(room.db,room.roomId,value=>this.rosterVisible.set(value)));
    });
    // Keep the question mounted so closing the overlay preserves its position and timer.
    effect(() => {
      const dialog = this.qrDialog()?.nativeElement;
      if (dialog && !dialog.open) dialog.showModal();
    });
    const route = inject(ActivatedRoute);
    const destroyRef = inject(DestroyRef);
    let generation = 0;
    let stopAuth: (() => void) | undefined;
    let stopRoom: (() => void) | undefined;
    let stopInvite: (() => void) | undefined;
    let stopQr: (() => void) | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const clearRoom = () => {
      stopRoom?.();
      stopRoom = undefined;
      stopInvite?.();
      stopInvite = undefined;
      stopQr?.();
      stopQr = undefined;
      clearTimeout(expiry);
      this.analysis.close();
      this.context.set(null);
      this.state.set(null);
      this.title.set('');
      this.inviteQr.set(null);
      this.projectedQrUntil.set(null);
    };
    const subscription = route.queryParamMap.subscribe(params => {
      ++generation;
      stopAuth?.();
      clearRoom();
      this.error.set('');
      const roomId = params.get('room') ?? '';
      const settings = loadSettings();
      if (!settings || !/^[a-f0-9]{32}$/.test(roomId)) {
        this.error.set('請從活動工作台開啟房間的投影畫面。');
        return;
      }
      try {
        const session = connectProject(settings.firebase, 'teacher');
        stopAuth = onAuthStateChanged(session.auth, user => {
          const version = ++generation;
          clearRoom();
          this.error.set('');
          const report = (reason: unknown) => {
            if (version === generation) this.error.set(errorText(reason));
          };
          const show = async () => {
            if (!user || !await checkOwner(session.db, user.uid)) throw new Error('請在投影裝置上登入這個房間的管理帳號。');
            if (version !== generation) return;
            const info = await get(ref(session.db, roomPath(roomId) + '/info'));
            if (!info.exists()) throw new Error('找不到這個房間。');
            if (version !== generation) return;
            this.title.set(info.child('title').val());
            this.context.set({db: session.db, roomId});
            this.analysis.connect(session.db,roomId);
            stopQr = watchProjectedQr(session.db, roomId, until => this.projectedQrUntil.set(until));
            stopRoom = watchRoomState(session.db, roomId, state => {
              if (!state) {
                clearRoom();
                this.error.set('房間已移除。');
              } else {
                this.state.set(state);
              }
            }, report);
            const token = await roomToken(session.db, roomId);
            const route = this.router.createUrlTree(['/join'], {queryParams: {key: makeRoomKey(settings.firebase, token)}});
            const url = new URL(this.location.prepareExternalUrl(this.router.serializeUrl(route)), document.baseURI).href;
            const qr = await toDataURL(url, {scale: 12, margin: 4, errorCorrectionLevel: 'M'});
            if (version !== generation || !this.context()) return;
            stopInvite = watchInvite(session.db, token, invite => {
              if (version !== generation || !this.context()) return;
              clearTimeout(expiry);
              const remaining = (invite?.expiresAt ?? 0) - Date.now();
              this.inviteQr.set(invite?.roomId === roomId && remaining > 0 ? {src:qr, expiresAt:invite.expiresAt} : null);
              if (remaining > 0) expiry = setTimeout(() => this.inviteQr.set(null), remaining);
            }, reason => { this.inviteQr.set(null); report(reason); });
          };
          void show().catch(report);
        }, reason => this.error.set(errorText(reason)));
      } catch (reason) {
        this.error.set(errorText(reason));
      }
    });
    destroyRef.onDestroy(() => {
      ++generation;
      subscription.unsubscribe();
      stopAuth?.();
      clearRoom();
    });
  }
}
