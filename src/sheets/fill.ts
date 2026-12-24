/**
 * Fill down and function suggestions: the touch-friendly stand-ins for a spreadsheet's drag handle
 * and formula autocomplete. Pure, so the sheet screen only applies the result.
 */
import { functionNames, literal } from './formula';
import { shiftFormula, type Grid } from './grid';

/**
 * The cells below (`c`, `r`) that fill down would fill: the empty ones under it, as far as the
 * data beside the column goes, or (with nothing beside it) just the next cell.
 */
export function fillRange(grid: Grid, c: number, r: number): number {
  const filled = (x: number, y: number) => (grid[y]?.[x] ?? '').trim() !== '';
  let last = r;
  for (let y = r + 1; y < grid.length; y++) if (filled(c - 1, y) || filled(c + 1, y)) last = y;
  if (last === r) last = Math.min(grid.length - 1, r + 1);
  let n = 0;
  for (let y = r + 1; y <= last && !filled(c, y); y++) n++;
  return n;
}

/**
 * Fill down from (`c`, `r`): a formula is copied with its references moved, two numbers in a row
 * continue as a series (1, 2 → 3, 4…), and anything else is copied as it is.
 */
export function fillDown(grid: Grid, c: number, r: number): { grid: Grid; count: number } {
  const n = fillRange(grid, c, r);
  const src = grid[r]?.[c] ?? '';
  if (!n || !src.trim()) return { grid, count: 0 };
  const here = literal(src);
  const above = r > 0 ? literal(grid[r - 1]?.[c] ?? '') : null;
  const step = typeof here === 'number' && typeof above === 'number' ? here - above : null;
  const decimals = Math.max(places(src), places(grid[r - 1]?.[c] ?? ''));
  const next = grid.map((row) => [...row]);
  for (let k = 1; k <= n; k++) {
    const y = r + k;
    const row = next[y];
    if (!row) break;
    row[c] = src.startsWith('=')
      ? shiftFormula(src, 0, k)
      : step !== null && typeof here === 'number'
        ? String(Number((here + step * k).toFixed(decimals)))
        : src;
  }
  return { grid: next, count: n };
}

const places = (s: string) => /\.(\d+)$/.exec(s.trim())?.[1]?.length ?? 0;

/**
 * Functions to offer while a formula is typed: those whose names start with the word at the end
 * of `text`, when that word follows `=`, an operator, a bracket or a comma.
 */
export function suggestFunctions(text: string, limit = 6): string[] {
  if (!text.startsWith('=')) return [];
  // Not inside a string.
  if ((text.match(/"/g)?.length ?? 0) % 2) return [];
  const m = /(?:^=|[-+*/^&=<>(,:\s])([A-Za-z][A-Za-z0-9.]*)$/.exec(text);
  const word = m?.[1]?.toUpperCase();
  if (!word) return [];
  return functionNames()
    .filter((f) => f.startsWith(word) && f !== word)
    .slice(0, limit);
}

/** `text` with the word being typed replaced by `name(`. */
export function acceptFunction(text: string, name: string): string {
  return text.replace(/[A-Za-z][A-Za-z0-9.]*$/, `${name}(`);
}
