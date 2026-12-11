const api = 'https://www.googleapis.com/drive/v3';
const sheetsApi = 'https://sheets.googleapis.com/v4/spreadsheets';
const fileFields = 'id,trashed,mimeType,parents,appProperties';
const folderMime = 'application/vnd.google-apps.folder';
const spreadsheetMime = 'application/vnd.google-apps.spreadsheet';
const sheetMarker = 'classPulseRoom';

interface DriveFile {
  id: string;
  trashed?: boolean;
  mimeType?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
}

interface SheetProperties {
  sheetId: number;
  title: string;
  gridProperties?: {rowCount?: number; columnCount?: number};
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

function postJson(body: unknown): RequestInit {
  return {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)};
}

function sheetRows(sheetId: number, rows: CellValue[][]) {
  return {
    updateCells: {
      start: {sheetId, rowIndex: 0, columnIndex: 0},
      fields: 'userEnteredValue,userEnteredFormat.textFormat',
      rows: rows.map((row, index) => ({
        values: row.map(cell => ({
          userEnteredValue: typeof cell === 'number' ? {numberValue: cell} : {stringValue: cell},
          ...(index === 0 ? {userEnteredFormat: {textFormat: {bold: true}}} : {})
        }))
      }))
    }
  };
}

export class DriveSession {
  private access: DriveAccess | null = null;
  private generation = 0;

  clear(): void {
    this.access = null;
    this.generation++;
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

  async generateId(): Promise<string> {
    const result = await this.request<{ids?: string[]}>(api + '/files/generateIds?count=1&space=drive');
    const id = result.ids?.[0];
    if (!id) throw new Error('Google Drive 未傳回檔案 ID。');
    return id;
  }

  async ensureFolder(id: string, name: string, projectId: string, folderKey: string, parent?: string): Promise<void> {
    const appProperties = {classPulseProject: projectId, classPulseFolder: folderKey};
    const metadata = {id, name, mimeType: folderMime, appProperties, ...(parent ? {parents: [parent]} : {})};
    const fileUrl = api + '/files/' + encodeURIComponent(id) + '?fields=' + fileFields;
    let folder = await this.request<DriveFile>(fileUrl).catch(reason => {
      if (reason instanceof DriveError && reason.status === 404) return undefined;
      throw reason;
    });
    if (!folder) {
      try {
        folder = await this.request<DriveFile>(api + '/files?fields=' + fileFields, postJson(metadata));
      } catch (reason) {
        if (!(reason instanceof DriveError) || reason.status !== 409) throw reason;
        folder = await this.request<DriveFile>(fileUrl);
      }
    }
    if (folder.trashed) throw new Error('請先從 Google Drive 的垃圾桶恢復資料夾「' + name + '」。');
    if (folder.id !== id || folder.mimeType !== folderMime || folder.appProperties?.['classPulseProject'] !== projectId ||
        folder.appProperties['classPulseFolder'] !== folderKey || (parent && !folder.parents?.includes(parent))) {
      throw new Error('請確認 Drive 資料夾「' + name + '」仍在原本的位置。');
    }
  }

  async findRoomSheet(projectId: string, roomId: string): Promise<string | undefined> {
    const params = new URLSearchParams({
      q: `trashed = false and mimeType = '${spreadsheetMime}' and appProperties has { key='classPulseProject' and value='${projectId}' } and appProperties has { key='classPulseRoom' and value='${roomId}' }`,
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
    const file = await this.request<DriveFile>(api + '/files?fields=id', postJson({
      name: title + ' · ' + roomId.slice(0, 8),
      mimeType: spreadsheetMime,
      parents: [parent],
      appProperties: {classPulseRoom: roomId, classPulseProject: projectId}
    }));
    if (!file.id) throw new Error('Google Drive 未傳回試算表 ID。');
    return file.id;
  }

  async writeRoomSheet(fileId: string, roomId: string, overview: CellValue[][], participants: CellValue[][]): Promise<void> {
    const url = sheetsApi + '/' + encodeURIComponent(fileId);
    const spreadsheet = await this.request<Spreadsheet>(url + '?fields=sheets(properties),developerMetadata(metadataKey,metadataValue)');
    if (spreadsheet.developerMetadata?.some(item => item.metadataKey === sheetMarker && item.metadataValue === roomId)) return;
    const sheets = spreadsheet.sheets?.map(sheet => sheet.properties) ?? [];
    const first = sheets.find(sheet => sheet.title === '場次') ?? sheets[0];
    if (!first) throw new Error('Google Sheets 未傳回初始工作表。');
    const existing = sheets.find(sheet => sheet.title === '參與紀錄' && sheet.sheetId !== first.sheetId);
    const participantId = existing?.sheetId ?? Math.max(...sheets.map(sheet => sheet.sheetId)) + 1;
    const grids = (sheet: SheetProperties | undefined, rows: CellValue[][]) => ({
      frozenRowCount: 1,
      rowCount: Math.max(sheet?.gridProperties?.rowCount ?? 30, rows.length),
      columnCount: Math.max(sheet?.gridProperties?.columnCount ?? rows[0].length, rows[0].length)
    });
    const configure = (sheetId: number, title: string, gridProperties: ReturnType<typeof grids>) => ({
      updateSheetProperties: {properties: {sheetId, title, gridProperties}, fields: 'title,gridProperties'}
    });
    const requests = [
      configure(first.sheetId, '場次', grids(first, overview)),
      existing ? configure(participantId, '參與紀錄', grids(existing, participants)) :
        {addSheet: {properties: {sheetId: participantId, title: '參與紀錄', gridProperties: grids(undefined, participants)}}},
      sheetRows(first.sheetId, overview),
      sheetRows(participantId, participants),
      ...[[first.sheetId, overview[0].length], [participantId, participants[0].length]].map(([sheetId, endIndex]) => ({
        autoResizeDimensions: {dimensions: {sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex}}
      })),
      {createDeveloperMetadata: {developerMetadata: {
        metadataKey: sheetMarker, metadataValue: roomId, visibility: 'DOCUMENT', location: {spreadsheet: true}
      }}}
    ];
    await this.request(url + ':batchUpdate', postJson({requests}));
  }

  private async request<T>(url: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
    const token = accessToken ?? this.access?.token;
    if (!token) throw new Error('請在活動工作台重新確認 Google 授權。');
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + token);
    const service = url.startsWith(sheetsApi) ? 'Google Sheets' : 'Google Drive';
    let response: Response;
    try {
      response = await fetch(url, {...init, headers, signal: AbortSignal.timeout(20_000)});
    } catch {
      throw new DriveError(0, '無法連線到 ' + service + '。請檢查網路後再試一次。');
    }
    if (response.status === 401) {
      if (this.access?.token === token) this.clear();
      throw new DriveError(401, 'Google Drive 授權已失效，請重新確認 Google 授權。');
    }
    if (response.status === 403) {
      throw new DriveError(403, service + ' 拒絕存取。請確認已在自己的 Google Cloud 專案啟用 ' + service + ' API，並重新確認授權。');
    }
    if (!response.ok) throw new DriveError(response.status, service + ' 暫時無法完成封存（HTTP ' + response.status + '）。可稍後重試。');
    return response.json() as Promise<T>;
  }
}
