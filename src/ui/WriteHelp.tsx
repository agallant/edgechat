import { useEffect, useRef, useState } from 'preact/hooks';
import { cancelSuggestion, suggest } from '../artifacts/assist';
import { ACTIONS, availableActions, paramsB, type WriteAction, type WriteContext } from '../artifacts/suggest';
import { engine, generating, loadedModel } from '../llm/engine';
import { SparkIcon } from './icons';
import { Markdown } from './Markdown';

/** What the editor (formatted or raw) gives writing help: the text around the cursor, and a way in. */
export interface WriteTarget<A> {
  context(): { ctx: Omit<WriteContext, 'title'>; anchor: A } | null;
  /**
   * Put a suggestion in as one undo step: true when it went in, false if the document changed
   * since it was asked for, or a note saying why it couldn't go in.
   */
  apply(anchor: A, text: string, inline: boolean): boolean | string;
  /** Whether the document changed since `anchor` was taken. */
  changed(anchor: A): boolean;
}

type Phase<A> =
  | { kind: 'idle' }
  | { kind: 'menu'; actions: WriteAction[]; ctx: WriteContext; anchor: A }
  | { kind: 'working'; action: WriteAction }
  | { kind: 'preview'; action: WriteAction; text: string; inline: boolean; ctx: WriteContext; anchor: A }
  | { kind: 'note'; text: string };

const SMALLEST = Math.min(...Object.values(ACTIONS).map((a) => a.minParams));

const PREVIEW_LABEL: Record<WriteAction, string> = {
  continue: 'Suggested next words',
  outline: 'Suggested outline',
  rewrite: 'Suggested rewrite of your selection',
  shorten: 'Suggested shorter version of your selection',
};

/**
 * Writing help: suggestions from the loaded model that the person accepts or dismisses. Only
 * shown with a model big enough for at least one action; nothing goes in without a tap on
 * Accept (or Tab), and typing in the document dismisses a suggestion.
 */
export function WriteHelp<A>({ target, title, version }: { target: WriteTarget<A>; title: string; version: number }) {
  const [phase, setPhase] = useState<Phase<A>>({ kind: 'idle' });
  const params = paramsB(loadedModel.value?.params);
  const ready = engine.value.kind === 'ready' && params >= SMALLEST;

  // Typing on (or any other change to the document) dismisses a suggestion. Change reports can
  // arrive a moment late, so this compares with the document as it was when asked.
  useEffect(() => {
    setPhase((p) =>
      (p.kind === 'preview' || p.kind === 'menu') && target.changed(p.anchor) ? { kind: 'idle' } : p.kind === 'note' ? { kind: 'idle' } : p,
    );
  }, [version]);

  // Leaving the document stops a suggestion being written.
  const working = useRef(false);
  working.current = phase.kind === 'working';
  useEffect(
    () => () => {
      if (working.current) cancelSuggestion();
    },
    [],
  );

  const accept = (p: Extract<Phase<A>, { kind: 'preview' }>) => {
    const applied = target.apply(p.anchor, p.text, p.inline);
    if (applied !== true) {
      setPhase({ kind: 'note', text: applied || 'The document changed, so the suggestion was dropped. Ask again.' });
      return;
    }
    setPhase({ kind: 'idle' });
  };

  // A suggestion can't stay open (or be taken with Tab) while writing help is hidden, as when
  // the model stops.
  useEffect(() => {
    if (!ready) setPhase((p) => (p.kind === 'idle' ? p : { kind: 'idle' }));
  }, [ready]);

  useEffect(() => {
    if (phase.kind !== 'preview' || !ready) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPhase({ kind: 'idle' });
      } else if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        accept(phase);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [phase, ready]);

  if (!ready) return null;

  const open = () => {
    if (phase.kind !== 'idle' && phase.kind !== 'note') return setPhase({ kind: 'idle' });
    const got = target.context();
    if (!got) return;
    const ctx = { ...got.ctx, title };
    const actions = availableActions(ctx, params);
    if (!actions.length) {
      const hint = ctx.selected.trim()
        ? params < ACTIONS.rewrite.minParams
          ? `Rewriting needs a model of ${ACTIONS.rewrite.minParams}B parameters or more.`
          : 'Select at least a sentence to rewrite it.'
        : 'Put the cursor after some text to continue it, or select text to rewrite it. In an empty document with a title, you can ask for an outline.';
      return setPhase({ kind: 'note', text: hint });
    }
    setPhase({ kind: 'menu', actions, ctx, anchor: got.anchor });
  };

  const run = async (action: WriteAction, ctx: WriteContext, anchor: A) => {
    setPhase({ kind: 'working', action });
    try {
      const r = await suggest(action, ctx);
      setPhase((p) => {
        if (p.kind !== 'working') return p;
        switch (r.kind) {
          case 'ok':
            // Typed on while it was being written: it no longer fits where it was asked for.
            return target.changed(anchor)
              ? { kind: 'note', text: 'The document changed while the suggestion was being written. Ask again.' }
              : { kind: 'preview', action, text: r.text, inline: r.inline, ctx, anchor };
          case 'busy':
            return { kind: 'note', text: 'The model is answering in the chat. Try again when it’s done.' };
          case 'cancelled':
            return { kind: 'idle' };
          case 'too-long':
            return { kind: 'note', text: 'That selection is more than this model can read at once. Select a paragraph or two.' };
          case 'none':
            return { kind: 'note', text: 'No good suggestion this time. Try again, or with more text around the cursor.' };
        }
      });
    } catch (err) {
      setPhase({ kind: 'note', text: err instanceof Error ? err.message : 'The model stopped unexpectedly.' });
    }
  };

  return (
    <div class="write-help">
      <button
        type="button"
        class="btn small write-help-toggle"
        aria-expanded={phase.kind === 'menu'}
        // Keep the selection in the document.
        onPointerDown={(e) => e.preventDefault()}
        onClick={open}
        disabled={phase.kind === 'working' || (generating.value && phase.kind !== 'preview')}
      >
        <SparkIcon /> Suggest
      </button>
      {phase.kind === 'menu' && (
        <div class="write-help-panel" role="group" aria-label="Writing help">
          {phase.actions.map((a) => (
            <button key={a} type="button" class="btn small" onClick={() => void run(a, phase.ctx, phase.anchor)}>
              {ACTIONS[a].label}
            </button>
          ))}
        </div>
      )}
      {phase.kind === 'working' && (
        <div class="write-help-panel" role="status">
          <span>Writing a suggestion…</span>
          <button
            type="button"
            class="btn small"
            onClick={() => {
              cancelSuggestion();
              setPhase({ kind: 'idle' });
            }}
          >
            Stop
          </button>
        </div>
      )}
      {phase.kind === 'note' && (
        <p class="write-help-panel hint" role="status">
          {phase.text}
        </p>
      )}
      {phase.kind === 'preview' && (
        <div class="write-help-panel preview" role="region" aria-label={PREVIEW_LABEL[phase.action]}>
          <p class="write-help-label">{PREVIEW_LABEL[phase.action]}</p>
          <div class="write-help-text md">
            <Markdown text={phase.text.trim()} />
          </div>
          <div class="row">
            <button type="button" class="btn small primary" onClick={() => accept(phase)}>
              Accept <kbd>Tab</kbd>
            </button>
            <button type="button" class="btn small" onClick={() => void run(phase.action, phase.ctx, phase.anchor)}>
              Try again
            </button>
            <button type="button" class="btn small" onClick={() => setPhase({ kind: 'idle' })}>
              Dismiss <kbd>Esc</kbd>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
