import { useEffect, useRef, useState } from 'preact/hooks';
import { paramsB } from '../llm/catalog';
import { engine, generating, loadedModel } from '../llm/engine';
import { canAsk, previewFormula, type PreviewRow, type SheetContext } from '../sheets/assist';
import { display } from '../sheets/formula';
import { cancelSheetHelp, explainFormula, suggestFormula } from '../sheets/formula-help';
import { refName, type Grid } from '../sheets/grid';
import { SparkIcon } from './icons';

/** Models smaller than this write formulas too unreliably to offer it. */
const SHEET_MIN_PARAMS = 1;

type Help =
  | { kind: 'asking' }
  | { kind: 'working'; what: string }
  | { kind: 'note'; text: string }
  | { kind: 'explain'; text: string; from: string }
  | { kind: 'preview'; formula: string; rows: PreviewRow[]; from: string; ask: string; where: string; data: readonly Grid[] };

/**
 * Model help for the picked cell: "Explain" for a formula, "Write a formula" from a description,
 * shown with what it works out on a few rows before it goes in. Offered only with a model loaded.
 */
export function SheetHelp({ context, raw, onAccept }: { context: () => SheetContext; raw: string; onAccept: (formula: string) => void }) {
  const [help, setHelp] = useState<Help | null>(null);
  const [ask, setAsk] = useState('');
  const seq = useRef(0);
  const { c, r, active, pages } = context();
  const here = refName(c, r);
  // The sheet by name too, not only its place: deleting a sheet puts another one at the same
  // index, and names are unique within a file.
  const sheet = pages[active]?.name ?? '';
  // Where help was asked, checked as it's shown and put in: the reset effect below runs only
  // after the render, so a suggestion mustn't be offered on another sheet or cell meanwhile.
  const where = `${sheet}\n${c},${r}`;
  // The sheets as the preview worked them out. Edits make new grids, so any change since
  // (Fill ↓ into a cell it reads, say) means its values may no longer be what you'd get.
  const fresh = (data: readonly Grid[]) => data.length === pages.length && data.every((g, i) => g === pages[i]!.grid);
  // A different cell or sheet: what was shown was for the other one.
  useEffect(() => {
    seq.current++;
    cancelSheetHelp();
    setHelp((h) => (h?.kind === 'asking' ? h : null));
  }, [c, r, active, sheet]);
  useEffect(() => () => cancelSheetHelp(), []);

  // A preview for another cell or sheet, or worked out on data that has changed since, isn't
  // shown: the buttons are, to ask again.
  const view = help?.kind === 'preview' && (help.where !== where || !fresh(help.data)) ? null : help;
  const ready = engine.value.kind === 'ready' && paramsB(loadedModel.value?.params) >= SHEET_MIN_PARAMS;
  if (!ready) return null;
  const busy = help?.kind === 'working' || generating.value;
  const isFormula = raw.trim().startsWith('=');

  const run = async <T,>(what: string, work: () => Promise<T>, done: (result: T) => Help | null) => {
    const token = ++seq.current;
    setHelp({ kind: 'working', what });
    try {
      const result = await work();
      if (seq.current === token) setHelp(done(result));
    } catch (err) {
      if (seq.current === token) setHelp({ kind: 'note', text: err instanceof Error ? err.message : 'The model stopped unexpectedly.' });
    }
  };
  const write = (text: string) => {
    const ctx = context();
    const from = raw;
    const at = where;
    void run('Writing a formula…', () => suggestFormula(ctx, text), (res) => {
      if (res.kind === 'cancelled') return null;
      if (res.kind === 'busy') return { kind: 'note', text: 'The model is answering in the chat. Try again when it’s done.' };
      if (res.kind === 'none') return { kind: 'note', text: `No good formula this time${res.reason ? ` (${res.reason})` : ''}. Try again, or say more.` };
      return { kind: 'preview', formula: res.formula, rows: previewFormula(res.formula, ctx), from, ask: text, where: at, data: ctx.pages.map((p) => p.grid) };
    });
  };
  const explain = () => {
    const ctx = context();
    const from = raw;
    void run('Reading the formula…', () => explainFormula(ctx), (res) => {
      if (res.kind === 'cancelled') return null;
      if (res.kind === 'busy') return { kind: 'note', text: 'The model is answering in the chat. Try again when it’s done.' };
      if (res.kind === 'none') return { kind: 'note', text: `No explanation this time${res.reason ? ` (${res.reason})` : ''}. Try again.` };
      return { kind: 'explain', text: res.text, from };
    });
  };
  const stop = () => {
    seq.current++;
    cancelSheetHelp();
    setHelp(null);
  };

  return (
    <div class="sheet-assist">
      {(view === null || view.kind === 'note') && (
        <div class="row">
          {isFormula && (
            <button type="button" class="btn small" disabled={busy} onClick={explain} aria-label={`Explain the formula in ${here}`}>
              <SparkIcon /> Explain
            </button>
          )}
          <button type="button" class="btn small" disabled={busy} onClick={() => setHelp({ kind: 'asking' })} aria-label={`Write a formula for ${here}`}>
            <SparkIcon /> Write a formula
          </button>
          {view?.kind === 'note' && <span class="hint">{view.text}</span>}
        </div>
      )}
      {help?.kind === 'asking' && (
        <form
          class="sheet-assist-ask"
          onSubmit={(e) => {
            e.preventDefault();
            if (canAsk(ask)) write(ask.trim());
          }}
        >
          <label for="sheet-assist-ask">What should {here} work out?</label>
          <input
            id="sheet-assist-ask"
            type="text"
            autocomplete="off"
            enterkeyhint="go"
            placeholder="e.g. the total of column B, or price times quantity"
            value={ask}
            onInput={(e) => setAsk(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setHelp(null);
              }
            }}
          />
          <div class="row">
            <button type="submit" class="btn small primary" disabled={!canAsk(ask) || generating.value}>
              Write it
            </button>
            <button type="button" class="btn small" onClick={() => setHelp(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {help?.kind === 'working' && (
        <div class="write-help-panel" role="status">
          <span>{help.what}</span>
          <button type="button" class="btn small" onClick={stop}>
            Stop
          </button>
        </div>
      )}
      {help?.kind === 'explain' && (
        <div class="write-help-panel preview" role="region" aria-label={`What ${here} works out`}>
          <p class="write-help-label">{help.from === raw ? `What ${here} works out` : `What ${here} worked out (it has changed since)`}</p>
          <p class="write-help-text">{help.text}</p>
          <div class="row">
            <button type="button" class="btn small" onClick={() => setHelp(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {view?.kind === 'preview' && (
        <div class="write-help-panel preview" role="region" aria-label={`Suggested formula for ${here}`}>
          <p class="write-help-label">Suggested formula: check what it works out</p>
          <p class="write-help-text">
            <code>{view.formula}</code>
          </p>
          <table class="sheet-assist-rows">
            <tbody>
              {view.rows.map((p) => (
                <tr key={p.cell}>
                  <th scope="row">{p.cell}</th>
                  <td>{display(p.value) || '(empty)'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {view.rows.length > 1 && <p class="hint">The rows below show it as Fill ↓ would copy it.</p>}
          <div class="row">
            <button
              type="button"
              class="btn small primary"
              onClick={() => {
                // The cell changed while the formula was being written: putting it in would lose that.
                if (view.where !== where || view.from !== raw || !fresh(view.data)) return setHelp({ kind: 'note', text: `${here} changed meanwhile. Ask again.` });
                onAccept(view.formula);
                setHelp(null);
              }}
            >
              Put it in {here}
            </button>
            <button type="button" class="btn small" disabled={generating.value} onClick={() => write(view.ask)}>
              Try again
            </button>
            <button type="button" class="btn small" onClick={() => setHelp(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
