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
  // A series of percentages goes on as percentages (10%, 20% → 30%).
  const percent = src.trim().endsWith('%') && (grid[r - 1]?.[c] ?? '').trim().endsWith('%');
  const next = grid.map((row) => [...row]);
  for (let k = 1; k <= n; k++) {
    const y = r + k;
    const row = next[y];
    if (!row) break;
    row[c] = src.startsWith('=')
      ? shiftFormula(src, 0, k)
      : step !== null && typeof here === 'number'
        ? percent
          ? `${tidy((here + step * k) * 100)}%`
          : String(tidy(here + step * k))
        : src;
  }
  return { grid: next, count: n };
}

/**
 * A worked-out number without binary noise (0.1 + 0.2 → 0.3), to 15 significant digits as a sheet
 * shows. A whole number within the exact range is kept as it is, all its digits counting.
 */
const tidy = (n: number) => (Number.isSafeInteger(n) ? n : Number(n.toPrecision(15)));

/**
 * Where the word at the end of `text` starts (`text.length` when it ends in none). A word is a
 * letter and then letters, digits or dots, as a function name is. Found by stepping back from the
 * end, so a long cell costs no more than its last word.
 */
function wordStart(text: string): number {
  let i = text.length;
  while (i > 0 && /[A-Za-z0-9.]/.test(text[i - 1]!)) i--;
  // The word must start with a letter: skip leading digits and dots ("1.5SU" isn't a name).
  while (i < text.length && !/[A-Za-z]/.test(text[i]!)) i++;
  return i;
}

/**
 * Functions to offer while a formula is typed: those whose names start with the word at the end
 * of `text`, when that word follows `=`, an operator, a bracket or a comma.
 */
export function suggestFunctions(text: string, limit = 6): string[] {
  if (!text.startsWith('=')) return [];
  // Not inside a string.
  if ((text.match(/"/g)?.length ?? 0) % 2) return [];
  const at = wordStart(text);
  // Right after =, an operator, a bracket, a comma or a space: not the end of a reference or a number.
  if (at === text.length || !/[-+*/^&=<>(,:\s]/.test(text[at - 1] ?? '')) return [];
  const word = text.slice(at).toUpperCase();
  return functionNames()
    .filter((f) => f.startsWith(word) && f !== word)
    .slice(0, limit);
}

/** `text` with the word being typed replaced by `name(`. */
export function acceptFunction(text: string, name: string): string {
  return `${text.slice(0, wordStart(text))}${name}(`;
}
