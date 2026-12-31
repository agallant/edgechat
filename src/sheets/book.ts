/**
 * A sheet file's sheets. The first is kept as it always was (the artifact's CSV `content` and
 * `formats`), so files from before there were tabs open unchanged; any others follow in
 * `moreSheets`, each with its name, CSV and formats. Pure, for the store, the screen and exports.
 */
import { renameSheetRefs } from './formula';
import { parseCsv, toCsv, type Grid } from './grid';

/**
 * Each grid's CSV, kept while the grid is: a change to one sheet (or to formats only) doesn't
 * write the others out again. Grids are replaced, never changed in place, so this stays right.
 */
const csvCache = new WeakMap<Grid, string>();
/** A stored sheet's grid, with the text it was read from kept as its CSV until it changes. */
function gridOf(content: string): Grid {
  const grid = parseCsv(content);
  csvCache.set(grid, content);
  return grid;
}
function csvOf(grid: Grid): string {
  let csv = csvCache.get(grid);
  if (csv === undefined) {
    csv = toCsv(grid);
    csvCache.set(grid, csv);
  }
  return csv;
}
import { cleanFormats, type Formats } from './numfmt';

/** Another sheet of a file, as stored. */
export interface SheetPage {
  name: string;
  content: string;
  formats?: Formats;
}

/** A sheet as the screen and exports use it. */
export interface Page {
  name: string;
  grid: Grid;
  formats?: Formats;
}

/** What a sheet artifact keeps of its sheets. */
export interface StoredSheets {
  content: string;
  formats?: Formats;
  sheetName?: string;
  moreSheets?: SheetPage[];
}

export const MAX_SHEETS = 20;
export const MAX_SHEET_NAME = 31;
export const FIRST_SHEET = 'Sheet1';

/**
 * Why a sheet can't have this name, or null when it can. As in Excel: 1 to 31 characters, none of
 * \ / ? * [ ] :, not starting or ending with an apostrophe, and no other sheet named the same
 * (capitals aside).
 */
export function nameProblem(name: string, others: string[]): string | null {
  const n = name.trim();
  if (!n) return 'A sheet needs a name.';
  if (n.length > MAX_SHEET_NAME) return `A sheet’s name can be up to ${MAX_SHEET_NAME} characters.`;
  if (/[\\/?*[\]:]/.test(n)) return 'A sheet’s name can’t have \\ / ? * [ ] or : in it.';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) return 'A sheet’s name can’t have control characters in it.';
  if (n.startsWith("'") || n.endsWith("'")) return 'A sheet’s name can’t start or end with an apostrophe.';
  if (others.some((o) => o.toLocaleLowerCase() === n.toLocaleLowerCase())) return 'Another sheet has that name.';
  return null;
}

/** A name like `base` that no sheet in `names` has: "Sheet2", "Sheet3"… */
export function freshName(names: string[], base = 'Sheet'): string {
  const taken = new Set(names.map((n) => n.toLocaleLowerCase()));
  for (let i = names.length + 1; ; i++) {
    const n = `${base}${i}`;
    if (!taken.has(n.toLocaleLowerCase())) return n;
  }
}

/** A name read from a file made fit to keep: cleaned, cut to length, and made unique. */
export function fitName(raw: string, names: string[]): string {
  let n = raw
    .replace(/[\\/?*[\]:]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/^'+|'+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SHEET_NAME)
    .trim();
  if (!n || nameProblem(n, names)) {
    const base = (n || 'Sheet').slice(0, MAX_SHEET_NAME - 3);
    n = nameProblem(n, names) === 'Another sheet has that name.' ? freshName(names, `${base} `) : freshName(names);
  }
  return n;
}

/** Whole sheets of a workbook that weren't imported: past the limit, or not found in the file. */
export interface SheetsLeft {
  beyond: boolean;
  unread: number;
}

/** What to tell someone about a file only partly imported, or null when all of it was. */
export function importNotice(title: string, cut: boolean, left?: SheetsLeft): string | null {
  const parts: string[] = [];
  if (cut) parts.push('there was more than a sheet here holds, so only the first rows and columns were imported');
  if (left?.beyond) parts.push(`a file holds up to ${MAX_SHEETS} sheets here, so the sheets after the ${MAX_SHEETS}th were left out`);
  if (left?.unread) parts.push(`${left.unread === 1 ? 'one sheet' : `${left.unread} sheets`} couldn’t be read from the file and ${left.unread === 1 ? 'was' : 'were'} left out`);
  if (!parts.length) return null;
  const said = parts.join('; ');
  return `In “${title}”, ${said}.`;
}

/** Whether exports name each sheet: when there are several, or one whose name isn't the default. */
export function namesInExport(pages: { name: string }[]): boolean {
  return pages.length > 1 || (pages[0] !== undefined && pages[0].name !== FIRST_SHEET);
}

/**
 * The sheets with formulas that name a sheet in `renames` (old name, capitals aside → new name)
 * pointed at its new name, as renaming a sheet in Excel does. Sheets with no such formula are kept
 * as they were.
 */
export function renameRefs<P extends { grid: Grid }>(pages: P[], renames: Map<string, string>): P[] {
  if (!renames.size) return pages;
  const to = (name: string) => renames.get(name.toLocaleLowerCase());
  return pages.map((p) => {
    let changed = false;
    const grid = p.grid.map((row) =>
      row.map((raw) => {
        if (!raw.startsWith('=') || !raw.includes('!')) return raw;
        const next = renameSheetRefs(raw, to);
        if (next !== raw) changed = true;
        return next;
      }),
    );
    return changed ? { ...p, grid } : p;
  });
}

/** The sheets of a stored sheet file, the first always there. */
export function pagesOf(a: StoredSheets): Page[] {
  const first: Page = { name: a.sheetName || FIRST_SHEET, grid: gridOf(a.content) };
  if (a.formats) first.formats = a.formats;
  return [first, ...(a.moreSheets ?? []).map((p) => (p.formats ? { name: p.name, grid: gridOf(p.content), formats: p.formats } : { name: p.name, grid: gridOf(p.content) }))];
}

/** What to store for these sheets. Fields left undefined clear what was there. */
export function storedOf(pages: Page[]): StoredSheets & { formats: Formats | undefined; sheetName: string | undefined; moreSheets: SheetPage[] | undefined } {
  const [first, ...rest] = pages;
  return {
    content: first ? csvOf(first.grid) : '',
    formats: first?.formats,
    // The default name isn't stored, so a one-sheet file is kept just as before.
    sheetName: first && first.name !== FIRST_SHEET ? first.name : undefined,
    moreSheets: rest.length ? rest.map((p) => (p.formats ? { name: p.name, content: csvOf(p.grid), formats: p.formats } : { name: p.name, content: csvOf(p.grid) })) : undefined,
  };
}

/** The text a sheet file keeps, all sheets together, for its size limit. */
export function storedLength(a: StoredSheets): number {
  return a.content.length + (a.moreSheets ?? []).reduce((n, p) => n + p.content.length + p.name.length, 0);
}

/**
 * The other sheets from a backup file, keeping well-formed ones: at most MAX_SHEETS in all, each
 * with a name it can have (or none, which drops the field) and its formats cleaned.
 */
export function cleanSheets(first: string | undefined, more: unknown): { sheetName?: string; moreSheets?: SheetPage[] } {
  const out: { sheetName?: string; moreSheets?: SheetPage[] } = {};
  const names: string[] = [];
  if (typeof first === 'string' && !nameProblem(first, [])) {
    out.sheetName = first.trim();
    names.push(out.sheetName);
  } else names.push(FIRST_SHEET);
  if (!Array.isArray(more)) return out;
  const pages: SheetPage[] = [];
  for (const p of more as unknown[]) {
    if (pages.length >= MAX_SHEETS - 1) break;
    if (!p || typeof p !== 'object') continue;
    const { name, content, formats } = p as Record<string, unknown>;
    if (typeof name !== 'string' || typeof content !== 'string' || nameProblem(name, names)) continue;
    const page: SheetPage = { name: name.trim(), content };
    const f = cleanFormats(formats);
    if (f) page.formats = f;
    pages.push(page);
    names.push(page.name);
  }
  if (pages.length) out.moreSheets = pages;
  return out;
}
