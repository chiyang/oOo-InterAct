import type {PublicQuestion} from './activity-content';

const palette = ['#d52e54', '#2264d6', '#ef970e', '#00866d', '#8045cc', '#0b92b0', '#e55720', '#ac317e', '#5c8423', '#4752a8'];
export const validColor = (color: unknown): color is string => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);

export function automaticColor(key: string): string {
  const index = key.startsWith('i') ? Number(key.slice(1))%10 : key.startsWith('r') ? Number(key.slice(1)) - 1 : key.charCodeAt(0) - 97;
  return palette[index] ?? palette[0];
}

export function optionColor(question: PublicQuestion, key: string): string | null {
  if (question.optionColors === 'theme' || (!Object.hasOwn(question.options ?? {}, key) && !key.startsWith('i'))) return null;
  const custom = question.optionColors?.[key];
  return validColor(custom) ? custom : automaticColor(key);
}

// Compare black and white using relative luminance, including very light custom swatches.
export function contrastingInk(hex: string | null): string {
  if (!hex) return '#fff';
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b > .179 ? '#101014' : '#fff';
}
