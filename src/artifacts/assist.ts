import { allowances, budgetScale, contextCap } from '../llm/budget';
import { caps, engine, generate, generating, interrupt, loadedModel, type GenerationResult } from '../llm/engine';
import type { ChatTurn, GenerationOptions } from '../llm/protocol';
import { buildRequest, checkOutput, cleanOutput, joinContinuation, type WriteAction, type WriteContext } from './suggest';

export type SuggestResult =
  | { kind: 'ok'; text: string; inline: boolean }
  /** Both tries failed a check: nothing to show. */
  | { kind: 'none' }
  | { kind: 'busy' }
  | { kind: 'cancelled' };

type Generate = (turns: ChatTurn[], options: GenerationOptions, onToken: (t: string) => void) => Promise<GenerationResult>;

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
  for (const narrow of [false, true]) {
    const probe = buildRequest(action, ctx, 0, narrow);
    const { prompt, reply } = allowances({
      contextLimit: state.contextLimit,
      cap: contextCap(caps.value, state.backend),
      maxNewTokens: probe.maxNewTokens,
      scale: budgetScale(name),
    });
    // About three characters a token, as for retrieved passages.
    const req = buildRequest(action, ctx, prompt * 3, narrow);
    const maxNewTokens = Math.min(req.maxNewTokens, reply);
    const result = await run(req.turns, { maxNewTokens, temperature: req.temperature, contextTokens: prompt }, () => {});
    if (result.interrupted) return { kind: 'cancelled' };
    const text = cleanOutput(result.text, action, ctx, result.tokens >= maxNewTokens);
    const check = checkOutput(text, action, ctx);
    if (check.ok) {
      return action === 'continue' ? { kind: 'ok', ...joinContinuation(check.text, ctx) } : { kind: 'ok', text: check.text, inline: ctx.inline };
    }
    if (import.meta.env.DEV) console.info(`Suggestion dropped (${check.reason}):`, text);
  }
  return { kind: 'none' };
}

/** Stop a suggestion being written. */
export function cancelSuggestion(): void {
  interrupt();
}
