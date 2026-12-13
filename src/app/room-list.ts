import {RouterLink} from '@angular/router';
import {DatePipe} from '@angular/common';
import {Component, computed, effect, input, linkedSignal, output, signal} from '@angular/core';
import type {Database} from 'firebase/database';
import {loadHiddenRoomIds, roomVisibilityPrefix, saveRoomVisibility} from './config';
import type {Courses} from './courses';
import {phaseLabel, watchRoomState, watchSheetArchive, type Phase, type RoomInfo} from './rooms';

export interface RoomListEntry {
  id: string;
  info: RoomInfo;
}

interface RoomSummary {
  phase?: Phase;
  archived?: boolean;
}

const roomsPerPage = 5;

@Component({
  selector: 'class-pulse-room-list',
  imports: [DatePipe, RouterLink],
  templateUrl: './room-list.html'
})
export class RoomListComponent {
  readonly rooms = input.required<readonly RoomListEntry[]>();
  readonly courses = input.required<Courses>();
  readonly courseOptions = input.required<readonly {id: string; name: string}[]>();
  readonly workspace = input<{db: Database; scope: string} | null>(null);
  readonly selectedId = input<string>();
  readonly busy = input(false);
  readonly roomOpened = output<RoomListEntry>();

  private readonly hiddenIds = signal<ReadonlySet<string>>(new Set());
  readonly showHidden = signal(false);
  readonly searchText = signal('');
  readonly courseFilter = signal('');
  readonly summaries = signal<Record<string, RoomSummary>>({});
  readonly visibilityMessage = signal('');
  readonly phaseLabel = phaseLabel;

  readonly matchingRooms = computed(() => {
    const query = this.searchText().trim().normalize('NFKC').toLowerCase();
    const hidden = this.hiddenIds();
    const showHidden = this.showHidden();
    const course = this.courseFilter();
    return this.rooms().filter(room => hidden.has(room.id) === showHidden &&
      (!course || (room.info.courseId ?? 'uncategorized') === course) &&
      (!query || room.info.title.normalize('NFKC').toLowerCase().includes(query)));
  });
  readonly pageCount = computed(() => Math.max(1, Math.ceil(this.matchingRooms().length / roomsPerPage)));
  readonly page = linkedSignal<number, number>({
    source: this.pageCount,
    computation: (count, previous) => Math.min(previous?.value ?? 1, count)
  });
  readonly pageRooms = computed(() => {
    const start = (this.page() - 1) * roomsPerPage;
    return this.matchingRooms().slice(start, start + roomsPerPage);
  });
  private readonly visibleIds = computed(() => this.pageRooms().map(room => room.id), {
    equal: (first, second) => first.length === second.length && first.every((id, index) => id === second[index])
  });

  constructor() {
    effect(onCleanup => {
      const workspace = this.workspace();
      this.hiddenIds.set(workspace ? loadHiddenRoomIds(workspace.scope) : new Set());
      this.showRecent();
      if (!workspace) return;
      const prefix = roomVisibilityPrefix(workspace.scope);
      const refresh = (event: StorageEvent) => {
        if (event.key === null || event.key.startsWith(prefix)) this.hiddenIds.set(loadHiddenRoomIds(workspace.scope));
      };
      window.addEventListener('storage', refresh);
      onCleanup(() => window.removeEventListener('storage', refresh));
    });
    effect(onCleanup => {
      const workspace = this.workspace();
      const ids = this.visibleIds();
      this.summaries.set({});
      if (!workspace) return;
      const stops = ids.flatMap(id => [
        watchRoomState(workspace.db, id, state => this.updateSummary(id, {phase: state?.phase}), () => {}),
        watchSheetArchive(workspace.db, id, archive => this.updateSummary(id, {archived: !!archive?.savedAt}), () => {})
      ]);
      onCleanup(() => stops.forEach(stop => stop()));
    });
  }

  search(query: string): void {
    this.searchText.set(query);
    this.page.set(1);
  }

  showRecent(): void {
    this.filterHidden(false);
    this.filterCourse('');
    this.search('');
  }

  filterCourse(id: string): void {
    this.courseFilter.set(id);
    this.page.set(1);
  }

  filterHidden(showHidden: boolean): void {
    this.showHidden.set(showHidden);
    this.page.set(1);
    this.visibilityMessage.set('');
  }

  changePage(offset: number): void {
    this.page.set(Math.min(this.pageCount(), Math.max(1, this.page() + offset)));
  }

  changeVisibility(room: RoomListEntry): void {
    const workspace = this.workspace();
    if (!workspace) return;
    const hidden = !this.showHidden();
    const saved = saveRoomVisibility(workspace.scope, room.id, hidden);
    this.hiddenIds.update(ids => {
      const updated = new Set(ids);
      if (hidden) updated.add(room.id);
      else updated.delete(room.id);
      return updated;
    });
    const message = hidden ? '已移到「已隱藏」。' : '已移回房間清單。';
    this.visibilityMessage.set(saved ? message : message + ' 這次變更只在目前頁面有效。');
  }

  private updateSummary(id: string, summary: RoomSummary): void {
    this.summaries.update(values => ({...values, [id]: {...values[id], ...summary}}));
  }
}
