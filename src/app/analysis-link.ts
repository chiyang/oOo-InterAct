import {computed, signal} from '@angular/core';
import type {Database} from 'firebase/database';
import type {AnalysisSlide} from './analysis-slides';

export interface AnalysisFrame { slide:AnalysisSlide; index:number; total:number }
type Message =
  | {type:'hello'; request:string}
  | {type:'idle'; request:string}
  | {type:'sync'; request:string; run:string; frame:AnalysisFrame|null}
  | {type:'start'; run:string}
  | {type:'stop'; run:string}
  | {type:'class'}
  | {type:'slide'; run:string; frame:AnalysisFrame}
  | {type:'turn'; run:string; step:number};

function channel(db:Database,room:string) {
  if (typeof window==='undefined' || typeof BroadcastChannel==='undefined') return;
  return new BroadcastChannel(['ooo-analysis',db.app.options.projectId,room].join('/'));
}

// A classroom action takes the projector back, without writing analytics data to the room.
export function returnToClass(db:Database, room:string) {
  const link=channel(db,room);
  link?.postMessage({type:'class'});
  link?.close();
}

// Capture a new presentation while Google authorization is still in progress.
export function watchDisplayChanges(db:Database,room:string,changed:()=>void) {
  const link=channel(db,room);
  if (link) link.onmessage=({data}:MessageEvent<Message>)=>{
    if (data.type==='start' || data.type==='class' || data.type==='stop') changed();
  };
  return ()=>link?.close();
}

export class AnalysisLink {
  private link?:BroadcastChannel;
  private request?:string;
  private run?:string;
  private pending?:symbol;
  readonly preparing=signal(false);
  readonly waiting=signal(false);
  readonly showVisitorNames=signal(false);
  readonly frame=signal<AnalysisFrame|null>(null);
  readonly sending=signal(false);
  readonly active=computed(()=>this.sending() || !!this.frame());
  readonly index=signal(0);
  readonly available=signal(false);

  connect(db:Database,room:string) {
    this.close();
    const link=channel(db,room);
    if (!link) return;
    this.link=link;
    this.available.set(true);
    link.onmessage=({data}:MessageEvent<Message>)=>{
      if (this.link!==link) return;
      switch (data.type) {
        case 'hello':
          if (this.sending() && this.run) {
            link.postMessage({type:'sync',request:data.request,run:this.run,frame:this.frame()});
          } else if (this.waiting()) {
            link.postMessage({type:'idle',request:data.request});
          }
          break;
        case 'idle':
          if (this.request && data.request===this.request && !this.run) this.waiting.set(true);
          break;
        case 'sync':
          // Only a newly opened or restored tab can join a projection already in progress.
          if (this.request && data.request===this.request && data.run) {
            this.request=undefined;
            this.waiting.set(false);
            this.run=data.run;
            this.frame.set(data.frame);
          }
          break;
        case 'start':
          this.clear();
          this.run=data.run;
          break;
        case 'stop':
          if (!this.run || data.run===this.run) this.clear(true);
          break;
        case 'class':
          this.clear();
          break;
        case 'slide':
          // A delayed update after stop must never switch the projector back to analytics.
          if (this.run && data.run===this.run && !this.sending()) this.frame.set(data.frame);
          break;
        case 'turn':
          if (this.sending() && data.run===this.run) this.turn(data.step);
          break;
      }
    };
    this.requestFrame();
    window.addEventListener('pagehide',this.leave);
    window.addEventListener('pageshow',this.restore);
  }

  private requestFrame() {
    this.request=crypto.randomUUID();
    this.link?.postMessage({type:'hello',request:this.request});
  }

  async present(prepare:()=>Promise<void>) {
    if (!this.link || this.active() || this.preparing()) return false;
    const token=this.pending=Symbol();
    this.preparing.set(true);
    try {
      await prepare();
      // Another classroom action, room change or tab can supersede this request.
      if (token!==this.pending) return false;
      this.start();
      return true;
    } finally {
      if (token===this.pending) {
        this.pending=undefined;
        this.preparing.set(false);
      }
    }
  }

  start() {
    if (!this.link || this.sending()) return;
    this.clear();
    this.run=crypto.randomUUID();
    this.link.postMessage({type:'start',run:this.run});
    this.sending.set(true);
  }

  show(frame:AnalysisFrame) {
    if (!this.sending() || !this.run) return;
    this.frame.set(frame);
    this.link?.postMessage({type:'slide',run:this.run,frame});
  }

  turn(step:number) {
    const frame=this.frame();
    if (!frame || !this.run) return;
    if (this.sending()) this.index.set(Math.max(0,Math.min(frame.index+step,frame.total-1)));
    else this.link?.postMessage({type:'turn',run:this.run,step});
  }

  private clear(waiting=false) {
    this.pending=undefined;
    this.preparing.set(false);
    this.waiting.set(waiting);
    this.request=undefined;
    this.run=undefined;
    this.sending.set(false);
    this.frame.set(null);
    this.index.set(0);
  }

  stop() {
    if (!this.run) return;
    this.link?.postMessage({type:'stop',run:this.run});
    this.clear(true);
  }

  private readonly leave=()=>{ if (this.sending()) this.stop(); };
  private readonly restore=(event:PageTransitionEvent)=>{
    if (!event.persisted) return;
    this.clear();
    this.requestFrame();
  };

  close() {
    if (!this.link) return;
    this.leave();
    window.removeEventListener('pagehide',this.leave);
    window.removeEventListener('pageshow',this.restore);
    this.clear();
    this.link.close();
    this.link=undefined;
    this.available.set(false);
    this.showVisitorNames.set(false);
  }
}
