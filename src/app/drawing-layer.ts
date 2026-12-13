import {isInlineImage} from './question-image';

export const boardWidth = 1200;
export const boardHeight = 810;

export function drawingRect(fields: string[]) {
  if (!isInlineImage(fields[0])) return null;
  // Older submissions contain a single, opaque, full-board image.
  if (fields.length === 1) return {x: 0, y: 0, width: boardWidth, height: boardHeight};
  if (fields.length !== 2 || !/^\d{1,4}(,\d{1,4}){3}$/.test(fields[1])) return null;
  const [x,y,width,height] = fields[1].split(',').map(Number);
  if (!width || !height || x + width > boardWidth || y + height > boardHeight) return null;
  return {x, y, width, height};
}

export function inkBounds(pixels: Uint8ClampedArray, width: number, height: number) {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4 + 3;
    for (let x = 0; x < width; x++) {
      if (pixels[row + 4*x] === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  if (right < left) return null;
  return {x: left, y: top, width: right - left + 1, height: bottom - top + 1};
}

// Only the local transparent ink layer is ever read. A Drive image stays outside the canvas.
export function captureInk(ctx: CanvasRenderingContext2D): string[] {
  const bounds = inkBounds(ctx.getImageData(0,0,boardWidth,boardHeight).data, boardWidth, boardHeight);
  if (!bounds) return [];
  const {x,y,width,height} = bounds;
  const tile = document.createElement('canvas');
  for (const scale of [1, .8, .6, .4, .25, .125]) {
    tile.width = Math.max(1, Math.round(width * scale));
    tile.height = Math.max(1, Math.round(height * scale));
    const out = tile.getContext('2d')!;
    out.imageSmoothingQuality = 'high';
    out.drawImage(ctx.canvas, x,y,width,height, 0,0,tile.width,tile.height);
    // Keep transparency, including on browsers that fall back to PNG.
    const data = tile.toDataURL('image/webp', .9);
    if (isInlineImage(data)) return [data, [x,y,width,height].join(',')];
  }
  throw new Error('無法儲存筆跡，請復原或簡化畫面。');
}
