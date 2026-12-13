import {InjectionToken, signal, type WritableSignal} from '@angular/core';
import type {Member} from './rooms';

export const studentMembership = new InjectionToken<WritableSignal<Member | null>>('Current student membership', {
  providedIn: 'root',
  factory: () => signal<Member | null>(null)
});
