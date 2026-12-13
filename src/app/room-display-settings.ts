import {Component, input, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {Database} from 'firebase/database';
import {readRoomDisplay, setProgressVisibility, type RoomDisplay} from './activity-session';
import {errorText} from './firebase';

@Component({
  selector: 'ooo-room-display-settings',
  imports: [FormsModule],
  templateUrl: './room-display-settings.html',
  styles: `
    :host {display:contents}
    dialog {width:min(490px,calc(100% - 20px))}
    h2 {margin:0 0 16px}
    .activity-editor fieldset {display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:0 12px}
    fieldset label.activity-check {width:auto;font-weight:500}
    fieldset + fieldset {padding-top:4px}
    label {margin:0;cursor:pointer;min-height:38px}
    legend,thead th:first-child {font-weight:700;color:var(--accent)}
    table {width:100%;border-collapse:collapse}
    td,th {padding:0;text-align:center}
    th:first-child {text-align:left}
    thead th {padding:8px 0}
    tbody th {font-weight:500}
    tbody tr {border-top:1px solid var(--line)}
    td {width:25%;color:var(--muted)}
    td label {display:flex;justify-content:center;align-items:center;min-height:44px}
    label input[type=checkbox] {width:19px;height:19px;min-height:0;accent-color:var(--accent);margin:0}
    .actions {justify-content:flex-end;margin-block:2px 0}
    @media (max-width:420px) {table {font-size:.92rem}}
  `
})
export class RoomDisplaySettings {
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly disabled = input(false);
  readonly draft = signal<RoomDisplay | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  private original?: RoomDisplay;
  private editingRoom = '';

  async open(dialog: HTMLDialogElement) {
    if (this.busy() || this.disabled()) return;
    const room = this.roomId();
    this.busy.set(true);
    this.error.set('');
    this.draft.set(null);
    try {
      this.original = await readRoomDisplay(this.database(),room);
      this.editingRoom = room;
      this.draft.set(structuredClone(this.original));
    } catch (e) { this.error.set(errorText(e)); }
    finally { this.busy.set(false); }
    if (room === this.roomId() && dialog.isConnected) dialog.showModal();
  }

  async save(dialog: HTMLDialogElement, form: RoomDisplay) {
    const before = this.original;
    if (!before || this.busy() || this.disabled() || this.editingRoom !== this.roomId()) return;
    const changes: Partial<RoomDisplay> = {};
    if (form.submissions !== before.submissions) changes.submissions = form.submissions;
    if (form.optionCounts !== before.optionCounts) changes.optionCounts = form.optionCounts;
    if (form.online.projection !== before.online.projection || form.online.waiting !== before.online.waiting) changes.online = form.online;
    const options = Object.keys(form.results) as (keyof RoomDisplay['results'])[];
    if (options.some(key => form.results[key] !== before.results[key])) changes.results = form.results;
    this.busy.set(true);
    this.error.set('');
    try {
      await setProgressVisibility(this.database(),this.editingRoom,changes);
      dialog.close();
    } catch (e) { this.error.set(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
