export interface GeminiAccess {
  readonly projectId: string;
  readonly googleId: string;
  current(): boolean;
  verifyOwner(): Promise<boolean>;
  authorize(): Promise<string>;
}

export const geminiModels = [
  {name: 'models/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', thinkingLevel: 'LOW'},
  {name: 'models/gemini-3.8-flash', label: 'Gemini 3.8 Flash', thinkingLevel: 'LOW'},
  {name: 'models/gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', thinkingLevel: 'MINIMAL'}
] as const;

export type GenerationStage = 'AI 評分' | 'AI 點評' | 'AI 回答';
type RequestStage = 'Google 帳號' | '專案用量權限' | GenerationStage;
const generating = (stage:RequestStage)=>stage==='AI 評分' || stage==='AI 點評' || stage==='AI 回答';

export class GeminiError extends Error {}
export class GoogleGrantExpired extends GeminiError {}
export class GoogleScopeMissing extends GeminiError {}
export class GoogleAccountMismatch extends GeminiError {}
export class GeminiRateLimited extends GeminiError {
  constructor() { super('Gemini 已達用量限制（HTTP 429），請稍後再試。'); }
}
export class GeminiUnavailable extends GeminiError {
  constructor() { super('Gemini 暫時無法回應（HTTP 503），請稍後再試。'); }
}

const api = 'https://generativelanguage.googleapis.com/v1beta';
const permission = 'serviceusage.services.use';

function failedRequest(stage: RequestStage, status: number, reason?: string): GeminiError {
  if (status === 429 && generating(stage)) return new GeminiRateLimited();
  if (status === 503 && generating(stage)) return new GeminiUnavailable();
  let message = '請檢查網路和瀏覽器的跨來源限制。';
  if (status === 401) message = 'Google 授權已失效，請重新授權。';
  else if (status === 429) message = '已達用量限制，請稍後再試。';
  else if (reason === 'SERVICE_DISABLED') message = '請在目前專案啟用對應的 API。';
  else if (reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') message = 'Google 拒絕目前的 OAuth 權限範圍。';
  else if (status === 403) message = 'Google 拒絕存取。請核對專案權限、授權範圍及學校政策。';
  else if (status === 404 && generating(stage)) message = '找不到所選模型，或此專案無法使用它。請選擇其他模型。';
  else if (status === 404) message = '找不到指定的專案。';
  else if (status) message = 'Google 未完成請求。';
  const ErrorType = status === 401 ? GoogleGrantExpired :
    reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' ? GoogleScopeMissing : GeminiError;
  return new ErrorType(stage + '失敗' + (status ? '（HTTP ' + status + '）' : '。') + message);
}

export abstract class GeminiConnection {
  private readonly abort = new AbortController();
  private token = '';
  protected state: 'new' | 'checking' | 'ready' | 'closed' = 'new';

  constructor(private readonly access: GeminiAccess) {}

  close(): void {
    this.state = 'closed';
    this.token = '';
    this.abort.abort();
  }

  private ensureCurrent(): void {
    if (this.abort.signal.aborted || !this.access.current()) {
      throw new GeminiError('帳號、專案或連線已變更，請重新驗證房主。');
    }
  }

  private async verifyOwner(): Promise<void> {
    this.ensureCurrent();
    const valid = await this.access.verifyOwner().catch(() => false);
    this.ensureCurrent();
    if (!valid) throw new GeminiError('無法確認目前專案的房主身分，已停止驗證。');
  }

  protected async request<T>(stage: RequestStage, url: string, body?: object): Promise<T> {
    this.ensureCurrent();
    const headers = new Headers({Authorization: 'Bearer ' + this.token});
    if (url.startsWith(api + '/')) headers.set('x-goog-user-project', this.access.projectId);
    if (body) headers.set('Content-Type', 'application/json');
    const timeout = AbortSignal.timeout(generating(stage) ? 45000 : 15000);
    try {
      const response = await fetch(url, {
        method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([this.abort.signal, timeout]), credentials: 'omit',
        redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store'
      });
      const data = await response.json().catch(() => null);
      this.ensureCurrent();
      if (!response.ok) {
        const details = data?.error?.details;
        const reason = Array.isArray(details) ? details.find(entry => typeof entry?.reason === 'string')?.reason : undefined;
        throw failedRequest(stage, response.status, reason);
      }
      if (!data || typeof data !== 'object') throw new GeminiError(stage + '回應格式不符，已停止驗證。');
      return data as T;
    } catch (error) {
      if (error instanceof GeminiError) throw error;
      if (timeout.aborted) throw new GeminiError(stage + '逾時，未自動重送。');
      throw failedRequest(stage, 0);
    }
  }

  private async verifyUsagePermission(): Promise<void> {
    const project = this.access.projectId;
    const iam = await this.request<{permissions?: string[]}>('專案用量權限',
      'https://cloudresourcemanager.googleapis.com/v1/projects/' + project + ':testIamPermissions',
      {permissions: [permission]});
    if (!Array.isArray(iam.permissions) || !iam.permissions.includes(permission)) {
      throw new GeminiError('此帳號無權使用這個專案的 API 額度。');
    }
  }

  async connect(): Promise<void> {
    if (this.state !== 'new') throw new GeminiError('請重新開始驗證。');
    this.state = 'checking';
    try {
      this.ensureCurrent();
      if (!/^[a-z][a-z0-9-]{4,62}$/.test(this.access.projectId) || !this.access.googleId) {
        throw new GeminiError('無法確認房主的專案或 Google 帳號。');
      }
      const grant = await this.access.authorize();
      this.ensureCurrent();
      if (!grant) throw new GeminiError('未取得 Google 授權。');
      this.token = grant;
      await this.verifyOwner();
      const account = await this.request<{sub?: string}>('Google 帳號', 'https://openidconnect.googleapis.com/v1/userinfo');
      if (account.sub !== this.access.googleId) throw new GoogleAccountMismatch('授權的 Google 帳號與房主不符。');
      await this.verifyUsagePermission();
      this.state = 'ready';
    } catch (error) {
      this.close();
      throw error;
    }
  }

  protected modelUrl(name: string) {
    if (!geminiModels.some(model => model.name === name)) throw new GeminiError('請選擇清單中的模型。');
    return api + '/' + name + ':generateContent';
  }
}
