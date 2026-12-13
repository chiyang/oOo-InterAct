import {Component, DestroyRef, ElementRef, inject, InjectionToken, output, signal, viewChild} from '@angular/core';
import {DrivePicture} from './drive-picture';
import {firebaseRulesUrl} from './config';
import {isInlineImage, normalizeImageLink, validateImageFile} from './question-image';
import {errorText} from './firebase';
import {RulesCopy} from './rules-copy';
import {ImageFolderRulesError} from './drive-folders';

type Account = {account: string; domain: string | null | undefined};
export const IMAGE_STORE = new InjectionToken<{
  imageAccount(authorize: boolean): Promise<Account | undefined>;
  uploadImage(file: Blob, account: string, sharing: string, progress: (value: number) => void, signal: AbortSignal): Promise<string>;
}>('Teacher image storage');

@Component({
  selector: 'ooo-image-picker',
  imports: [DrivePicture, RulesCopy],
  template: `
    <dialog #dialog class="activity-dialog image-picker" aria-label="加入圖片" (close)="reset()" (cancel)="uploading() && $event.preventDefault()">
      <div class="detail-heading">
        <h3>加入圖片</h3>
        <button type="button" class="button subtle" [disabled]="uploading()" (click)="dialog.close()">關閉</button>
      </div>
      @if (opened()) {
        <div class="actions image-tabs">
          <button type="button" class="button secondary" [attr.aria-pressed]="!paste()" [disabled]="uploading()" (click)="switchMode(false)">上傳到 Drive</button>
          <button type="button" class="button secondary" [attr.aria-pressed]="paste()" [disabled]="uploading()" (click)="switchMode(true)">貼上 Drive 連結</button>
        </div>
        @if (paste()) {
          <label>圖片共用連結
            <input #url type="url" maxlength="2048" placeholder="https://drive.google.com/file/d/…" [value]="originalLink"
              (input)="checkLink(url.value)" (keydown.enter)="$event.preventDefault()">
          </label>
          <small class="muted">沿用原檔權限。請確認學員也有權限開啟這張圖片。</small>
          @if (link(); as value) {
            @for (source of [value]; track source) {
              <ooo-drive-picture [src]="source" css="activity-image" alt="連結預覽" (loaded)="ready.set(true)" />
            }
          }
          <button type="button" class="button primary" [disabled]="!link() || !ready()" (click)="accept(link())">使用此連結</button>
        } @else {
          <label>選擇圖片（PNG、JPEG 或 WebP，單張 50 MB 以下）
            <input type="file" accept="image/png,image/jpeg,image/webp" [disabled]="uploading()" (change)="pick($any($event.target))">
          </label>
          @if (local(); as preview) {
            <img [src]="preview" class="activity-image" [class.compact]="rulesHelp()" alt="上傳前預覽" (load)="ready.set(true)" (error)="badPreview()">
            <small class="muted">{{ description() }}</small>
          }
          @if (checking()) {
            <p role="status">正在確認 Google 帳號…</p>
          } @else if (profile(); as user) {
            <label>分享範圍
              <select #access [value]="sharing()" (change)="sharing.set(access.value)" [disabled]="uploading()">
                @if (user.domain) {
                  <option [value]="user.domain">僅 {{ user.domain }} 中知道連結的人可檢視</option>
                } @else {
                  <option value="" disabled>請選擇分享範圍</option>
                }
                <option value="anyone">知道連結的任何人可檢視</option>
              </select>
            </label>
            @if (sharing() === 'anyone') {
              <p class="notice">房間外的人取得連結也能查看原圖。請先檢查圖中資訊與檔案內的個人資料。</p>
            } @else if (user.domain) {
              <small class="muted">學員需在瀏覽器登入該機構的 Google 帳號。訪客或校外帳號可能無法看圖。</small>
            } @else {
              <small class="muted">{{ user.domain === null ? 'Google 未提供機構網域。' : '目前無法確認機構網域。' }}可改貼已設定權限的 Drive 連結。</small>
            }
            <small class="muted">將原圖存入 {{ user.account }} 的「oOo InterAct／題目圖片」。取消編題或移除圖片後，檔案與分享權限仍會保留。</small>
            @if (uploading()) {
              <progress max="100" [value]="progress()"></progress>
              <span role="status">上傳中 {{ progress() }}%</span>
              <button class="button secondary" type="button" (click)="abort()">取消上傳</button>
            } @else {
              @if (rulesHelp(); as help) {
                <div class="notice rules-help">
                  <p role="alert">{{ help.message }}</p>
                  <small>請在專案 <strong>{{ help.projectId }}</strong> 的 Realtime Database → Rules 貼上新版規則並按「發布」。若有自訂規則，請先合併。</small>
                  <ooo-rules-copy>
                    <a [href]="rulesUrl(help)" target="_blank" rel="noopener noreferrer">開啟 Firebase 規則 ↗</a>
                  </ooo-rules-copy>
                </div>
              }
              <button type="button" class="button primary" [disabled]="!ready() || !sharing()" (click)="upload()">
                {{ rulesHelp() ? '發布規則後重試上傳' : '上傳並分享這張圖片' }}
              </button>
            }
          } @else {
            <button type="button" class="button secondary" (click)="identify(true)">授權 Drive 與 Gemini</button>
          }
        }
        @if (error()) { <p class="notice error" role="alert">{{ error() }}</p> }
      }
    </dialog>
  `,
  styles: `
    .image-picker[open] {display:grid; gap:14px; width:min(560px,94vw); overflow-wrap:anywhere}
    .image-picker h3, .image-picker p {margin:0}
    .image-picker .activity-image {max-height:24dvh; margin:auto}
    .image-picker .activity-image.compact {max-height:8dvh}
    .rules-help {display:grid; gap:6px}
    .rules-help [role=alert] {color:var(--danger-hover); font-weight:600}
    .image-tabs button[aria-pressed=true] {background:var(--accent); color:white}
    .image-picker progress {width:100%;accent-color:var(--accent)}
  `
})
export class ImagePicker {
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly store = inject(IMAGE_STORE);
  readonly picked = output<{url: string; index?: number; migrated: boolean}>();
  readonly opened = signal(false);
  readonly checking = signal(false);
  readonly uploading = signal(false);
  readonly ready = signal(false);
  readonly profile = signal<Account | undefined>(undefined);
  readonly sharing = signal('');
  readonly progress = signal(0);
  readonly error = signal('');
  readonly rulesHelp = signal<ImageFolderRulesError | null>(null);
  readonly local = signal('');
  readonly description = signal('');
  readonly link = signal('');
  readonly paste = signal(false);
  originalLink = '';
  private file?: Blob;
  private legacy?: Blob;
  private index?: number;
  private version = 0;
  private reading = 0;
  private controller?: AbortController;

  constructor() { inject(DestroyRef).onDestroy(() => this.reset()); }

  open(current?: string, index?: number) {
    this.reset();
    this.index = index;
    this.originalLink = current && !isInlineImage(current) ? current : '';
    this.opened.set(true);
    this.dialog().nativeElement.showModal();
    if (current && isInlineImage(current)) {
      const [header, bytes] = current.split(',');
      try {
        const image = new Blob([Uint8Array.from(atob(bytes), v => v.charCodeAt(0))], {type: header.slice(5,-7)});
        this.legacy = image;
        void this.prepare(image, '舊版圖片 · 上傳後可使用 Drive 連結');
      } catch { this.badPreview(); }
    }
    void this.identify(false);
  }

  async identify(authorize: boolean) {
    const version = this.version;
    this.checking.set(true);
    try {
      const profile = await this.store.imageAccount(authorize);
      if (version !== this.version) return;
      this.profile.set(profile);
      this.sharing.set(profile?.domain ?? '');
      if (authorize && !profile) this.error.set('未取得授權，請重新確認 Google 帳號。');
    } catch (e) {
      if (version === this.version) this.error.set(errorText(e));
    } finally { if (version === this.version) this.checking.set(false); }
  }

  private release() {
    this.reading++;
    if (this.local()) URL.revokeObjectURL(this.local());
    this.file = undefined;
    this.local.set('');
    this.link.set('');
    this.ready.set(false);
    this.rulesHelp.set(null);
    this.error.set('');
  }

  reset() {
    this.version++;
    this.abort();
    this.legacy = undefined;
    this.release();
    this.opened.set(false);
    this.uploading.set(false);
    this.profile.set(undefined);
    this.sharing.set('');
    this.paste.set(false);
  }

  switchMode(paste: boolean) {
    if (this.paste() === paste) return;
    this.release();
    this.paste.set(paste);
    if (paste) this.checkLink(this.originalLink);
    else if (this.legacy) void this.prepare(this.legacy, '舊版圖片 · 上傳後可使用 Drive 連結');
  }

  checkLink(url: string) {
    if (!url.trim()) return this.release();
    try {
      const link = normalizeImageLink(url);
      if (this.link() === link) return;
      this.release();
      this.link.set(link);
    } catch (e) {
      this.release();
      this.error.set(errorText(e));
    }
  }

  pick(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (file) void this.prepare(file, file.name + ' · ' + (file.size/1048576).toFixed(2) + ' MB');
  }

  private async prepare(file: Blob, label: string) {
    this.release();
    const reading = this.reading;
    try {
      await validateImageFile(file);
      if (this.reading !== reading) return;
      this.file = file;
      this.description.set(label);
      this.local.set(URL.createObjectURL(file));
    } catch (e) { if (this.reading === reading) this.error.set(errorText(e)); }
  }

  badPreview() {
    this.release();
    this.error.set('無法讀取這張圖片，請檢查圖檔是否完整。');
  }

  abort() { this.controller?.abort(); }

  readonly rulesUrl = firebaseRulesUrl;

  async upload() {
    const user = this.profile();
    if (!this.file || !this.ready() || !user || !this.sharing() || this.uploading()) return;
    const version = this.version;
    const controller = this.controller = new AbortController();
    this.uploading.set(true);
    this.progress.set(0);
    this.rulesHelp.set(null);
    this.error.set('');
    try {
      const link = await this.store.uploadImage(this.file, user.account, this.sharing(), value => this.progress.set(value), controller.signal);
      if (this.version === version && !controller.signal.aborted) this.accept(link);
    } catch (e) {
      if (this.version === version) {
        if (!controller.signal.aborted && e instanceof ImageFolderRulesError) {
          this.rulesHelp.set(e);
          return;
        }
        this.error.set(controller.signal.aborted ? '已停止，請到 Drive 確認是否已建立檔案。' :
          e instanceof TypeError || e instanceof DOMException ? 'Drive 連線中斷，請先檢查檔案及分享狀態，再決定是否重試。' : errorText(e));
        if (!controller.signal.aborted) void this.identify(false);
      }
    } finally { if (this.version === version) this.uploading.set(false); }
  }

  accept(url: string) {
    this.picked.emit({url,index:this.index,migrated: !!this.legacy && this.file === this.legacy});
    this.dialog().nativeElement.close();
  }
}
