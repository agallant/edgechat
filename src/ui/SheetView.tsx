import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { downloadText, escapeHtml, fileName, htmlPage, printHtml } from '../artifacts/export';
import { fitName, freshName, MAX_SHEETS, nameProblem, namesInExport, pagesOf, renameRefs, storedOf, type Page, type SheetPage, type SheetsLeft } from '../sheets/book';
import { fillByExample } from '../sheets/example';
import { acceptFunction, fillDown, suggestFunctions } from '../sheets/fill';
import { autoFormat, CellError, display, evaluateBook, evaluateSheet, type Value } from '../sheets/formula';
import { colName, detectSeparator, MAX_COLS, MAX_ROWS, padGrid, readCsv, refName, toCsv, trimGrid, type Grid } from '../sheets/grid';
import { FORMAT_CHOICES, formatNumberAs, withFormat, withFormats, type Formats } from '../sheets/numfmt';
import { fromXlsxBook, toXlsxBook, valuesGrid } from '../sheets/xlsx';
import { ArtifactBar } from './artifacts/ArtifactBar';
import { useArtifact } from './artifacts/useArtifact';
import { BackIcon } from './icons';
import { SheetHelp } from './SheetHelp';
import { closeArtifact } from './nav';

/** Rows and columns kept free below and right of what's filled in, so there's always room to type. */
const SPARE_ROWS = 10;
const SPARE_COLS = 3;

function sized(g: Grid): Grid {
  const t = trimGrid(g);
  return padGrid(g, Math.max(30, t.length + SPARE_ROWS), Math.max(8, (t[0]?.length ?? 0) + SPARE_COLS));
}

/** What a cell shows: its value, through the cell's number format, or a date's when it's a date and has none. */
function shown(v: Value, code: string | undefined, raw: string): string {
  return (typeof v === 'number' && formatNumberAs(v, code || autoFormat(raw))) || display(v);
}

const kindOf = (v: Value) => (v instanceof CellError ? 'err' : typeof v === 'number' ? 'num' : typeof v === 'boolean' ? 'bool' : '');

/**
 * A spreadsheet: a grid of cells, each a number, text, or a formula worked out as you type. A cell
 * is picked by tapping it or with the arrow keys, and edited in the bar above the grid (tap the
 * picked cell again, press Enter, or just start typing).
 */
export function SheetView({ id }: { id: string }) {
  const { doc, status, message, setMessage, latest, change, flush, deleteIt, beforeFlush } = useArtifact(id);
  const [grid, setGrid] = useState<Grid | null>(null);
  const [formats, setFormats] = useState<Formats | undefined>(undefined);
  const [at, setAt] = useState({ c: 0, r: 0 });
  /** The text in the edit bar while editing, or null when not editing. */
  const [draft, setDraft] = useState<string | null>(null);
  const bar = useRef<HTMLTextAreaElement>(null);
  const table = useRef<HTMLTableElement>(null);
  /** The draft as last typed, read by a save that runs before the next render (Back, leaving the app). */
  const typed = useRef<string | null>(null);
  /** The cell as it was before this edit, put back by Escape even if a save took the draft meanwhile. */
  const original = useRef<string | null>(null);
  /** Set while Enter, Tab or Escape ends an edit, so the bar losing focus doesn't save it a second time. */
  const ending = useRef(false);
  /** Every sheet of the file. The one shown is also in `grid` and `formats`, which are its latest. */
  const pages = useRef<Page[]>([]);
  const [active, setActive] = useState(0);
  /** The shown sheet's name while it's being renamed, or null. */
  const [naming, setNaming] = useState<string | null>(null);

  useEffect(() => {
    if (doc && !grid) {
      pages.current = pagesOf(doc);
      setActive(0);
      setGrid(sized(pages.current[0]!.grid));
      setFormats(pages.current[0]!.formats);
    }
  }, [doc?.id]);

  // The shown sheet's values; its formulas can read the other sheets, which change only while
  // shown (or renamed, which changes this sheet's formulas too).
  // A rename changes what a formula's sheet name finds even when no formula's text changes.
  const sheetNames = pages.current.map((p) => p.name).join('\n');
  const values = useMemo(() => (grid ? evaluateSheet(pages.current.map((p, i) => (i === active ? { ...p, grid } : p)), active) : []), [grid, active, sheetNames]);

  // Keep the picked cell in view and focused, unless the edit bar has the focus.
  useEffect(() => {
    if (draft !== null) return;
    const td = table.current?.querySelector<HTMLElement>(`[data-cell="${at.c},${at.r}"]`);
    td?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (table.current?.contains(document.activeElement)) td?.focus({ preventScroll: true });
  }, [at, draft === null]);

  if (doc === undefined || (doc && !grid)) return <div class="page" />;
  if (doc === null || !grid) {
    return (
      <div class="page">
        <header class="topbar">
          <button type="button" class="icon-btn" onClick={closeArtifact} aria-label="Back to artifacts">
            <BackIcon />
          </button>
          <h1>Not found</h1>
        </header>
        <div class="page-body">
          <p class="hint">This sheet isn’t on this device. It may have been deleted, or made on another device.</p>
        </div>
      </div>
    );
  }

  const rows = grid.length;
  const cols = grid[0]!.length;
  const raw = grid[at.r]?.[at.c] ?? '';

  /** Keep a change to the shown sheet, and save the file. */
  const keep = (patch: Partial<Page>) => {
    const page = pages.current[active];
    if (!page) return;
    pages.current = pages.current.map((p, i) => (i === active ? { ...p, ...patch } : p));
    change(storedOf(pages.current));
  };
  const update = (next: Grid) => {
    const g = sized(next);
    setGrid(g);
    keep({ grid: g });
  };
  const setCell = (c: number, r: number, text: string) => {
    if ((grid[r]?.[c] ?? '') === text) return;
    update(grid.map((row, y) => (y === r ? row.map((v, x) => (x === c ? text : v)) : row)));
  };
  // A save started while the bar still has the focus takes what's typed there too; the edit goes on.
  beforeFlush.current = () => {
    if (typed.current !== null) setCell(at.c, at.r, typed.current);
  };
  const move = (dc: number, dr: number) => setAt((p) => ({ c: Math.min(cols - 1, Math.max(0, p.c + dc)), r: Math.min(rows - 1, Math.max(0, p.r + dr)) }));
  /** Edit the picked cell in the bar. Focused at once, in the tap or key press, so phones show the keyboard. */
  const startEdit = (text = raw) => {
    setDraft(text);
    typed.current = text;
    original.current = raw;
    const input = bar.current;
    if (!input) return;
    input.value = text;
    input.focus();
    input.setSelectionRange(text.length, text.length);
  };
  const focusCell = (c: number, r: number) => table.current?.querySelector<HTMLElement>(`[data-cell="${c},${r}"]`)?.focus();
  const endEdit = (save: boolean, dc = 0, dr = 0) => {
    const next = { c: Math.min(cols - 1, Math.max(0, at.c + dc)), r: Math.min(rows - 1, Math.max(0, at.r + dr)) };
    ending.current = true;
    if (save && draft !== null) setCell(at.c, at.r, draft);
    else if (!save && original.current !== null) setCell(at.c, at.r, original.current);
    setDraft(null);
    typed.current = null;
    original.current = null;
    setAt(next);
    // At once, so keys typed straight after land on the next cell, not in the bar.
    focusCell(next.c, next.r);
    ending.current = false;
  };

  const pickedRef = refName(at.c, at.r);
  const setFormat = (code: string) => {
    const next = withFormat(formats, pickedRef, code);
    setFormats(next);
    keep({ formats: next });
  };
  /** Fill the empty cells below the picked one: formulas moved, number series continued, the number format copied. */
  const fill = () => {
    const { grid: next, count } = fillDown(grid, at.c, at.r);
    if (count) {
      // The filled cells take the picked cell's format, Auto included, so one set to 0% before shows the copy as it is.
      const code = formats?.[pickedRef] ?? '';
      const refs = Array.from({ length: count }, (_, i) => refName(at.c, at.r + 1 + i));
      if (code || refs.some((ref) => formats?.[ref])) {
        const f = withFormats(formats, refs, code);
        setFormats(f);
        keep({ formats: f });
      }
      update(next);
    } else setMessage(raw.trim() ? 'Nothing to fill: the cell below isn’t empty.' : 'Pick a cell with something in it to fill down from.');
  };
  /** Fill the picked column's empty cells the way its typed ones were made from their rows. */
  const fillExample = () => {
    const { grid: next, count, examples } = fillByExample(grid, at.c);
    if (count) {
      update(next);
      setMessage(`Filled ${count} ${count === 1 ? 'cell' : 'cells'} from ${examples} ${examples === 1 ? 'example' : 'examples'}.`);
    } else
      setMessage(
        'Nothing to fill by example. Type what you want in a cell or two of this column, made from the other cells of their rows (a first name from a full name), and leave the cells to fill empty.',
      );
  };
  const functions = draft === null ? [] : suggestFunctions(draft);
  const pickFunction = (name: string) => {
    if (draft === null) return;
    const text = acceptFunction(draft, name);
    setDraft(text);
    // Also for a save that runs before the next render, which reads what was typed.
    typed.current = text;
    const input = bar.current;
    if (input) {
      input.value = text;
      input.setSelectionRange(text.length, text.length);
    }
  };

  /** Show sheet `i`, keeping what's typed in the bar on the sheet that was shown. */
  const show = (i: number) => {
    if (typed.current !== null) endEdit(true);
    const page = pages.current[i];
    if (!page) return;
    setNaming(null);
    setActive(i);
    setGrid(sized(page.grid));
    setFormats(page.formats);
    setAt({ c: 0, r: 0 });
  };
  const addSheet = () => {
    if (pages.current.length >= MAX_SHEETS) return setMessage(`A file holds up to ${MAX_SHEETS} sheets.`);
    if (typed.current !== null) endEdit(true);
    const page: Page = { name: freshName(pages.current.map((p) => p.name)), grid: [] };
    pages.current = [...pages.current, page];
    change(storedOf(pages.current));
    show(pages.current.length - 1);
  };
  const renameSheet = (name: string) => {
    const problem = nameProblem(name, pages.current.filter((_, i) => i !== active).map((p) => p.name));
    if (problem) return setMessage(problem);
    setNaming(null);
    const old = pages.current[active]?.name;
    const next = name.trim();
    if (old === undefined || next === old) return;
    // Formulas that read this sheet follow it to its new name.
    pages.current = renameRefs(
      pages.current.map((p, i) => (i === active ? { ...p, name: next } : p)),
      new Map([[old.toLocaleLowerCase(), next]]),
    );
    change(storedOf(pages.current));
    const shown = pages.current[active]!.grid;
    if (shown !== grid) setGrid(sized(shown));
  };
  const deleteSheet = () => {
    const page = pages.current[active];
    if (!page || pages.current.length < 2) return;
    if (trimGrid(grid).length && !confirm(`Delete the sheet “${page.name}” and what’s in it?`)) return;
    pages.current = pages.current.filter((_, i) => i !== active);
    change(storedOf(pages.current));
    const next = Math.max(0, active - 1);
    // Shown straight from the list: `active` still names the deleted sheet in this render.
    setNaming(null);
    setActive(next);
    setGrid(sized(pages.current[next]!.grid));
    setFormats(pages.current[next]!.formats);
    setAt({ c: 0, r: 0 });
  };

  const exportAs = (kind: 'xlsx' | 'csv' | 'html' | 'pdf') => {
    const a = latest.current ?? doc;
    const book = pages.current.map((p, i) => (i === active ? { ...p, grid, formats } : p));
    if (kind === 'xlsx') {
      const bytes = toXlsxBook(book);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName(a.title, 'xlsx');
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    // A CSV holds one sheet: the one shown, named in the file's name when there are others.
    if (kind === 'csv') return downloadText(fileName(a.title, 'csv', book.length > 1 ? book[active]!.name : undefined), toCsv(valuesGrid(grid, evaluateSheet(book, active), formats)), 'text/csv;charset=utf-8');
    const body = tableHtml(a.title, book);
    if (kind === 'html') return downloadText(fileName(a.title, 'html'), htmlPage(a.title, body), 'text/html;charset=utf-8');
    printHtml(a.title, body);
  };

  const v = values[at.r]?.[at.c] ?? null;
  return (
    <div class="page doc-page sheet-page">
      <ArtifactBar
        doc={doc}
        status={status}
        flush={flush}
        onDelete={() => void deleteIt((latest.current ?? doc).title)}
        onError={setMessage}
        onTitle={(title) => change({ title })}
      >
        <button type="button" onClick={() => exportAs('xlsx')}>
          Excel (.xlsx)
        </button>
        <button type="button" onClick={() => exportAs('csv')}>
          CSV, values (.csv)
        </button>
        <button type="button" onClick={() => exportAs('html')}>
          Web page (.html)
        </button>
        <button type="button" onClick={() => exportAs('pdf')}>
          PDF (print)…
        </button>
      </ArtifactBar>
      {message && (
        <p class="doc-message" role="alert">
          {message}{' '}
          <button type="button" class="link-btn inline" onClick={() => setMessage(null)}>
            Dismiss
          </button>
        </p>
      )}
      <div class="sheet-bar">
        <span class="sheet-ref" aria-hidden="true">
          {refName(at.c, at.r)}
        </span>
        <label class="sr-only" for="sheet-edit">
          Cell {refName(at.c, at.r)}
        </label>
        {/* One row, but a textarea, so a cell's line breaks (say, from an imported file) survive an edit. */}
        <textarea
          ref={bar}
          rows={1}
          id="sheet-edit"
          class="sheet-input"
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          enterkeyhint="done"
          placeholder={draft === null && !raw ? 'A number, text, or =formula' : undefined}
          value={draft ?? raw}
          onFocus={() => {
            setDraft((d) => d ?? raw);
            typed.current ??= raw;
            original.current ??= raw;
          }}
          onInput={(e) => {
            setDraft(e.currentTarget.value);
            typed.current = e.currentTarget.value;
          }}
          onBlur={() => {
            if (!ending.current && draft !== null) {
              setCell(at.c, at.r, draft);
              setDraft(null);
              typed.current = null;
              original.current = null;
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              endEdit(true, 0, e.shiftKey ? -1 : 1);
            } else if (e.key === 'Tab' && !e.shiftKey && functions[0]) {
              // As in Excel: Tab takes the first function offered, and the edit goes on.
              e.preventDefault();
              pickFunction(functions[0]);
            } else if (e.key === 'Tab') {
              e.preventDefault();
              endEdit(true, e.shiftKey ? -1 : 1, 0);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              endEdit(false);
            }
          }}
        />
        <button
          type="button"
          class="sheet-fill"
          aria-label={`Fill down from ${refName(at.c, at.r)}`}
          title="Fill down"
          // Keep the edit bar's focus decision to the bar: an edit is saved as it blurs.
          onClick={fill}
        >
          Fill ↓
        </button>
        <button type="button" class="sheet-fill" aria-label={`Fill column ${refName(at.c, at.r).replace(/\d+$/, '')} by example`} title="Fill by example" onClick={fillExample}>
          By example
        </button>
        <label class="sr-only" for="sheet-format">
          Number format for {pickedRef}
        </label>
        <select id="sheet-format" class="sheet-format" value={formats?.[pickedRef] ?? ''} onChange={(e) => setFormat(e.currentTarget.value)}>
          {FORMAT_CHOICES.map((f) => (
            <option key={f.code} value={f.code}>
              {f.label}
            </option>
          ))}
          {/* A format from elsewhere (an imported file) that isn't one of the choices still shows. */}
          {formats?.[pickedRef] && !FORMAT_CHOICES.some((f) => f.code === formats[pickedRef]) && <option value={formats[pickedRef]}>{formats[pickedRef]}</option>}
        </select>
      </div>
      {functions.length ? (
        <div class="sheet-functions" role="group" aria-label="Functions (Tab picks the first)">
          {functions.map((f) => (
            <button
              type="button"
              key={f}
              // The bar keeps the focus (and the edit) when one is pressed.
              onPointerDown={(e) => e.preventDefault()}
              // Picked on click, so a swipe along the row scrolls it instead of picking one.
              onClick={() => {
                pickFunction(f);
                bar.current?.focus();
              }}
            >
              {f}
            </button>
          ))}
        </div>
      ) : (
        <p class="sheet-value hint" aria-live="polite">
          {raw.startsWith('=') && draft === null ? `= ${shown(v, formats?.[pickedRef], raw)}` : ' '}
        </p>
      )}
      {draft === null && (
        <SheetHelp
          context={() => ({ pages: pages.current.map((p, i) => (i === active ? { ...p, grid } : p)), active, c: at.c, r: at.r, format: formats?.[pickedRef] })}
          raw={raw}
          onAccept={(formula) => setCell(at.c, at.r, formula)}
        />
      )}
      <div class="sheet-tabs" role="group" aria-label="Sheets">
        {pages.current.map((p, i) =>
          i === active && naming !== null ? (
            <form
              key={i}
              class="sheet-rename"
              onSubmit={(e) => {
                e.preventDefault();
                renameSheet(naming);
              }}
            >
              <label class="sr-only" for="sheet-name">
                Name of this sheet
              </label>
              <input
                id="sheet-name"
                class="sheet-name"
                value={naming}
                maxLength={31}
                autoFocus
                onInput={(e) => setNaming(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setNaming(null);
                  }
                }}
              />
              <button type="submit" class="sheet-tab">
                Done
              </button>
              {pages.current.length > 1 && (
                <button type="button" class="sheet-tab" onClick={deleteSheet}>
                  Delete sheet
                </button>
              )}
            </form>
          ) : (
            <button
              type="button"
              key={i}
              class="sheet-tab"
              aria-pressed={i === active}
              title={i === active ? 'Rename or delete this sheet' : undefined}
              onClick={() => (i === active ? setNaming(p.name) : show(i))}
            >
              {p.name}
            </button>
          ),
        )}
        <button type="button" class="sheet-tab sheet-add" aria-label="Add a sheet" title="Add a sheet" onClick={addSheet}>
          +
        </button>
      </div>
      <div class="page-body sheet-body">
        <div class="sheet-scroll">
          <table
            ref={table}
            class="sheet"
            role="grid"
            aria-label={`${doc.title}: ${rows} rows, ${cols} columns`}
            aria-rowcount={rows + 1}
            aria-colcount={cols + 1}
            onKeyDown={(e) => {
              if (e.target === bar.current) return;
              const k = e.key;
              if (k === 'ArrowDown') move(0, 1);
              else if (k === 'ArrowUp') move(0, -1);
              else if (k === 'ArrowRight') move(1, 0);
              else if (k === 'ArrowLeft') move(-1, 0);
              // At the first or last column, Tab leaves the grid as it would anywhere else.
              else if (k === 'Tab') {
                if (e.shiftKey ? at.c === 0 : at.c === cols - 1) return;
                move(e.shiftKey ? -1 : 1, 0);
              }
              else if (k === 'Home') setAt((p) => ({ c: 0, r: e.ctrlKey || e.metaKey ? 0 : p.r }));
              else if (k === 'End') setAt((p) => ({ c: cols - 1, r: e.ctrlKey || e.metaKey ? rows - 1 : p.r }));
              else if (k === 'Enter' || k === 'F2') startEdit();
              else if (k === 'Delete' || k === 'Backspace') setCell(at.c, at.r, '');
              else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) startEdit(k);
              else return;
              e.preventDefault();
            }}
          >
            <thead>
              <tr>
                <th class="sheet-corner" aria-hidden="true" />
                {grid[0]!.map((_, c) => (
                  <th key={c} scope="col" class={c === at.c ? 'on' : ''}>
                    {colName(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.map((row, r) => (
                <tr key={r}>
                  <th scope="row" class={r === at.r ? 'on' : ''}>
                    {r + 1}
                  </th>
                  {row.map((cellRaw, c) => {
                    const val = values[r]?.[c] ?? null;
                    const picked = r === at.r && c === at.c;
                    return (
                      <td
                        key={c}
                        data-cell={`${c},${r}`}
                        role="gridcell"
                        tabIndex={picked ? 0 : -1}
                        aria-selected={picked}
                        class={`${kindOf(val)}${picked ? ' picked' : ''}`}
                        // An edit in progress is saved as the bar loses focus to the cell.
                        onClick={() => (picked ? startEdit() : setAt({ c, r }))}
                      >
                        {shown(val, formats?.[refName(c, r)], cellRaw)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p class="hint sheet-help">
          Formulas start with <code>=</code>: <code>=SUM(A1:A9)</code>, <code>=AVERAGE(B2:B5)</code>, <code>=IF(C2&gt;100,"high","ok")</code>,{' '}
          <code>=A2&amp;" "&amp;B2</code>. Also MIN, MAX, COUNTIF, SUMIF, ROUND, XLOOKUP, IFERROR and more. Dates typed year first
          (<code>2027-01-31</code>) add and subtract, with TODAY, EDATE, DATEDIF, NETWORKDAYS and the like. Start with <code>'</code> to keep
          text as written (<code>'00123</code>). <strong>By example</strong> fills a column from a cell or two typed in it (a last name beside a full
          name). Tap the shown sheet’s tab to rename or delete it, and <strong>+</strong> to add a sheet. A formula reads another sheet by its name:{' '}
          <code>=Costs!B2</code>, or <code>=SUM('My sheet'!A1:A9)</code> when the name has spaces. Up to {MAX_ROWS} rows and {MAX_COLS} columns.
        </p>
      </div>
    </div>
  );
}

/** The sheets' values as HTML tables, for the web page and print exports; each named when there are several. */
function tableHtml(title: string, book: Page[]): string {
  const named = namesInExport(book);
  const all = evaluateBook(book);
  const tables = book.map(({ name, grid, formats }, i) => {
    const trimmed = trimGrid(grid);
    const values = trimmed.map((row, r) => row.map((_, c) => all[i]![r]?.[c] ?? null));
    const rows = values
      .map(
        (row, r) =>
          `<tr>${row.map((v, c) => `<td${typeof v === 'number' ? ' style="text-align:right"' : ''}>${escapeHtml(shown(v, formats?.[refName(c, r)], trimmed[r]?.[c] ?? ''))}</td>`).join('')}</tr>`,
      )
      .join('\n');
    return `${named ? `<h2>${escapeHtml(name)}</h2>\n` : ''}<table>\n${rows}\n</table>`;
  });
  return `<h1>${escapeHtml(title)}</h1>\n${tables.join('\n')}`;
}

/** Larger files than this aren't read at all: far more than a sheet of the size kept could come from. */
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;

/** A new sheet's contents from a CSV or Excel file picked on the device. */
export async function sheetFromFile(
  file: File,
): Promise<{ title: string; content: string; cut: boolean; left?: SheetsLeft; formats?: Formats; sheetName?: string; moreSheets?: SheetPage[] }> {
  const base = file.name.replace(/\.[^.]+$/, '') || 'Imported sheet';
  if (file.size > MAX_IMPORT_BYTES) throw new Error(`That file is too large to open here (over ${MAX_IMPORT_BYTES / 1024 / 1024} MB).`);
  if (/\.xlsx$/i.test(file.name)) {
    const { sheets, cut, more, unread } = await fromXlsxBook(new Uint8Array(await file.arrayBuffer()), { rows: MAX_ROWS, cols: MAX_COLS }, MAX_SHEETS);
    // Names fit to keep, in order: each made unique among those before it.
    let named: Page[] = [];
    const renames = new Map<string, string>();
    for (const s of sheets) {
      const name = fitName(s.name, named.map((p) => p.name));
      if (name !== s.name && !renames.has(s.name.toLocaleLowerCase())) renames.set(s.name.toLocaleLowerCase(), name);
      named.push({ ...s, name });
    }
    // Formulas that read a sheet whose name had to change follow it.
    named = renameRefs(named, renames);
    const { content, formats, sheetName, moreSheets } = storedOf(named);
    const left: SheetsLeft | undefined = more || unread ? { beyond: more, unread } : undefined;
    return { title: base, content, cut, ...(left && { left }), ...(formats && { formats }), ...(sheetName && { sheetName }), ...(moreSheets && { moreSheets }) };
  }
  if (/\.(?:csv|tsv|txt)$/i.test(file.name) || file.type.startsWith('text/')) {
    const text = await file.text();
    const { grid, cut } = readCsv(text, detectSeparator(text), { rows: MAX_ROWS, cols: MAX_COLS });
    return { title: base, content: toCsv(grid), cut };
  }
  throw new Error('Pick a CSV or Excel (.xlsx) file.');
}
