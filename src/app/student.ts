import {Component, DestroyRef, inject, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {ActivatedRoute} from '@angular/router';
import {AudienceActivityComponent} from './audience-activity';
import {OnlineCountComponent} from './online-count';
import {studentMembership} from './student-membership';
import {readRoomKey, type InvitationKey} from './config';
import {connectProject, errorText, signInGoogle, visitorUser, type ProjectSession} from './firebase';
import {
  findMember,
  joinRoom,
  memberLabelMaxLength,
  phaseLabel,
  readInvite,
  trackPresence,
  watchConnection,
  watchRoomState,
  type Invite,
  type Member,
  type RoomState
} from './rooms';

@Component({
  selector: 'class-pulse-student',
  imports: [FormsModule, AudienceActivityComponent, OnlineCountComponent],
  templateUrl: './student.html'
})
export class StudentComponent {
  private inviteKey?: InvitationKey;
  private session?: ProjectSession;
  private cleanup: Array<() => void> = [];
  private stopPresence?: () => void;
  private generation = 0;
  private lastKey = '';
  readonly invitation = signal<Invite | null>(null);
  readonly member = inject(studentMembership);
  readonly state = signal<RoomState | null>(null);
  readonly activities = signal<{ db: ProjectSession['db']; roomId: string; uid: string } | null>(null);
  readonly connected = signal(false);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly memberLabelMaxLength = memberLabelMaxLength;
  readonly phaseLabel = phaseLabel;
  visitorName = '';

  constructor() {
    const route = inject(ActivatedRoute);
    const subscription = route.queryParamMap.subscribe(query => {
      const key = query.get('key') ?? '';
      if (this.lastKey !== key) this.visitorName = '';
      this.lastKey = key;
      void this.load(key);
    });
    inject(DestroyRef).onDestroy(() => {
      subscription.unsubscribe();
      ++this.generation;
      this.disconnect();
    });
  }

  retry(): void {
    void this.load(this.lastKey);
  }

  async join(): Promise<void> {
    const session = this.session;
    const invite = this.invitation();
    const key = this.inviteKey;
    if (!session || !invite || !key || this.loading() || this.member()) return;
    const generation = this.generation;
    const guest = invite.mode === 'visitor';
    const name = guest ? this.visitorName : undefined;
    this.loading.set(true);
    this.error.set('');
    try {
      const user = guest ? await visitorUser(session.auth) : await signInGoogle(session.auth);
      if (generation !== this.generation) return;
      const member = await joinRoom(session.db, invite, key.invite, user, name);
      if (generation === this.generation) this.watch(session, invite.roomId, user.uid, member);
    } catch (reason) {
      if (generation === this.generation) this.error.set(errorText(reason));
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  private async load(raw: string): Promise<void> {
    const generation = ++this.generation;
    this.disconnect();
    this.invitation.set(null);
    this.state.set(null);
    this.connected.set(false);
    this.loading.set(true);
    this.error.set('');
    this.session = undefined;
    this.inviteKey = undefined;
    try {
      const key = readRoomKey(raw);
      const visitor = connectProject(key.firebase, 'visitor');
      const google = connectProject(key.firebase, 'student-google');
      await Promise.all([visitor.auth.authStateReady(), google.auth.authStateReady()]);
      let invite: Invite;
      try {
        invite = await readInvite(visitor.db, key.invite);
      } catch {
        if (!google.auth.currentUser) throw new Error('無法開啟邀請。請向活動管理者確認。');
        try {
          invite = await readInvite(google.db, key.invite);
        } catch {
          throw new Error('無法開啟邀請。請向活動管理者確認。');
        }
      }
      if (generation !== this.generation) return;
      const session = invite.mode === 'visitor' ? visitor : google;
      this.inviteKey = key;
      this.session = session;
      this.invitation.set(invite);
      const user = session.auth.currentUser;
      if (user) {
        const seat = await findMember(session.db, invite.roomId, user.uid);
        if (seat && generation === this.generation) this.watch(session, invite.roomId, user.uid, seat);
      }
    } catch (reason) {
      if (generation === this.generation) this.error.set(errorText(reason));
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  private watch(session: ProjectSession, id: string, uid: string, member: Member): void {
    this.member.set(member);
    this.activities.set({db: session.db, roomId: id, uid});
    const generation = this.generation;
    const roomUnavailable = () => {
      if (generation !== this.generation) return;
      this.member.set(null);
      this.invitation.set(null);
      this.state.set(null);
      this.error.set('房間已移除或已無法進入。請向活動管理者確認。');
      queueMicrotask(() => {
        if (generation === this.generation) this.disconnect();
      });
    };
    this.cleanup = [
      watchConnection(session.db, value => this.connected.set(value)),
      watchRoomState(session.db, id, state => {
        if (!state) {
          roomUnavailable();
          return;
        }
        this.state.set(state);
        if (state.phase === 'ended') {
          this.stopPresence?.();
          this.stopPresence = undefined;
        } else if (!this.stopPresence) {
          this.stopPresence = trackPresence(session.db, id, uid, reason => {
            if (this.state()?.phase !== 'ended' && !/permission.denied/i.test(String(reason))) {
              this.error.set(errorText(reason));
            }
          });
        }
      }, reason => {
        if (/permission.denied/i.test(String(reason))) roomUnavailable();
        else this.error.set(errorText(reason));
      })
    ];
  }

  private disconnect(): void {
    this.member.set(null);
    this.activities.set(null);
    for (const stop of this.cleanup.splice(0)) stop();
    this.stopPresence?.();
    this.stopPresence = undefined;
  }
}
