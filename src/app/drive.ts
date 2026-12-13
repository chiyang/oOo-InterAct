import {driveImageId, imageLink, validateImageFile} from './question-image';
import {uploadDriveImage, ImageAuthorizationExpired} from './image-upload';

const api = 'https://www.googleapis.com/drive/v3';
const sheetsApi = 'https://sheets.googleapis.com/v4/spreadsheets';
const fileFields = 'id,trashed,mimeType,parents,appProperties,shared,ownedByMe';
const folderMime = 'application/vnd.google-apps.folder';
const spreadsheetMime = 'application/vnd.google-apps.spreadsheet';
const sheetMarker = 'oOoInterActRoom';
const archiveMarker = 'oOoInterActArchiveEndedAt';

interface DriveFile {
  id: string;
  trashed?: boolean;
  shared?: boolean;
  ownedByMe?: boolean;
  mimeType?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
}

interface SheetProperties {
  sheetId: number;
  title: string;
  gridProperties?: {rowCount?: number; columnCount?: number; frozenRowCount?: number};
}

interface Spreadsheet {
  sheets?: Array<{properties: SheetProperties}>;
  developerMetadata?: Array<{metadataKey: string; metadataValue: string}>;
}

interface DriveAccess {
  token: string;
  account: string;
}

export class DriveError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type CellValue = string | number;
export interface SheetTable {
  title: string;
  rows: CellValue[][];
}

interface ArchiveWrite {
  endedAt: number;
  verifyLease: () => Promise<void>;
}

function postJson(body: unknown): RequestInit {
  return {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)};
}

function sheetRows(sheetId: number, rows: CellValue[][], initialize: boolean) {
  return {
    updateCells: {
      start: {sheetId, rowIndex: 0, columnIndex: 0},
      fields: initialize ? 'userEnteredValue,userEnteredFormat.textFormat' : 'userEnteredValue',
      rows: rows.map((row, index) => ({
        values: row.map(cell => ({
          userEnteredValue: typeof cell === 'number' ? {numberValue: cell} : {stringValue: cell},
          ...(initialize && index === 0 ? {userEnteredFormat: {textFormat: {bold: true}}} : {})
        }))
      }))
    }
  };
}

export class DriveSession {
  private access: DriveAccess | null = null;
  private generation = 0;
  private domain?: string | null;

  constructor(private readonly onExpired?: () => void) {}

  private expire() {
    this.clear();
    this.onExpired?.();
  }

  clear(): void {
    this.access = null;
    this.generation++;
    this.domain = undefined;
  }

  async connect(accessToken: string, email: string): Promise<string | undefined> {
    this.clear();
    const generation = this.generation;
    const profile = await this.request<{user?: {emailAddress?: string}}>(api + '/about?fields=user(emailAddress)', {}, accessToken);
    if (generation !== this.generation) return undefined;
    const account = profile.user?.emailAddress;
    if (!account || account.toLowerCase() !== email.toLowerCase()) {
      throw new Error('Drive 帳號和管理帳號不符。請重新確認 Google 授權。');
    }
    this.access = {token: accessToken, account: email};
    return account;
  }

  get account(): string | undefined {
    return this.access?.account;
  }

  // Use Google's hosted domain for the sharing default. Drive enforces the actual file permission.
  async imageAccount(): Promise<{account: string; domain: string | null | undefined}> {
    const session = this.access;
    if (!session) throw new Error('請先授權 Google Drive。');
    if (this.domain === undefined) {
      try {
        const user = await this.request<{email?: string; email_verified?: boolean; hd?: string}>(
          'https://openidconnect.googleapis.com/v1/userinfo', {redirect: 'error'}
        );
        if (this.access === session && user.email_verified === true && user.email?.toLowerCase() === session.account.toLowerCase()) {
          if (user.hd === undefined) this.domain = null;
          else if (typeof user.hd === 'string' && user.hd.length <= 253 &&
            /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(user.hd)) this.domain = user.hd.toLowerCase();
        }
      } catch (error) {
        if (this.access !== session) throw error;
        // No verified default. The picker requires an explicit sharing choice.
      }
    }
    if (this.access !== session) throw new Error('Google 授權已變更，請重新確認。');
    return {account: session.account, domain: this.domain};
  }

  async shareImage(file: Blob, folderId: string, account: string, sharing: string,
    progress: (percent: number) => void, signal: AbortSignal) {
    const session = this.access;
    if (!session || account !== session.account || (sharing !== 'anyone' && (!this.domain || this.domain !== sharing))) {
      throw new Error('請重新確認上傳帳號與分享範圍。');
    }
    const guard = () => {
      signal.throwIfAborted();
      if (session !== this.access) throw new Error('Google 授權已變更，請重新確認。');
    };
    await validateImageFile(file);
    guard();
    const id = await this.generateId();
    imageLink(id);
    guard();
    try {
      return await uploadDriveImage({file, id, folderId, sharing, progress, signal, token: session.token, guard});
    } catch (error) {
      if (session === this.access && error instanceof ImageAuthorizationExpired) this.expire();
      throw error;
    }
  }

  async generateId(): Promise<string> {
    const result = await this.request<{ids?: string[]}>(api + '/files/generateIds?count=1&space=drive');
    const id = result.ids?.[0];
    if (!id) throw new Error('Google Drive 未傳回檔案 ID。');
    return id;
  }

  async ensureFolder(id: string, name: string, projectId: string, folderKey: string, parent?: string): Promise<void> {
    if (folderKey === 'home' ? parent !== undefined || name !== 'oOo InterAct' : !parent) {
      throw new Error('請確認 oOo InterAct 的資料夾位置。');
    }
    const appProperties = {oOoInterActProject: projectId, oOoInterActFolder: folderKey};
    const metadata = {id, name, mimeType: folderMime, appProperties, ...(parent ? {parents: [parent]} : {})};
    const fileUrl = api + '/files/' + encodeURIComponent(id) + '?fields=' + fileFields;
    let folder = await this.request<DriveFile>(fileUrl).catch(reason => {
      if (reason instanceof DriveError && reason.status === 404) return undefined;
      throw reason;
    });
    if (!folder) {
      try {
        folder = await this.request<DriveFile>(api + '/files?fields=' + fileFields + '&ignoreDefaultVisibility=true', postJson(metadata));
      } catch (reason) {
        if (!(reason instanceof DriveError) || reason.status !== 409) throw reason;
        folder = await this.request<DriveFile>(fileUrl);
      }
    }
    if (folder.trashed) throw new Error('請先從 Google Drive 的垃圾桶恢復資料夾「' + name + '」。');
    if (folder.ownedByMe !== true || folder.shared !== false) {
      throw new Error('請先將「' + name + '」資料夾設定為只有自己可以存取，避免檔案繼承其他分享權限。');
    }
    if (folder.id !== id || folder.mimeType !== folderMime || folder.appProperties?.['oOoInterActProject'] !== projectId ||
        folder.appProperties['oOoInterActFolder'] !== folderKey || (parent && !folder.parents?.includes(parent))) {
      throw new Error('請確認 Drive 資料夾「' + name + '」仍在原本的位置。');
    }
  }

  async checkRoomSheet(id: string, projectId: string, roomId: string, parent: string): Promise<void> {
    const file = await this.request<DriveFile>(api + '/files/' + encodeURIComponent(id) + '?fields=' + fileFields);
    if (file.trashed || file.mimeType !== spreadsheetMime || !file.ownedByMe || !file.parents?.includes(parent) ||
        file.appProperties?.['oOoInterActProject'] !== projectId || file.appProperties['oOoInterActRoom'] !== roomId) {
      throw new Error('請確認試算表仍在「oOo InterAct／活動互動紀錄」下的原課程資料夾。');
    }
  }

  async findRoomSheet(projectId: string, roomId: string, parent: string): Promise<string | undefined> {
    const params = new URLSearchParams({
      q: `trashed = false and '${parent}' in parents and 'me' in owners and mimeType = '${spreadsheetMime}' and appProperties has { key='oOoInterActProject' and value='${projectId}' } and appProperties has { key='oOoInterActRoom' and value='${roomId}' }`,
      spaces: 'drive',
      orderBy: 'createdTime',
      fields: 'files(id),nextPageToken'
    });
    let nextPageToken: string | undefined;
    do {
      if (nextPageToken) params.set('pageToken', nextPageToken);
      const page = await this.request<{files?: DriveFile[]; nextPageToken?: string}>(api + '/files?' + params);
      const id = page.files?.[0]?.id;
      if (id) return id;
      nextPageToken = page.nextPageToken;
    } while (nextPageToken);
    return undefined;
  }

  async createRoomSheet(parent: string, projectId: string, roomId: string, title: string): Promise<string> {
    const file = await this.request<DriveFile>(api + '/files?fields=id&ignoreDefaultVisibility=true', postJson({
      name: title + ' · ' + roomId.slice(0, 8),
      mimeType: spreadsheetMime,
      parents: [parent],
      appProperties: {oOoInterActRoom: roomId, oOoInterActProject: projectId}
    }));
    if (!file.id) throw new Error('Google Drive 未傳回試算表 ID。');
    return file.id;
  }

  async createTeachingBackup(parent: string, projectId: string, name: string, contents: string): Promise<void> {
    const session = this.access;
    if (!session || !parent) throw new Error('請先確認 Google Drive 授權與備份資料夾。');
    const mimeType = 'application/json';
    const data = new Blob([contents], {type: mimeType});
    const url = 'https://www.googleapis.com/upload/drive/v3/files';
    const start = await this.fetchResource(url + '?uploadType=resumable&ignoreDefaultVisibility=true&fields=id,size,parents', {
      ...postJson({name, mimeType, parents: [parent], appProperties: {oOoInterActProject: projectId}}),
      headers: {'Content-Type': mimeType, 'X-Upload-Content-Type': mimeType, 'X-Upload-Content-Length': String(data.size)},
      redirect: 'error'
    });
    const location = start.headers.get('Location');
    const target = location ? new URL(location) : null;
    if (!target || target.origin + target.pathname !== url || !target.searchParams.has('upload_id') ||
        target.username || target.password || target.hash || session !== this.access) {
      throw new Error('無法確認 Google Drive 備份位置，已停止上傳。');
    }
    const file = await this.request<DriveFile & {size?: string}>(target.href, {method: 'PUT', body: data, redirect: 'error'});
    if (!file.id || !file.parents?.includes(parent) || Number(file.size) !== data.size || session !== this.access) {
      throw new Error('無法確認備份是否完整，請檢查 Google Drive 的「教學資料備份」資料夾。');
    }
  }

  async writeRoomSheet(
    fileId: string, roomId: string, overview: CellValue[][], participants: CellValue[][], activities: SheetTable[] = [], archive?: ArchiveWrite
  ): Promise<void> {
    const url = sheetsApi + '/' + encodeURIComponent(fileId);
    const spreadsheet = await this.request<Spreadsheet>(url + '?fields=sheets(properties),developerMetadata(metadataKey,metadataValue)');
    const roomMarker = spreadsheet.developerMetadata?.find(item => item.metadataKey === sheetMarker);
    const revision = spreadsheet.developerMetadata?.find(item => item.metadataKey === archiveMarker);
    if (roomMarker && roomMarker.metadataValue !== roomId) throw new Error('這份試算表屬於其他房間。');
    const sheets = spreadsheet.sheets?.map(sheet => sheet.properties) ?? [];
    if (roomMarker && (!archive || (revision && (Number(revision.metadataValue) > archive.endedAt ||
      (Number(revision.metadataValue) === archive.endedAt && activities.every(t => sheets.some(s => s.title === t.title))))))) return;
    if (!sheets.length) throw new Error('Google Sheets 未傳回初始工作表。');
    const first = sheets.find(sheet => sheet.title === '場次') ?? (roomMarker ? undefined : sheets[0]);
    let nextSheetId = Math.max(...sheets.map(sheet => sheet.sheetId)) + 1;
    const overviewTable = {title: '場次', rows: overview, sheet: first, id: first?.sheetId ?? nextSheetId++};
    const tables = [overviewTable, ...[{title: '參與紀錄', rows: participants}, ...activities].map(table => {
      const sheet = sheets.find(item => item.title === table.title && item.sheetId !== first?.sheetId) ??
        (roomMarker && table.title === '競答排名' ? sheets.find(item => item.title === '搶答排名') : undefined);
      return {...table, sheet, id: sheet?.sheetId ?? nextSheetId++};
    })];
    const grids = (sheet: SheetProperties | undefined, rows: CellValue[][]) => ({
      frozenRowCount: sheet && roomMarker ? sheet.gridProperties?.frozenRowCount ?? 0 : 1,
      rowCount: Math.max(sheet?.gridProperties?.rowCount ?? 30, rows.length),
      columnCount: Math.max(sheet?.gridProperties?.columnCount ?? rows[0].length, rows[0].length)
    });
    const configure = (sheetId: number, title: string, gridProperties: ReturnType<typeof grids>) => ({
      updateSheetProperties: {properties: {sheetId, title, gridProperties}, fields: 'title,gridProperties'}
    });
    const metadata = (metadataKey: string, metadataValue: string) => ({
      createDeveloperMetadata: {developerMetadata: {metadataKey, metadataValue, visibility: 'DOCUMENT', location: {spreadsheet: true}}}
    });
    const updateRevision = (metadataValue: string) => ({
      updateDeveloperMetadata: {
        dataFilters: [{developerMetadataLookup: {metadataKey: archiveMarker, visibility: 'DOCUMENT'}}],
        developerMetadata: {metadataValue}, fields: 'metadataValue'
      }
    });
    const requests = [
      ...tables.map(({title, rows, sheet, id}) => sheet ? configure(id, title, grids(sheet, rows)) :
        {addSheet: {properties: {sheetId: id, title, gridProperties: grids(undefined, rows)}}}),
      ...tables.map(({rows, id, sheet}) => sheetRows(id, rows, !roomMarker || !sheet)),
      ...tables.filter(({sheet}) => !roomMarker || !sheet).map(({rows, id}) => ({
        autoResizeDimensions: {dimensions: {sheetId: id, dimension: 'COLUMNS', startIndex: 0, endIndex: rows[0].length}}
      })),
      ...(roomMarker ? [] : [metadata(sheetMarker, roomId)]),
      ...(archive ? [revision ? updateRevision(String(archive.endedAt)) : metadata(archiveMarker, String(archive.endedAt))] : [])
    ];
    await archive?.verifyLease();
    await this.request(url + ':batchUpdate', postJson({requests}));
  }

  private async request<T>(url: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
    const response = await this.fetchResource(url, init, accessToken);
    return response.json() as Promise<T>;
  }

  async readImage(url: string, signal: AbortSignal): Promise<Blob> {
    const {id, resourceKey} = driveImageId(url);
    const session = this.access;
    const headers = new Headers();
    if (resourceKey) headers.set('X-Goog-Drive-Resource-Keys', id + '/' + resourceKey);
    const response = await this.fetchResource(api + '/files/' + id + '?alt=media', {headers, signal});
    const image = await response.blob();
    await validateImageFile(image);
    if (session !== this.access) throw new Error('Drive 帳號已變更，請重新確認。');
    return image;
  }

  private async fetchResource(url: string, init: RequestInit, accessToken?: string) {
    const token = accessToken ?? this.access?.token;
    if (!token) throw new Error('請在活動工作台重新確認 Google 授權。');
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + token);
    const service = url.startsWith(sheetsApi) ? 'Google Sheets' : 'Google Drive';
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(20_000);
      response = await fetch(url, {...init, headers, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout});
    } catch {
      throw new DriveError(0, '無法連線到 ' + service + '。請檢查網路後再試一次。');
    }
    if (response.status === 401) {
      if (this.access?.token === token) this.expire();
      throw new DriveError(401, 'Google Drive 授權已失效，請重新確認 Google 授權。');
    }
    if (response.status === 403) {
      throw new DriveError(403, service + ' 拒絕存取。請確認已在自己的 Google Cloud 專案啟用 ' + service + ' API，並重新確認授權。');
    }
    if (!response.ok) throw new DriveError(response.status, service + ' 暫時無法完成操作（HTTP ' + response.status + '）。可稍後重試。');
    return response;
  }
}
