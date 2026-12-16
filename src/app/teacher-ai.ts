import {signal} from '@angular/core';
import {runAnswer, type AnswerRequest} from './ai-answer';
import {GeminiFeedback} from './ai-feedback';
import type {ScoreTarget} from './ai-queue';
import {scoreMedia} from './ai-score-media';
import type {DriveSession} from './drive';
import {runFeedback, type FeedbackRequest} from './feedback-tasks';
import {errorText, isPermissionDenied, type ProjectSession} from './firebase';
import {GeminiRateLimited, GeminiUnavailable, geminiModels} from './gemini-connection';
import {TeacherGoogle} from './teacher-google';

// Lives on the owning page, independent of the selected room, dialog and current question.
export class TeacherAI {
  readonly busy = signal(false);
  readonly model = signal<string>(geminiModels[geminiModels.length-1].name);
  readonly target = signal<ScoreTarget | null>(null);
  readonly title = signal('');
  readonly counts = signal<{taskId:string; done:number; total:number} | null>(null);
  readonly status = signal('');
  readonly error = signal('');
  readonly cancelled = signal(false);
  readonly action = signal('取消點評');
  readonly google:TeacherGoogle;
  private task?: {client?:GeminiFeedback; controller:AbortController; stopped:boolean; answering:boolean};
  constructor(private readonly context:()=>ProjectSession|undefined,private readonly drive:DriveSession,
    private readonly driveChanged:(account?:string)=>void) {
    this.google = new TeacherGoogle(context,drive,driveChanged);
  }

  cancel() {
    if (!this.task) return;
    this.task.stopped = true;
    this.cancelled.set(true);
    if (this.task.answering) {
      this.task.client?.close();
      this.status.set('AI 回答已取消');
      return;
    }
    this.status.set('已停止派發，正在等候已送出的請求完成。');
  }
  disconnect() {
    if (!this.task) return;
    this.task.stopped = true;
    this.cancelled.set(true);
    this.task.controller.abort();
    this.task.client?.close();
  }
  reset() {
    this.disconnect();
    this.google.clear();
    this.model.set(geminiModels[geminiModels.length-1].name);
    this.task = undefined;
    this.busy.set(false);
    this.target.set(null);
    this.title.set('');
    this.counts.set(null);
    this.status.set('');
    this.error.set('');
  }
  async start(request:FeedbackRequest | {answer:AnswerRequest}) {
    const session = this.context();
    const user = session?.auth.currentUser;
    const answering='answer' in request;
    if (!session || !user || this.busy() || this.google.checking() || (!answering && !request.plan.entries.length)) return;
    const controller = new AbortController();
    const current = () => this.context() === session && session.auth.currentUser === user &&
      this.task?.controller === controller && !controller.signal.aborted;
    const task:NonNullable<typeof this.task> = {controller,stopped:false,answering};
    this.task = task;
    const model = answering ? this.model() : request.model;
    const individualCount = answering ? 0 : request.plan.entries.filter(entry=>entry.input.mode==='individual').length;
    const stage = (done:number) => answering ? 'AI 回答' : done >= individualCount && individualCount < request.plan.entries.length
      ? '全班點評' : request.plan.includeScore ? '個人評分' : '個人點評';
    this.model.set(model);
    this.cancelled.set(false);
    this.target.set(answering ? request.answer.target : request.plan.target);
    this.title.set((answering ? request.answer.prompt : request.plan.entries[0].input.prompt).slice(0,35));
    this.action.set(answering ? '取消回答' : '取消點評');
    this.counts.set(null);
    const label = answering ? 'AI 回答' : 'AI 點評';
    this.busy.set(true);
    this.error.set('');
    this.status.set(answering ? 'AI 回答中…' : '準備點評中…');
    let verified = false;
    try {
      if (answering) await this.google.authorizeForAssessment();
      const needsDrive = !answering && request.plan.entries.some(e=>e.input.images.some(image=>!image.ink));
      await this.google.ensure(needsDrive);
      if (!current()) return;
      if (task.stopped) { this.status.set(label+'已取消。'); return; }
      const access = this.google.access(current);
      const client = task.client = new GeminiFeedback(access);
      await client.connect();
      verified = true;
      if (answering) {
        await runAnswer(session.db,request.answer,{
          current:access.current,cancelled:()=>task.stopped,parallel:false,progress:()=>{}
        },(prompt,source)=>client.answer(model,prompt,source));
        if (current()) this.status.set(task.stopped ? 'AI 回答已取消' : 'AI 回答完成');
        return;
      }
      const {plan}=request;
      const media = scoreMedia(async link=>{
        if (!current() || !user.email || user.email !== this.drive.account) throw new Error('請確認房主與 Drive 授權。');
        try { return await this.drive.readImage(link,controller.signal); }
        catch { throw new Error('無法讀取題目圖片，請確認 Drive 連線及原圖存取權。'); }
        finally { this.driveChanged(this.drive.account); }
      });
      const control = {media,model,current:access.current,cancelled:()=>task.stopped};
      const progress = (done:number,total:number,taskId:string)=>{
        if (!current()) return;
        this.counts.set({done,total,taskId});
        if (!task.stopped) this.status.set(done===total ? '正在儲存結果' : stage(done)+'中');
      };
      await runFeedback(session.db,request,{...control,progress,
        generate:(input,images)=>client.feedback(model,input,images,request.extra)});
      if (current()) this.status.set(task.stopped ? 'AI 點評已取消' : plan.remaining ? '仍有未完成項目，請查看本題。' : 'AI 點評完成');
    } catch (reason) {
      if (current() && !task.stopped && task.client && this.google.ready()) this.google.failed(reason,!verified);
      if (this.task === task) {
        if (answering) {
          if (task.stopped) this.status.set('AI 回答已取消');
          else this.error.set(isPermissionDenied(reason) ? 'AI 回答未完成，請確認已更新 Firebase 規則。' : errorText(reason));
          return;
        }
        this.error.set(reason instanceof GeminiRateLimited || reason instanceof GeminiUnavailable
          ? stage(this.counts()?.done ?? 0)+'暫停。'+reason.message+'按「繼續點評」會補做這一份和其餘未完成項目。'
          : label+'已停止，已儲存的結果會保留。'+
            (isPermissionDenied(reason) ? '請確認收題版本及新版 Firebase 規則。' : errorText(reason)));
      }
    } finally {
      task.client?.close();
      controller.abort();
      if (this.task === task) {
        this.task = undefined;
        this.busy.set(false);
      }
    }
  }
}
