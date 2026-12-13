import {computed, signal} from '@angular/core';
import {child, onDisconnect, onValue, ref, remove, set, type Database, type DatabaseReference} from 'firebase/database';
import {replaceRoomDisplay} from './activity-session';
import {analysisPath, roomPath} from './rooms';
import type {AnalysisSlide} from './analysis-slides';

export interface AnalysisFrame { slide:AnalysisSlide; index:number; total:number }

// An AI request awaiting authorization must not replace a newer presentation.
export function watchDisplayChanges(db: Database, room: string, changed: () => void) {
  const stops = ['analysisProjection', 'feedbackReplay', 'answerShowcase/id', 'speedLeaderboard/cutoff', 'aiAnswer/id'].map(key => {
    let ready = false;
    return onValue(ref(db, roomPath(room) + '/' + key), () => {
      if (ready) changed();
      ready = true;
    }, changed);
  });
  return () => stops.forEach(stop => stop());
}

// Only the room owner can read the current, projection-safe slide. A run without
// a slide means "waiting"; removing the entire node gives control back to class.
export class AnalysisLink {
  private connection?: {db: Database; room: string; address: DatabaseReference};
  private unsubscribe?: () => void;
  private run?: string;
  private owner?: string;
  private disconnect?: ReturnType<typeof onDisconnect>;
  private encoded?: string;
  readonly preparing = signal(false);
  readonly waiting = signal(false);
  readonly showVisitorNames = signal(false);
  readonly frame = signal<AnalysisFrame | null>(null);
  readonly sending = signal(false);
  readonly active = computed(() => !!this.frame());
  readonly index = signal(0);
  readonly available = signal(false);
  readonly error = signal('');

  connect(db: Database, room: string) {
    this.close();
    const address = ref(db, analysisPath(room));
    this.connection = {db, room, address};
    this.unsubscribe = onValue(address, snapshot => {
      if (address !== this.connection?.address) return;
      const run: string | null = snapshot.child('run').val();
      const slide = run && snapshot.child(run).val();
      if (this.owner && (run !== this.owner || !slide) && !this.preparing()) this.release();
      this.run = run ?? undefined;
      this.waiting.set(!!run && !slide);
      this.sending.set(!!slide && run === this.owner);
      if (this.encoded !== slide?.frame) {
        this.encoded = slide?.frame;
        try {
          this.frame.set(slide ? JSON.parse(slide.frame) : null);
          this.error.set('');
        } catch {
          this.frame.set(null);
          this.error.set('無法讀取分析畫面，請重新投影。');
        }
      }
      if (slide && run === this.owner && typeof slide.target === 'number') this.index.set(slide.target);
      this.available.set(true);
    }, () => {
      this.frame.set(null);
      this.sending.set(false);
      this.error.set('無法連接分析投影，請確認房間管理權限。');
    });
  }

  async present(first: AnalysisFrame) {
    const connection = this.connection;
    if (!connection || this.active() || this.preparing()) return;
    const {db, room, address} = connection;
    const run = crypto.randomUUID().replaceAll('-', '');
    const disconnect = this.disconnect = onDisconnect(child(address, run));
    this.error.set('');
    this.preparing.set(true);
    this.index.set(0);
    try {
      // The disconnect handler belongs only to this run. An old tab cannot clear a newer one.
      await disconnect.remove();
      if (connection !== this.connection || this.active()) return;
      this.owner = run;
      await replaceRoomDisplay(db, room, undefined, {
        run, frame: JSON.stringify(first),
        canPresent: () => connection === this.connection && !this.active()
      });
    } catch {
      if (connection === this.connection) this.error.set('無法投影分析，請確認連線並發布最新版 Firebase 規則。');
    } finally {
      if (connection === this.connection) {
        this.preparing.set(false);
        if (!this.sending()) this.release();
      }
    }
  }

  show(frame: AnalysisFrame) {
    if (!this.sending() || !this.run) return;
    const encoded = JSON.stringify(frame);
    if (encoded === this.encoded) return;
    this.write(this.run, {frame: encoded});
  }

  turn(step: number) {
    const frame = this.frame();
    if (!frame || !this.run) return;
    const target = Math.max(0, Math.min(frame.index + step, frame.total - 1));
    if (this.sending()) this.index.set(target);
    else this.write(this.run + '/target', target);
  }

  private write(path: string, value: unknown) {
    const address = this.connection?.address, run = this.run;
    if (!address) return;
    void set(child(address, path), value).catch(() => {
      if (this.connection?.address === address && this.run === run && this.active()) this.error.set('分析投影未同步，請確認連線。');
    });
  }

  stop() {
    if (this.run && this.active()) this.write(this.run, null);
  }

  private release() {
    this.owner = undefined;
    void this.disconnect?.cancel().catch(() => {});
    this.disconnect = undefined;
  }

  close() {
    this.unsubscribe?.();
    if (this.connection && this.owner) {
      const disconnect = this.disconnect;
      void remove(child(this.connection.address, this.owner)).then(() => disconnect?.cancel()).catch(() => {});
    } else {
      this.release();
    }
    this.connection = undefined;
    this.disconnect = undefined;
    this.unsubscribe = undefined;
    this.run = this.owner = this.encoded = undefined;
    this.sending.set(false);
    this.preparing.set(false);
    this.waiting.set(false);
    this.frame.set(null);
    this.index.set(0);
    this.available.set(false);
    this.showVisitorNames.set(false);
    this.error.set('');
  }
}
