import {Component, DestroyRef, inject, signal} from '@angular/core';
import {Location} from '@angular/common';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {onAuthStateChanged} from 'firebase/auth';
import {get, ref} from 'firebase/database';
import {toDataURL} from 'qrcode';
import {AudienceActivityComponent} from './audience-activity';
import {OnlineCountComponent} from './online-count';
import {loadSettings, makeRoomKey} from './config';
import {connectProject, errorText, type ProjectSession} from './firebase';
import {checkOwner, phaseLabel, roomPath, roomToken, watchInvite, watchRoomState, type RoomState} from './rooms';

@Component({
  selector: 'class-pulse-projection',
  imports: [AudienceActivityComponent, OnlineCountComponent, RouterLink],
  templateUrl: './projection.html'
})
export class ProjectionComponent {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  readonly context = signal<{db: ProjectSession['db']; roomId: string} | null>(null);
  readonly title = signal('');
  readonly state = signal<RoomState | null>(null);
  readonly qr = signal('');
  readonly inviteUrl = signal('');
  readonly error = signal('');
  readonly labels = phaseLabel;

  constructor() {
    const route = inject(ActivatedRoute);
    const destroyRef = inject(DestroyRef);
    let generation = 0;
    let stopAuth: (() => void) | undefined;
    let stopRoom: (() => void) | undefined;
    let stopInvite: (() => void) | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const clearRoom = () => {
      stopRoom?.();
      stopRoom = undefined;
      stopInvite?.();
      stopInvite = undefined;
      clearTimeout(expiry);
      this.context.set(null);
      this.state.set(null);
      this.title.set('');
      this.qr.set('');
      this.inviteUrl.set('');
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
            if (!user || !await checkOwner(session.db, user.uid)) throw new Error('請先在同一瀏覽器登入這個房間的管理帳號。');
            if (version !== generation) return;
            const info = await get(ref(session.db, roomPath(roomId) + '/info'));
            if (!info.exists()) throw new Error('找不到這個房間。');
            if (version !== generation) return;
            this.title.set(info.child('title').val());
            this.context.set({db: session.db, roomId});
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
            const qr = await toDataURL(url, {width: 360, margin: 3, errorCorrectionLevel: 'M'});
            if (version !== generation || !this.context()) return;
            stopInvite = watchInvite(session.db, token, invite => {
              if (version !== generation || !this.context()) return;
              clearTimeout(expiry);
              const remaining = (invite?.expiresAt ?? 0) - Date.now();
              this.inviteUrl.set(remaining > 0 ? url : '');
              this.qr.set(remaining > 0 ? qr : '');
              if (remaining > 0) expiry = setTimeout(() => {
                this.inviteUrl.set('');
                this.qr.set('');
              }, remaining);
            }, report);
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
