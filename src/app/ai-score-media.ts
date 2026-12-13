import {boardHeight, boardWidth, drawingRect} from './drawing-layer';
import type {ScoreImage, ScoreInput} from './ai-score';

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('無法建立評分圖片。');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, width, height);
  return ctx;
}

function encode(label: string, ctx: CanvasRenderingContext2D): ScoreImage {
  const encoded = ctx.canvas.toDataURL('image/jpeg', .94);
  if (!encoded.startsWith('data:image/jpeg;base64,')) throw new Error('無法轉換評分圖片。');
  return {label, mimeType: 'image/jpeg', data: encoded.split(',')[1]};
}

// Re-encode pixels only. No file links, OAuth credentials or image metadata in a request.
export function scoreMedia(read: (link: string) => Promise<Blob>) {
  const cache = new Map<string, Promise<CanvasRenderingContext2D>>();
  async function render(link: string) {
    const bitmap = await createImageBitmap(await read(link));
    try {
      const factor = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
      const ctx = surface(Math.max(1, Math.round(bitmap.width * factor)), Math.max(1, Math.round(bitmap.height * factor)));
      ctx.drawImage(bitmap, 0, 0, ctx.canvas.width, ctx.canvas.height);
      return ctx;
    } finally { bitmap.close(); }
  }
  function picture(link: string) {
    if (!cache.has(link)) cache.set(link, render(link));
    return cache.get(link)!;
  }
  return async (input: Pick<ScoreInput, 'images'>) => {
    const parts: ScoreImage[] = [];
    for (const image of input.images) {
      if (!image.ink) {
        parts.push(encode(image.label, await picture(image.data)));
        continue;
      }
      const box = drawingRect(image.ink);
      if (!box) throw new Error('無法讀取學員筆跡。');
      const ctx = surface(boardWidth, boardHeight);
      if (image.background && image.ink.length > 1) {
        const base = (await picture(image.background)).canvas;
        const scale = Math.min(boardWidth / base.width, boardHeight / base.height);
        const w = base.width * scale, h = base.height * scale;
        ctx.drawImage(base, (boardWidth - w) / 2, (boardHeight - h) / 2, w, h);
      }
      const ink = new Image();
      ink.src = image.data;
      await ink.decode();
      ctx.drawImage(ink, box.x, box.y, box.width, box.height);
      parts.push(encode(image.label, ctx));
    }
    return parts;
  };
}
