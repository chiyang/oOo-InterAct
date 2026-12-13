import {Component, computed, effect, input, signal} from '@angular/core';
import {onValue, ref, type Database} from 'firebase/database';
import {watchOwnReply, watchPublishedActivity, type ActivityResponse, type PublishedActivity} from './activity-session';
import {quizReportRow, type QuizReport} from './quiz-report';
import {roomPath} from './rooms';

@Component({
  selector: 'ooo-my-quiz-reports',
  templateUrl: './my-quiz-reports.html',
  styleUrl: './my-quiz-reports.css'
})
export class MyQuizReports {
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly uid = input.required<string>();
  readonly currentId = input<string | null>();
  readonly reports = signal<QuizReport[]>([]);
  readonly expanded = signal(false);
  readonly selection = signal('');
  readonly current = computed(() => this.reports().find(r => r.finalId === this.currentId()));
  readonly selected = computed(() => this.reports().find(r => r.finalId === this.selection()) ?? this.current() ?? this.reports()[0]);
  readonly rows = signal<Record<string, ReturnType<typeof quizReportRow>>>({});
  readonly rounds = computed(() => Object.entries(this.selected()?.rounds ?? {}).sort((a, b) => a[1] - b[1]));

  constructor() {
    effect(cleanup => {
      const path = roomPath(this.roomId()) + '/quizReports/' + this.uid();
      this.reports.set([]);
      cleanup(onValue(ref(this.database(), path), snapshot => {
        const reports: QuizReport[] = Object.values(snapshot.val() ?? {});
        this.reports.set(reports.sort((a, b) => b.closedAt - a.closedAt));
      }, () => this.reports.set([])));
    });
    effect(() => {
      this.currentId();
      this.expanded.set(false);
      this.selection.set('');
    });
    effect(cleanup => {
      this.rows.set({});
      if (!this.expanded()) return;
      const db = this.database(), room = this.roomId(), uid = this.uid();
      // Subscribe only while open so a change to the published key also updates this table.
      for (const [id] of this.rounds()) {
        let question: PublishedActivity | null | undefined, reply: ActivityResponse | null | undefined;
        const fail = () => this.rows.update(rows => ({...rows, [id]: null}));
        const refresh = () => {
          if (question === undefined || reply === undefined) return;
          const row = question && quizReportRow(id, question, reply);
          this.rows.update(rows => ({...rows, [id]: row}));
        };
        cleanup(watchPublishedActivity(db, room, id, value => { question = value; refresh(); }, fail));
        cleanup(watchOwnReply(db, room, id, uid, value => { reply = value; refresh(); }, fail));
      }
    });
  }

  toggle() {
    this.selection.set('');
    this.expanded.update(open => !open);
  }
}
