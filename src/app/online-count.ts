import {Component, effect, input, signal} from '@angular/core';
import type {Database} from 'firebase/database';
import {watchConnection, watchOnline, watchOnlineVisibility, type OnlineCountScreen} from './rooms';

@Component({
  selector: 'class-pulse-online-count',
  template: `@if (connected() && count() !== null) {
    <span class="online-count">目前在線 <strong>{{ count() }}</strong> 人</span>
  }`
})
export class OnlineCountComponent {
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly screen = input.required<OnlineCountScreen>();
  readonly count = signal<number | null>(null);
  readonly connected = signal(false);

  constructor() {
    effect(onCleanup => {
      const db = this.database();
      const room = this.roomId();
      const screen = this.screen();
      let stopCount: (() => void) | undefined;
      const hide = () => {
        stopCount?.();
        stopCount = undefined;
        this.count.set(null);
      };
      const stopConnection = watchConnection(db, value => this.connected.set(value));
      const stopVisibility = watchOnlineVisibility(db, room, settings => {
        if (settings[screen] !== true) hide();
        else if (!stopCount) stopCount = watchOnline(db, room, count => this.count.set(count), hide);
      }, hide);
      onCleanup(() => { stopConnection(); stopVisibility(); hide(); this.connected.set(false); });
    });
  }
}
