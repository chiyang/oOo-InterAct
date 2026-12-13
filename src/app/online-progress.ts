import {onValue, ref, set, type Database} from 'firebase/database';
import {watchProgressBaseline, watchReplies} from './activity-session';
import {roomPath} from './rooms';

export interface OnlineProgress {count: number; total: number}

const progressPath = (room: string, id: string) => roomPath(room) + '/onlineProgress/' + id;

export function watchOnlineProgress(db: Database, room: string, id: string, receive: (value: OnlineProgress | null) => void) {
  return onValue(ref(db, progressPath(room, id)), snapshot => receive(snapshot.val()), () => receive(null));
}

// Each room seat may have multiple connections. Only the teacher joins the seat
// keys to reply owners, and only the two counts are sent to participants.
export function shareOnlineProgress(db: Database, room: string, id: string, error: (reason: Error) => void) {
  let stops: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    stops.forEach(stop => stop());
    stops = [];
  };
  const visibility = watchProgressBaseline(db, room, baseline => {
    clear();
    if (baseline === null) return;
    let seats: string[] | undefined, owners: Record<string, string> | undefined, submitted: Set<string> | undefined;
    let last: OnlineProgress | undefined;
    const publish = () => {
      timer = undefined;
      if (!seats || !owners || !submitted) return;
      const total = seats.length;
      let count = 0;
      for (const seat of seats) if (submitted.has(owners[seat])) count++;
      if (last?.total === total && last.count === count) return;
      last = {count, total};
      void set(ref(db, progressPath(room, id)), last).catch(reason => {
        if (stops.length) error(reason);
      });
    };
    const schedule = () => { timer ??= setTimeout(publish, 100); };
    stops = [
      onValue(ref(db, roomPath(room) + '/onlineSeats'), snapshot => {
        seats = Object.keys(snapshot.val() ?? {});
        schedule();
      }, error),
      onValue(ref(db, roomPath(room) + '/presenceOwners'), snapshot => {
        owners = snapshot.val() ?? {};
        schedule();
      }, error),
      watchReplies(db, room, id, replies => {
        submitted = new Set(Object.keys(replies));
        schedule();
      }, error)
    ];
  }, error);
  return () => { visibility(); clear(); };
}
