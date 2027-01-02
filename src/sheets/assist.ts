/**
 * Sheet help from the loaded model, narrow on purpose: explain a cell's formula in plain words,
 * or write a formula for a cell from a description. A written formula is checked here (it must
 * parse, use only functions this sheet has, and read only cells that exist) and shown with its
 * result on a few rows before the person decides; nothing changes in the sheet until they do.
 */
import type { ChatTurn } from '../llm/protocol';
import { cleanExplanation } from '../notebook/assist';
import { autoFormat, display, evaluateCells, evaluateSheet, formulaParts, functionNames, literal, type NamedGrid, type Value } from './formula';
import { fillDown } from './fill';
import { colName, MAX_COLS, MAX_ROWS, refName, trimGrid, type Grid } from './grid';
import { formatNumberAs } from './numfmt';

export interface SheetRequest {
  turns: ChatTurn[];
  maxNewTokens: number;
  temperature: number;
}

/** Where help is asked for: the sheets, which one is shown, and the cell. */
export interface SheetContext {
  pages: readonly NamedGrid[];
  active: number;
  c: number;
  r: number;
  /** The cell's own number format, if it has one. */
  format?: string;
}

/** A cell's text cut for a prompt: long text doesn't help the model read a table. */
const cellText = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);

/** Whether row 1 reads as column headings: some text, and no numbers or formulas. */
function headings(grid: Grid): string[] | null {
  const row = grid[0] ?? [];
  const filled = row.filter((s) => s.trim());
  if (!filled.length || filled.some((s) => s.startsWith('=') || typeof literal(s) === 'number')) return null;
  return row;
}

/**
 * The table around a cell as the model reads it: its headings (when row 1 has them) and up to
 * `rows` rows of cells, each "A2: …", nearest the cell first and in order, within `chars`.
 */
export function tableText(grid: Grid, c: number, r: number, chars: number, rows = 6): string {
  const t = trimGrid(grid);
  const width = Math.max(t[0]?.length ?? 0, c + 1);
  const head = headings(t);
  const lines: string[] = [];
  let used = 0;
  if (head) {
    const cols = head.map((h, i) => (h.trim() ? `${colName(i)} = ${cellText(h.trim())}` : '')).filter(Boolean);
    const line = `Column headings (row 1): ${cols.join('; ')}`;
    if (line.length <= chars) {
      lines.push(line);
      used += line.length + 1;
    }
  }
  // Rows nearest the cell first (the cell's own row, then above and below), shown in order.
  const start = head ? 1 : 0;
  const order: number[] = [];
  for (let d = 0; order.length < rows && (r - d >= start || r + d < t.length); d++) {
    if (r - d >= start && r - d < t.length) order.push(r - d);
    if (d && r + d < t.length && order.length < rows) order.push(r + d);
  }
  const picked: { r: number; line: string }[] = [];
  for (const y of order) {
    const cells: string[] = [];
    for (let x = 0; x < width; x++) {
      const v = t[y]?.[x] ?? '';
      if (v.trim() && !(x === c && y === r)) cells.push(`${refName(x, y)}: ${cellText(v)}`);
    }
    if (!cells.length) continue;
    const line = cells.join(', ');
    if (used + line.length + 1 > chars) break;
    used += line.length + 1;
    picked.push({ r: y, line });
  }
  picked.sort((a, b) => a.r - b.r);
  return [...lines, ...picked.map((p) => p.line)].join('\n');
}

export const FORMULA_RULES =
  'Reply with one spreadsheet formula only, starting with =, on one line: no explanation, no Markdown. ' +
  'Use cell references such as A2 or B2:B20 and common Excel functions (SUM, AVERAGE, IF, ROUND, XLOOKUP, TODAY, DATEDIF and the like).';

/** A description worth asking about: a few words at least. */
export function canAsk(description: string): boolean {
  return description.trim().length >= 4;
}

/**
 * The request for a formula from a description, or null when the description doesn't fit. The
 * table around the cell is context, cut to the room left.
 */
export function formulaRequest(ctx: SheetContext, description: string, promptChars: number, system = '', narrow = false): SheetRequest | null {
  const head = system.trim() ? `${system.trim()}\n\n${FORMULA_RULES}` : FORMULA_RULES;
  const room = Math.max(200, promptChars - head.length - 500);
  const ask = description.trim();
  if (ask.length > room / 2) return null;
  const grid = ctx.pages[ctx.active]?.grid ?? [];
  const table = tableText(grid, ctx.c, ctx.r, Math.min(2000, room - ask.length), narrow ? 3 : 6);
  const here = refName(ctx.c, ctx.r);
  const user =
    (table ? `The sheet around the cell:\n<<<\n${table}\n>>>\n\n` : '') +
    `Write a formula for cell ${here}, which shouldn't read ${here} itself. It should:\n<<<\n${ask}\n>>>` +
    (narrow ? '\n\nKeep it as simple as you can.' : '');
  return {
    turns: [
      { role: 'system', content: head },
      { role: 'user', content: user },
    ],
    maxNewTokens: narrow ? 60 : 120,
    temperature: 0.2,
  };
}

export const EXPLAIN_RULES =
  'Explain in plain words, in at most three short sentences, what this spreadsheet formula works out. ' +
  'Say what the cells it reads hold when the headings tell you. Don’t rewrite the formula.';

/** The request to explain a cell's formula, or null when the formula itself doesn't fit. */
export function explainRequest(ctx: SheetContext, promptChars: number, system = ''): SheetRequest | null {
  const head = system.trim() ? `${system.trim()}\n\n${EXPLAIN_RULES}` : EXPLAIN_RULES;
  const room = Math.max(200, promptChars - head.length - 400);
  const grid = ctx.pages[ctx.active]?.grid ?? [];
  const formula = (grid[ctx.r]?.[ctx.c] ?? '').trim();
  if (!formula.startsWith('=') || formula.length > room / 2) return null;
  const table = tableText(grid, ctx.c, ctx.r, Math.min(1500, room - formula.length), 4);
  // What the grid shows: a date as a date, a number through its format.
  const v = evaluateSheet(ctx.pages, ctx.active)[ctx.r]?.[ctx.c] ?? null;
  const value = (typeof v === 'number' && formatNumberAs(v, ctx.format || autoFormat(formula))) || display(v);
  const user =
    (table ? `The sheet around the cell:\n<<<\n${table}\n>>>\n\n` : '') +
    `Cell ${refName(ctx.c, ctx.r)} has the formula:\n<<<\n${formula}\n>>>\n` +
    (value ? `It shows ${cellText(value)}.\n` : '') +
    '\nWhat does it work out?';
  return {
    turns: [
      { role: 'system', content: head },
      { role: 'user', content: user },
    ],
    maxNewTokens: 160,
    temperature: 0.2,
  };
}

export { cleanExplanation };

const REASONING = /<think>[\s\S]*?(?:<\/think>|$)/g;

/**
 * The formula in a reply: reasoning, fences, backticks and a lead-in taken off; a reply with no
 * "=" but a function call ("SUM(B2:B9)") gets one. '' when there's no formula in it.
 */
export function cleanFormula(raw: string): string {
  const text = raw.replace(REASONING, '').replace(/```[a-z]*\n?|```/gi, '\n');
  for (const line of text.split('\n')) {
    // A formula inside backticks or after a lead-in ("Use =SUM(...)" / "Formula: =...").
    const quoted = /`(=[^`]+)`/.exec(line)?.[1];
    const found = quoted ?? /(?:^|[\s:])(=\s*[A-Za-z0-9_$('"!.-][^\n]*)$/.exec(line)?.[1] ?? /^\s*([A-Z][A-Z0-9.]*\([^\n]*\))\s*\.?\s*$/.exec(line)?.[1];
    if (!found) continue;
    let f = found.trim().replace(/^=\s*/, '=');
    if (!f.startsWith('=')) f = `=${f}`;
    // A sentence's full stop or a stray backtick after the formula.
    f = f.replace(/[`]+$/, '').replace(/\.\s*$/, '');
    // Words after it ("=SUM(B2:B9) to add them up"): the longest start that parses is the formula.
    for (let cut = f.length; !formulaParts(f) && cut > 1; ) {
      cut = f.lastIndexOf(' ', cut - 1);
      if (cut < 2) break;
      const shorter = f.slice(0, cut).replace(/[.,;:]+$/, '');
      if (!formulaParts(shorter)) continue;
      // What's left out (with any punctuation taken off the end of the shorter one) goes on with
      // an operator, or with a separator and then more cells or functions: the formula was cut
      // short, not followed by words, so it stays unparseable and is turned down (and asked
      // again). A separator before plain words ("=SUM(B2:B4), which adds them") is prose.
      const rest = f.slice(shorter.length);
      if (/^\s*[-+*/^&=<>%]/.test(rest)) break;
      if (/^\s*[,;:]/.test(rest) && /\$?[A-Z]{1,3}\$?\d|[A-Z][A-Z0-9.]*\(/i.test(rest)) break;
      f = shorter;
    }
    return f;
  }
  return '';
}

export type FormulaCheck = { ok: true; formula: string } | { ok: false; reason: string };

/**
 * Whether a written formula can go in the cell: it parses, every function it calls is one this
 * sheet has, it reads only cells that exist and sheets of this file, and not the cell itself.
 */
export function checkFormula(formula: string, ctx: SheetContext): FormulaCheck {
  if (!formula.startsWith('=') || formula.length < 2) return { ok: false, reason: 'the reply wasn’t a formula' };
  const parts = formulaParts(formula);
  if (!parts) return { ok: false, reason: 'the formula doesn’t parse' };
  const known = new Set(functionNames());
  const unknown = parts.functions.filter((f) => !known.has(f));
  if (unknown.length) return { ok: false, reason: `this sheet has no ${unknown[0]} function` };
  const names = new Set(ctx.pages.map((p) => p.name.toLocaleLowerCase()));
  const here = ctx.pages[ctx.active]?.name.toLocaleLowerCase();
  for (const cell of parts.cells) {
    if (cell.c >= MAX_COLS || cell.r >= MAX_ROWS) return { ok: false, reason: 'the formula reads a cell beyond the sheet' };
    const sheet = cell.s?.toLocaleLowerCase();
    if (sheet !== undefined && !names.has(sheet)) return { ok: false, reason: `this file has no sheet named ${cell.s}` };
    if ((sheet === undefined || sheet === here) && cell.c === ctx.c && cell.r === ctx.r) return { ok: false, reason: 'the formula reads its own cell' };
  }
  for (const box of parts.ranges) {
    const sheet = box.s?.toLocaleLowerCase();
    const inside = box.c1 <= ctx.c && ctx.c <= box.c2 && box.r1 <= ctx.r && ctx.r <= box.r2;
    if ((sheet === undefined || sheet === here) && inside) return { ok: false, reason: 'the formula reads its own cell' };
  }
  return { ok: true, formula };
}

/** A row the preview shows: the cell the formula would be in, and the value it works out there. */
export interface PreviewRow {
  cell: string;
  formula: string;
  value: Value;
}

/**
 * What the formula works out in its cell, and then in up to `more` of the cells below that Fill ↓
 * would fill from there, as it would copy it: so the person sees it on real rows before taking
 * it. The cell's own value is worked out with only that cell changed, as **Put it in** leaves
 * the sheet; the rows below are worked out after Fill ↓, which changes them too.
 */
export function previewFormula(formula: string, ctx: SheetContext, more = 2): PreviewRow[] {
  const page = ctx.pages[ctx.active];
  if (!page) return [];
  const grid = page.grid.map((row) => [...row]);
  while (grid.length <= ctx.r) grid.push([]);
  const row = grid[ctx.r]!;
  while (row.length <= ctx.c) row.push('');
  row[ctx.c] = formula;
  // Only the cells shown are worked out (with what they read): a fill can be a thousand rows.
  const on = (g: Grid, rows: number[]) =>
    evaluateCells(
      ctx.pages.map((p, i) => (i === ctx.active ? { ...p, grid: g } : p)),
      ctx.active,
      rows.map((r) => ({ c: ctx.c, r })),
    );
  const out: PreviewRow[] = [{ cell: refName(ctx.c, ctx.r), formula, value: on(grid, [ctx.r])[0] ?? null }];
  const filled = fillDown(grid, ctx.c, ctx.r);
  if (!filled.count || more < 1) return out;
  const rows = Array.from({ length: Math.min(filled.count, more) }, (_, k) => ctx.r + 1 + k);
  const values = on(filled.grid, rows);
  rows.forEach((y, k) => out.push({ cell: refName(ctx.c, y), formula: filled.grid[y]?.[ctx.c] ?? '', value: values[k] ?? null }));
  return out;
}
