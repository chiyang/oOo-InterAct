import {DatePipe} from '@angular/common';
import {Component, computed, effect, input, signal} from '@angular/core';
import {RouterLink} from '@angular/router';
import {onValue, ref, type Database} from 'firebase/database';
import {lease, lockPath, type TaskInfo, type TaskMode} from './ai-queue';
import {roomPath, watchRoomState} from './rooms';
import type {RoomListEntry} from './room-list';

const labels = {working:'進行中', paused:'已暫停', completed:'已完成'};
const modes = {answer:'AI 回答', assessment:'AI 點評', score:'AI 評分', class:'全班點評', individual:'個人評量'};
type Tasks = Record<string,Record<string,Partial<Record<TaskMode,{info?:TaskInfo;waiting?:Record<string,true>}>>>>;

@Component({
  selector:'ooo-ai-tasks',
  imports:[RouterLink, DatePipe],
  template:`
    <button class="button secondary" type="button" aria-haspopup="dialog" (click)="open.set(true);dialog.showModal()">AI 任務</button>
    <dialog #dialog class="activity-dialog" aria-label="AI 任務" (close)="open.set(false)">
      <div class="detail-heading"><h2>AI 任務</h2>
        <button type="button" class="button subtle" (click)="dialog.close()">關閉</button>
      </div>
      <div class="actions">
        @for (item of filters; track item[0]) {
          <button type="button" class="button secondary" [attr.aria-pressed]="filter()===item[0]"
            (click)="filter.set(item[0])">{{ item[1] }}</button>
        }
      </div>
      <small>每題列出各模式最近一次執行。關閉網頁會停止派送，請到原題確認後再繼續。</small>
      @if (error()) { <p class="notice error" role="alert">部分任務無法讀取，請確認連線與資料庫規則。</p> }
      @for (row of rows(); track row.info.id) {
        <article>
          <strong>{{ row.room.info.title }} · {{ modes[row.mode] }} · {{ labels[row.state] }}</strong>
          <div>{{ row.info.title }}</div>
          <small>{{ row.info.updatedAt | date:'MM/dd HH:mm' }}　完成 {{ row.info.done }} / {{ row.info.total }} {{ row.mode==='assessment' ? '項' : '份' }}
            @if (row.waiting) { · 待審閱 {{ row.waiting }} 份 }
          </small>
          @if (active()[row.room.id]) {
            <a class="text-link" [routerLink]="['/analytics',row.room.id]" [queryParams]="{question:row.key}"
              target="_blank" rel="noopener">前往逐題分析 ↗</a>
          } @else { <small>房間尚未開啟或已結束</small> }
        </article>
      } @empty { <p class="muted">{{ loading() ? '正在讀取任務…' : '目前沒有符合條件的任務。' }}</p> }
    </dialog>
  `,
  styles:`
    dialog[open] {display:grid;gap:12px;width:min(640px,94vw)}
    h2, p {margin:0}
    article {display:grid;gap:6px;border-top:1px solid var(--line);padding-top:12px;overflow-wrap:anywhere}
    [aria-pressed=true] {color:white;background:var(--accent)}
  `
})
export class AITasks {
  readonly database = input.required<Database>();
  readonly rooms = input.required<RoomListEntry[]>();
  readonly labels = labels;
  readonly modes = modes;
  readonly filters = Object.entries({all:'全部',...labels,review:'待審閱'});
  readonly open = signal(false);
  readonly filter = signal('all');
  readonly error = signal(false);
  readonly active = signal<Record<string,boolean>>({});
  private readonly data = signal<Record<string,Tasks>>({});
  readonly loading = computed(()=>Object.keys(this.data()).length<this.rooms().length);
  private readonly lock = signal<{id:string;heartbeat:number}|null>(null);
  private readonly now = signal(Date.now());
  readonly rows = computed(()=>{
    const filter = this.filter(), lock = this.lock();
    return this.rooms().flatMap(room=>Object.entries(this.data()[room.id] ?? {}).flatMap(([round,questions])=>
      Object.entries(questions).flatMap(([question,byMode])=>
        Object.entries(byMode).flatMap(([name,task])=>{
          const info = task.info;
          if (!info) return [];
          const state = info.state==='working' && (lock?.id!==info.id || lock.heartbeat+lease<=this.now()) ? 'paused' : info.state;
          const waiting = name==='assessment' ? Object.keys(byMode.individual?.waiting ?? {}).length : Object.keys(task.waiting ?? {}).length;
          if (filter!=='all' && state!==filter && !(filter==='review' && waiting)) return [];
          return [{room,key:round+'/'+question,mode:name as TaskMode,info,state,waiting}];
        })
      )
    )).sort((a,b)=>b.info.updatedAt-a.info.updatedAt);
  });

  constructor() {
    effect(cleanup=>{
      this.data.set({});
      this.active.set({});
      this.lock.set(null);
      this.error.set(false);
      if (!this.open()) return;
      const db=this.database();
      const fail=()=>this.error.set(true);
      let offset=0;
      const tick=()=>this.now.set(Date.now()+offset);
      const timer=setInterval(tick,3000);
      cleanup(()=>clearInterval(timer));
      cleanup(onValue(ref(db,'.info/serverTimeOffset'),s=>{offset=s.val() ?? 0; tick();},fail));
      cleanup(onValue(ref(db,lockPath),s=>this.lock.set(s.val()),fail));
      // Only open compact, teacher-only indexes. No room replies, prompts or review bodies.
      for (const {id} of this.rooms()) {
        cleanup(watchRoomState(db,id,s=>this.active.update(v=>({...v,[id]:s?.phase==='active'})),fail));
        cleanup(onValue(ref(db,roomPath(id)+'/aiTasks'),s=>this.data.update(v=>({...v,[id]:s.val() ?? {}})),fail));
      }
    });
  }
}
