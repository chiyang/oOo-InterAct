// Durable links only. Drive preview URLs and upload session URLs are never saved.
export const maxImageBytes = 50 * 1024 * 1024;
export const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const fileKey = /^[a-zA-Z0-9_-]{4,128}$/;
const canonical = /^https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{4,128})\/view(?:\?resourcekey=([a-zA-Z0-9_-]{1,256}))?$/;
export const isQuestionImage = (s: string) => typeof s === 'string' && s.length <= 450 && canonical.test(s);
export const isInlineImage = (s: string) => typeof s === 'string' && s.length <= 131100 &&
  /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(s);

export function imageLink(id: string, resourceKey?: string | null) {
  if (!fileKey.test(id) || (resourceKey != null && !/^[a-zA-Z0-9_-]{1,256}$/.test(resourceKey))) {
    throw new Error('Google Drive 圖片連結格式不正確。');
  }
  return 'https://drive.google.com/file/d/' + id + '/view' + (resourceKey ? '?resourcekey=' + resourceKey : '');
}

export function normalizeImageLink(value: string): string {
  let link: URL;
  try { link = new URL(value.trim()); } catch { throw new Error('請貼上 Google Drive 單張圖片的共用連結。'); }
  if (link.origin !== 'https://drive.google.com' || link.username || link.password) {
    throw new Error('只接受 Google Drive 的圖片共用連結。');
  }
  const id = /^\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/(?:view|preview|edit))?\/?$/.exec(link.pathname)?.[1] ??
    (['/open', '/uc', '/thumbnail'].includes(link.pathname) ? link.searchParams.get('id') : null);
  if (!id) throw new Error('請選擇一張圖片，不能使用資料夾連結。');
  return imageLink(id, link.searchParams.get('resourcekey') ?? link.searchParams.get('resourceKey'));
}

export function driveImageId(link: string) {
  const parts = canonical.exec(link);
  if (!parts) throw new Error('無法識別 Drive 圖片。');
  return {id: parts[1], resourceKey: parts[2]};
}

export function imageSources(link: string, width = 2560): string[] {
  // Older snapshots can still be viewed, but only Drive links can be saved.
  if (isInlineImage(link)) return [link];
  const parts = canonical.exec(link);
  if (!parts) return [];
  const [,id,key] = parts;
  const resource = key ? '&resourcekey=' + key : '';
  return [
    'https://drive.google.com/thumbnail?id=' + id + '&sz=w' + width + resource,
    'https://lh3.googleusercontent.com/d/' + id + '=w' + width + (key ? '?resourcekey=' + key : '')
  ];
}

export async function validateImageFile(file: Blob) {
  if (!file.size || file.size > maxImageBytes || !imageTypes.includes(file.type)) {
    throw new Error('請選擇 50 MB 以下的 PNG、JPEG 或 WebP 圖片。');
  }
  const bytes = new Uint8Array(await file.slice(0,12).arrayBuffer());
  const starts = (...header: number[]) => header.every((v, i) => bytes[i] === v);
  const type = starts(137,80,78,71,13,10,26,10) ? 'image/png' :
    starts(255,216,255) ? 'image/jpeg' :
    starts(82,73,70,70) && String.fromCharCode(...bytes.slice(8)) === 'WEBP' ? 'image/webp' : '';
  if (type !== file.type) throw new Error('檔案內容和圖片格式不符，請重新選擇。');
}
