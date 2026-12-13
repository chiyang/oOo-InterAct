import {ProjectedRoster} from './projected-roster';
import {AnalysisLink} from './analysis-link';
import {AnalysisControls,AnalysisDisplay} from './analysis-display';
import {Component, computed, DestroyRef, ElementRef, HostListener, effect, inject, signal, viewChild} from '@angular/core';
import {Location} from '@angular/common';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {onAuthStateChanged} from 'firebase/auth';
import {get, ref} from 'firebase/database';
import {toDataURL} from 'qrcode';
import {AudienceActivityComponent} from './audience-activity';
import {boardHeight, boardWidth} from './drawing-layer';
import {OnlineCountComponent} from './online-count';
import {loadSettings, makeRoomKey} from './config';
import {connectProject, errorText, type ProjectSession} from './firebase';
import {checkOwner, phaseLabel, projectRoster, watchProjectedRoster, roomPath, roomToken, watchInvite, watchProjectedQr, watchRoomState, type RoomState} from './rooms';

// Measure the actual headings, names and comments before allocating space for drawings.
function fitGallery(stage: HTMLElement, grid: HTMLElement) {
  const drawing = grid.querySelector<HTMLElement>('.drawing-stage');
  const count = grid.childElementCount;
  const maxColumns = Math.max(1, Math.min(count, Math.floor(stage.clientWidth / (drawing ? 240 : 310))));
  const bottom = stage.getBoundingClientRect().top + stage.clientHeight - 4;
  let bestColumns = 1, bestWidth = 0, mostSpace = -Infinity, compactColumns = 1;
  // Disable column breaks just for measurement. Restore pagination for long comments.
  stage.classList.remove('paged');
  // A nonzero height prevents the margins above and below each drawing from collapsing.
  const sampleWidth = 16;
  if (drawing) grid.style.setProperty('--drawing-width', sampleWidth + 'px');
  for (let columns = 1; columns <= maxColumns; columns++) {
    grid.style.setProperty('--work-columns', String(columns));
    const space = bottom - grid.getBoundingClientRect().bottom;
    if (space > mostSpace) {
      mostSpace = space;
      compactColumns = columns;
    }
    if (!drawing) continue;
    const rows = Math.ceil(count / columns);
    const width = Math.floor(Math.min(drawing.parentElement!.clientWidth, sampleWidth + space / rows * boardWidth / boardHeight));
    if (width > bestWidth) {
      bestWidth = width;
      bestColumns = columns;
    }
  }
  // Keep small drawings legible on the next page when everything cannot fit.
  const fits = bestWidth >= 150;
  grid.style.setProperty('--work-columns', String(fits ? bestColumns : compactColumns));
  if (fits) grid.style.setProperty('--drawing-width', bestWidth + 'px');
  else grid.style.removeProperty('--drawing-width');
  grid.classList.toggle('split-work', grid.children[0]?.getBoundingClientRect().bottom > bottom);
  stage.classList.add('paged');
}

@Component({
  selector: 'class-pulse-projection',
  imports: [ProjectedRoster, AnalysisControls, AnalysisDisplay, AudienceActivityComponent, OnlineCountComponent, RouterLink],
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
  readonly labels = phaseLabel;
  readonly audience = viewChild(AudienceActivityComponent);
  private readonly stage = viewChild<unknown, ElementRef<HTMLElement>>('stage',{read:ElementRef});
  readonly pages = signal(1);
  readonly page = signal(1);

  turnPage(step:number) {
    const stage = this.stage()?.nativeElement;
    if (!stage) return;
    this.page.set(Math.max(1, Math.min(this.pages(),this.page()+step)));
    stage.scrollLeft = (this.page()-1)*stage.clientWidth;
  }

  @HostListener('window:keydown',['$event'])
  navigate(event:KeyboardEvent) {
    if ((this.analysis.frame()?.total ?? this.pages()) < 2 || event.altKey || event.metaKey || event.ctrlKey || document.querySelector('dialog[open]')) return;
    if (!['ArrowLeft','ArrowRight','PageUp','PageDown'].includes(event.key)) return;
    event.preventDefault();
    const step=event.key==='ArrowRight' || event.key==='PageDown' ? 1 : -1;
    if(this.analysis.frame()) this.analysis.turn(step);
    else this.turnPage(step);
  }

  constructor() {
    effect(cleanup=>{
      this.rosterVisible.set(false);
      const room=this.context();
      if(room) cleanup(watchProjectedRoster(room.db,room.roomId,value=>this.rosterVisible.set(value)));
    });
    // Keep the question mounted so closing the overlay preserves its page and timer.
    effect(() => {
      const dialog = this.qrDialog()?.nativeElement;
      if (dialog && !dialog.open) dialog.showModal();
    });
    // A fixed-height column flows overflow onto the next page without slicing lines of text.
    effect(cleanup => {
      const stage = this.stage()?.nativeElement;
      if (!stage) return;
      let frame = 0, lastView = '', scrollingFeedback = false;
      const schedule = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          // Keep classroom subscriptions and the current page while analytics covers the stage.
          if (stage.hidden) return;
          const view = stage.querySelector<HTMLElement>('.projected-activity, .answer-gallery, .speed-leaderboard');
          const key = stage.dataset['view'] ?? '';
          // Keep class feedback below its results in the normal document flow.
          const hasFeedback = !!view?.querySelector('.class-feedback, .feedback-progress');
          if (scrollingFeedback && (!hasFeedback || key !== lastView)) window.scrollTo(0, 0);
          scrollingFeedback = hasFeedback;
          if (key !== lastView) this.page.set(1);
          lastView = key;
          const height = Math.floor(window.innerHeight-stage.getBoundingClientRect().top-32);
          if (!view || hasFeedback || height<200 || stage.clientWidth<260) {
            stage.classList.remove('paged');
            if (stage.style.height) stage.style.removeProperty('height');
            stage.scrollLeft = 0;
            this.page.set(1);
            this.pages.set(1);
            return;
          }
          stage.classList.add('paged');
          if (stage.style.height!==height+'px') stage.style.height=height+'px';
          const gallery = stage.querySelector<HTMLElement>('.gallery-grid');
          if (gallery) {
            fitGallery(stage, gallery);
            content.takeRecords(); // Don't re-measure in response to our own layout styles.
          }
          this.pages.set(Math.max(1,Math.round(stage.scrollWidth/stage.clientWidth)));
          this.turnPage(0);
        });
      };
      const content = new MutationObserver(schedule);
      content.observe(stage,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['open','data-view','style']});
      const size = new ResizeObserver(schedule);
      size.observe(stage);
      stage.addEventListener('load',schedule,true);
      window.addEventListener('resize',schedule);
      schedule();
      cleanup(() => {
        cancelAnimationFrame(frame);
        content.disconnect();
        size.disconnect();
        stage.removeEventListener('load',schedule,true);
        window.removeEventListener('resize',schedule);
      });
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
            if (!user || !await checkOwner(session.db, user.uid)) throw new Error('請先在同一瀏覽器登入這個房間的管理帳號。');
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
