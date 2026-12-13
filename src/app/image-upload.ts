import {imageLink} from './question-image';

const uploadUrl = 'https://www.googleapis.com/upload/drive/v3/files';
const chunkSize = 4 * 1024 * 1024;
export class ImageAuthorizationExpired extends Error {}

interface Upload {
  file: Blob;
  id: string;
  folderId: string;
  sharing: string;
  token: string;
  signal: AbortSignal;
  progress: (percent: number) => void;
  guard: () => void;
}

export async function uploadDriveImage({file, id, folderId, sharing, token, signal, progress, guard}: Upload) {
  const request = async (url: string, init: RequestInit) => {
    guard();
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + token);
    const response = await fetch(url, {...init, headers, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(90000)])});
    guard();
    if (response.status === 401) throw new ImageAuthorizationExpired('Drive 授權已過期，請重新授權。');
    return response;
  };
  const json = (body: object) => ({method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  const metadata = json({
    id, name: 'oOo-' + id + '.' + file.type.split('/')[1], mimeType: file.type,
    parents: [folderId], appProperties: {oOoInterActImage: '1'}
  });
  const start = await request(uploadUrl + '?uploadType=resumable&ignoreDefaultVisibility=true&fields=id,size,mimeType,resourceKey', {
    ...metadata, headers: {...metadata.headers, 'X-Upload-Content-Type': file.type, 'X-Upload-Content-Length': String(file.size)}
  });
  const location = start.headers.get('Location');
  if (!start.ok || !location) throw new Error('無法開始上傳，請檢查 Drive 權限與儲存空間。');
  const session = new URL(location);
  if (session.origin !== new URL(uploadUrl).origin || session.pathname !== '/upload/drive/v3/files' ||
      session.username || session.password || session.hash || !session.searchParams.has('upload_id')) {
    throw new Error('無法驗證 Google Drive 上傳位置。');
  }

  let offset = 0;
  let probes = 0;
  let probe = false;
  let uploaded: {id: string; size: string; mimeType: string; resourceKey?: string} | undefined;
  while (!uploaded) {
    const end = Math.min(offset + chunkSize, file.size);
    const part = probe ? '*' : offset + '-' + (end - 1);
    let response: Response | undefined;
    try {
      response = await request(location, {
        method: 'PUT', headers: {'Content-Type': file.type, 'Content-Range': 'bytes ' + part + '/' + file.size},
        body: probe ? null : file.slice(offset, end)
      });
    } catch (error) {
      guard();
      if (!(error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError')) throw error;
    }
    if (!response || response.status >= 500) {
      if (++probes > 2) throw new Error('網路中斷，無法確認上傳進度。請查看 Drive 後再試一次。');
      probe = true;
      continue;
    }
    if (response.status === 308) {
      const range = response.headers.get('Range');
      const match = range?.match(/^bytes=0-(\d+)$/);
      const next = match ? Number(match[1]) + 1 : 0;
      if ((range && !match) || next < offset || (!probe && next === offset) || next > end || next >= file.size) {
        throw new Error('無法核對 Drive 接收的圖片大小。');
      }
      if (next > offset) probes = 0;
      offset = next;
      probe = false;
      progress(Math.floor(100 * offset / file.size));
      continue;
    }
    if (!response.ok) throw new Error('Drive 上傳未完成，請檢查權限與剩餘空間。');
    uploaded = await response.json();
    if (uploaded?.id !== id || Number(uploaded.size) !== file.size || uploaded.mimeType !== file.type) {
      throw new Error('無法核對已上傳的圖片，未設定分享權限。');
    }
  }

  const permission = sharing === 'anyone' ? {type: 'anyone'} : {type: 'domain', domain: sharing};
  const url = 'https://www.googleapis.com/drive/v3/files/' + id;
  const result = await request(url + '/permissions?fields=type,role,domain,allowFileDiscovery',
    json({...permission, role: 'reader', allowFileDiscovery: false}));
  if (!result.ok) throw new Error('圖片已存至 Drive，但無法設定所選的分享範圍。請檢查機構政策或使用已有的連結。');
  const granted = await result.json();
  if (granted.type !== permission.type || granted.role !== 'reader' || granted.allowFileDiscovery === true ||
      (permission.type === 'domain' && granted.domain !== sharing)) {
    throw new Error('請在 Drive 確認這張圖片的分享權限，尚未加入題目。');
  }
  // A resource key may be assigned only after link sharing is enabled.
  const info = await request(url + '?fields=id,resourceKey', {});
  if (!info.ok) throw new Error('Drive 已儲存並分享圖片，請從 Drive 複製連結貼到題目。');
  const details = await info.json();
  guard();
  if (details.id !== id) throw new Error('無法核對 Drive 圖片連結。');
  progress(100);
  return imageLink(id, details.resourceKey ?? uploaded.resourceKey);
}
