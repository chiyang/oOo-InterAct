import {onValue, ref, set, type Database} from 'firebase/database';
import {projectionScrollPath, watchConnection} from './rooms';

export type ScrollArea = 'main' | 'roster';
export interface ScrollPosition {view: string; ratio: number}
const scrollIdleMs = 300;

// Store progress through the scrollable range. Pixels differ between the preview and projectors.
export function followScroll(box: HTMLElement, content: HTMLElement, view: string,
  subscribe: (read: (value: ScrollPosition | null) => void) => () => void,
  publish: (value: ScrollPosition) => void) {
  let ratio = 0, applied = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const range = () => Math.max(0, box.scrollHeight - box.clientHeight);
  const apply = () => {
    box.scrollTop = ratio * range();
    // Read the actual position after browser rounding, so remote scrolls never echo.
    applied = box.scrollTop;
  };
  const flush = () => {
    timer = undefined;
    publish({view, ratio});
  };
  const scroll = () => {
    const extent = range();
    if (!extent || Math.abs(box.scrollTop - applied) < 0.5) return;
    applied = box.scrollTop;
    ratio = Math.max(0, Math.min(1, applied / extent));
    // Wait for the wheel or trackpad (including inertia) to settle before writing.
    clearTimeout(timer);
    timer = setTimeout(flush, scrollIdleMs);
  };
  apply();
  const stop = subscribe(value => {
    if (timer !== undefined || !value || value.view !== view || !Number.isFinite(value.ratio)) return;
    ratio = Math.max(0, Math.min(1, value.ratio));
    apply();
  });
  const observer = new ResizeObserver(apply);
  observer.observe(box);
  observer.observe(content);
  box.addEventListener('scroll', scroll, {passive: true});
  return () => {
    clearTimeout(timer);
    observer.disconnect();
    box.removeEventListener('scroll', scroll);
    stop();
  };
}

export function syncProjectionScroll(db: Database, room: string, area: ScrollArea, view: string,
  box: HTMLElement, content: HTMLElement, failed: () => void) {
  // Keep scroll updates out of the room snapshots used for reports and grading.
  const address = ref(db, projectionScrollPath(room) + '/' + area);
  let connected = false, closed = false;
  const disconnect = watchConnection(db, value => connected = value);
  const stop = followScroll(box, content, view, read =>
    onValue(address, snapshot => read(snapshot.val()), failed), value => {
    if (!connected) return;
    void set(address, value).catch(() => { if (!closed) failed(); });
  });
  return () => {
    closed = true;
    stop();
    disconnect();
  };
}
