/**
 * Colors on the device: hex, RGB and HSL conversions ("#ff8800 to rgb", "rgb(255 136 0) in hex",
 * "what color is #3366cc") and the WCAG contrast ratio between two colors.
 */
import type { ToolAnswer } from './types';

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export type ColorFormat = 'hex' | 'rgb' | 'hsl';

export type ColorIntent =
  | { kind: 'convert'; color: RGB; to: ColorFormat | 'all'; input: string }
  | { kind: 'contrast'; a: RGB; b: RGB; inputs: [string, string] };

// The # is required: "255 in hex" is a number question, not a color.
const HEX = String.raw`#(?:[\da-f]{6}|[\da-f]{3})\b`;
const N = String.raw`\d{1,3}(?:\.\d+)?`;
const RGB_FN = String.raw`rgba?\(\s*${N}\s*[,\s]\s*${N}\s*[,\s]\s*${N}\s*(?:[,/]\s*[\d.]+%?\s*)?\)`;
const HSL_FN = String.raw`hsla?\(\s*${N}(?:deg)?\s*[,\s]\s*${N}%\s*[,\s]\s*${N}%\s*(?:[,/]\s*[\d.]+%?\s*)?\)`;
const COLOR = `(${RGB_FN}|${HSL_FN}|${HEX})`;

export function detectColor(message: string): ColorIntent | null {
  // "show me #3366cc" loses "show me" below, like "what is", but still asks to see the color.
  const shown = /^\s*(?:please\s+)?show me\b/i.test(message);
  const s = message
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/^(?:(?:what(?:'s| is)|whats|convert|show me|check|calculate|please)\s+)+/i, '')
    .replace(/^the\s+/i, '');
  if (s.length > 150) return null;
  let m = new RegExp(String.raw`^contrast(?: ratio)?(?: between| of| for)?\s+${COLOR}\s+(?:and|vs\.?|on|against|with)\s+${COLOR}$`, 'i').exec(s);
  if (m) return contrast(m[1], m[2]);
  m = new RegExp(String.raw`^(?:is )?${COLOR}\s+(?:on|against)\s+${COLOR}(?: readable| accessible| enough contrast)?$`, 'i').exec(s);
  if (m && /contrast|readable|accessible/i.test(s)) return contrast(m[1], m[2]);
  m = new RegExp(String.raw`^(?:color |colour )?${COLOR}\s+(?:to|in|as|into)\s+(hex|rgb|hsl)$`, 'i').exec(s);
  if (m) {
    const color = parseColor(m[1] ?? '');
    const to = (m[2] ?? '').toLowerCase() as ColorFormat;
    // Converting a hex color "to hex" says nothing; show everything instead.
    return color ? { kind: 'convert', color, to: formatOf(m[1] ?? '') === to ? 'all' : to, input: (m[1] ?? '').trim() } : null;
  }
  m = new RegExp(String.raw`^((?:which|what) colou?r is |colou?r |show )?${COLOR}$`, 'i').exec(s);
  if (m && (m[1] || shown)) {
    const input = (m[2] ?? '').trim();
    const color = parseColor(input);
    return color ? { kind: 'convert', color, to: 'all', input } : null;
  }
  return null;
}

/** The alpha an rgba()/hsla() color was given, from 0 to 1; 1 when it has none. */
export function alphaOf(input: string): number {
  const m = /[,/]\s*([\d.]+)(%?)\s*\)\s*$/.exec(input.trim());
  // Three numbers before the alpha: rgb(0 0 0 / 0.5), rgba(0, 0, 0, 0.5).
  if (!m || (input.match(/[\d.]+%?/g)?.length ?? 0) < 4) return 1;
  const v = Number(m[1]);
  return m[2] ? v / 100 : v;
}

function contrast(x: string | undefined, y: string | undefined): ColorIntent | null {
  // Contrast is only defined for what ends up on screen; a see-through color depends on what's
  // behind it, so leave those to the model rather than report the opaque color's ratio.
  if (alphaOf(x ?? '') < 1 || alphaOf(y ?? '') < 1) return null;
  const a = parseColor(x ?? '');
  const b = parseColor(y ?? '');
  return a && b ? { kind: 'contrast', a, b, inputs: [(x ?? '').trim(), (y ?? '').trim()] } : null;
}

function formatOf(input: string): ColorFormat {
  const t = input.trim().toLowerCase();
  return t.startsWith('rgb') ? 'rgb' : t.startsWith('hsl') ? 'hsl' : 'hex';
}

export function parseColor(input: string): RGB | null {
  const t = input.trim().toLowerCase();
  const nums = t.match(/[\d.]+/g)?.map(Number) ?? [];
  if (t.startsWith('rgb')) {
    const [r = 0, g = 0, b = 0] = nums;
    return [r, g, b].every((v) => v <= 255) ? { r: Math.round(r), g: Math.round(g), b: Math.round(b) } : null;
  }
  if (t.startsWith('hsl')) {
    const [h = 0, sat = 0, l = 0] = nums;
    return sat <= 100 && l <= 100 ? hslToRgb(h % 360, sat, l) : null;
  }
  let hex = t.replace(/^#/, '');
  if (!/^(?:[\da-f]{3}|[\da-f]{6})$/.test(hex)) return null;
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
}

export function toHex({ r, g, b }: RGB): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** HSL with whole-number hue, saturation and lightness. */
export function rgbToHsl({ r, g, b }: RGB): { h: number; s: number; l: number } {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h: Math.round(h) % 360, s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function hslToRgb(h: number, s: number, l: number): RGB {
  const S = s / 100;
  const L = l / 100;
  const c = (1 - Math.abs(2 * L - 1)) * S;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = L - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

/** WCAG 2 relative luminance. */
function luminance({ r, g, b }: RGB): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// ---- Answers ----

const rgbText = ({ r, g, b }: RGB) => `rgb(${r}, ${g}, ${b})`;
const hslText = (c: RGB) => {
  const { h, s, l } = rgbToHsl(c);
  return `hsl(${h}, ${s}%, ${l}%)`;
};

export function answerColor(intent: ColorIntent): ToolAnswer {
  if (intent.kind === 'convert') {
    const c = intent.color;
    const all = { hex: toHex(c), rgb: rgbText(c), hsl: hslText(c) };
    const headline = intent.to === 'all' ? all.hex : all[intent.to];
    const rows = (Object.keys(all) as ColorFormat[])
      .filter((k) => k !== (intent.to === 'all' ? 'hex' : intent.to))
      .map((k) => ({ label: k.toUpperCase(), value: all[k] }));
    return {
      tool: 'colors',
      markdown: `${intent.input} = **${headline}** (${rows.map((r) => r.value).join(', ')})`,
      card: { label: 'Color', lead: `${intent.input} =`, headline, rows, swatch: all.hex },
    };
  }
  // The first color is read as the text and the second as its background ("#333 on #fff").
  const ratio = contrastRatio(intent.a, intent.b);
  // Judged on the exact ratio, as WCAG asks; shown to two decimals, rounded down where rounding
  // would make a failing ratio read as a pass (4.497 shows as 4.49, not 4.50).
  let digits = ratio.toFixed(2);
  if ([3, 4.5, 7].some((t) => ratio < t && Number(digits) >= t)) digits = (Math.floor(ratio * 100) / 100).toFixed(2);
  const shown = `${digits}:1`;
  const pass = (n: number) => (ratio >= n ? 'pass' : 'fail');
  const rows = [
    { label: 'Normal text, AA (4.5:1)', value: pass(4.5) },
    { label: 'Normal text, AAA (7:1)', value: pass(7) },
    { label: 'Large text, AA (3:1)', value: pass(3) },
    { label: 'Large text, AAA (4.5:1)', value: pass(4.5) },
  ];
  const [x, y] = intent.inputs;
  return {
    tool: 'colors',
    markdown: `Contrast between ${x} and ${y}: **${shown}**. ${ratio >= 4.5 ? 'Passes' : 'Fails'} WCAG AA for normal text${ratio >= 7 ? ' and AAA' : ''}.`,
    card: { label: 'Contrast ratio', lead: `${x} and ${y}`, headline: shown, rows, swatch: toHex(intent.b), swatchText: toHex(intent.a) },
  };
}
