import { allowances, budgetScale, contextCap } from '../llm/budget';
import { caps, engine, generate, generating, loadedModel, type GenerationResult } from '../llm/engine';
import type { ChatTurn, GenerationOptions } from '../llm/protocol';
import { systemPromptFor, systemRoom } from '../chat/active-prompt';
import { buildRequest, checkOutput, systemChars, systemFits, cleanOutput, joinContinuation, textRoom, type WriteAction, type WriteContext } from './suggest';

export type SuggestResult =
  | { kind: 'ok'; text: string; inline: boolean }
  /** Both tries failed a check: nothing to show. */
  | { kind: 'none' }
  | { kind: 'busy' }
  /** The selection is more than the model can read at once: nothing was asked. */
  | { kind: 'too-long' }
  | { kind: 'cancelled' };

type Generate = (
  turns: ChatTurn[],
  options: GenerationOptions,
  onToken: (t: string) => void,
  signal?: AbortSignal,
) => Promise<GenerationResult>;

/** The suggestion being written, so Stop ends it and not a chat reply waiting behind it. */
let current: AbortController | null = null;

/**
 * Ask the loaded model for a suggestion, then clean and check it. A reply that fails a check is
 * retried once with a narrower request; if that fails too, there's nothing to show. Nothing is
 * changed in the document here: the caller previews the result and the person decides.
 */
export async function suggest(action: WriteAction, ctx: WriteContext, run: Generate = generate): Promise<SuggestResult> {
  const state = engine.value;
  if (state.kind !== 'ready') return { kind: 'none' };
  if (generating.value) return { kind: 'busy' };
  const name = loadedModel.value?.name ?? state.modelId;
  const own = new AbortController();
  current?.abort();
  current = own;
  try {
    for (const narrow of [false, true]) {
      // The reply a request wants depends on the whole selection, so size it before any cut.
      const probe = buildRequest(action, ctx, Infinity, narrow);
      const { prompt, reply } = allowances({
        contextLimit: state.contextLimit,
        cap: contextCap(caps.value, state.backend),
        maxNewTokens: probe.maxNewTokens,
        scale: budgetScale(name),
      });
      // About three characters a token, as for retrieved passages. A rewrite replaces the whole
      // selection, so the model must read all of it: a selection that doesn't fit isn't sent.
      const chars = prompt * 3;
      // The person's system prompt, as much of it as leaves the document room (see systemPromptFor).
      const system = systemPromptFor(ctx.kind === 'slides' ? 'slides' : 'writing', { maxChars: Math.min(systemRoom(prompt), systemFits(chars)) });
      if ((action === 'rewrite' || action === 'shorten') && ctx.selected.trim().length > textRoom(chars - systemChars(system))) return { kind: 'too-long' };
      const req = buildRequest(action, ctx, chars, narrow, system);
      const maxNewTokens = Math.min(req.maxNewTokens, reply);
      const result = await run(req.turns, { maxNewTokens, temperature: req.temperature, contextTokens: prompt }, () => {}, own.signal);
      if (result.interrupted || own.signal.aborted) return { kind: 'cancelled' };
      const text = cleanOutput(result.text, action, ctx, result.tokens >= maxNewTokens);
      const check = checkOutput(text, action, ctx);
      if (check.ok) {
        return action === 'continue' ? { kind: 'ok', ...joinContinuation(check.text, ctx) } : { kind: 'ok', text: check.text, inline: ctx.inline };
      }
      if (import.meta.env.DEV) console.info(`Suggestion dropped (${check.reason}):`, text);
    }
    return { kind: 'none' };
  } finally {
    if (current === own) current = null;
  }
}

/** Stop the suggestion being written, and only that. */
export function cancelSuggestion(): void {
  current?.abort();
}
