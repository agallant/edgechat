import { allowances, budgetScale, contextCap } from '../llm/budget';
import { caps, engine, generate, generating, loadedModel } from '../llm/engine';
import { systemPromptFor, systemRoom } from '../chat/active-prompt';
import { checkCode, cleanCode, cleanExplanation, codeRequest, explainRequest, mergeWithCell, type ErrorContext, type NotebookContext } from './assist';
import { analyzeCells, python } from './python';

export type CodeResult = { kind: 'ok'; code: string } | { kind: 'none'; reason: string } | { kind: 'busy' } | { kind: 'cancelled' };

let current: AbortController | null = null;

/** Ask the loaded model for the cell's code, retrying once with a narrower request. */
export async function suggestCode(ctx: NotebookContext): Promise<CodeResult> {
  const state = engine.value;
  if (state.kind !== 'ready') return { kind: 'none', reason: 'No model is loaded.' };
  if (generating.value) return { kind: 'busy' };
  const own = new AbortController();
  current?.abort();
  current = own;
  let reason = '';
  try {
    for (const narrow of [false, true]) {
      if (own.signal.aborted) return { kind: 'cancelled' };
      const probe = codeRequest(ctx, Infinity, '', narrow)!;
      const { prompt, reply } = allowances({
        contextLimit: state.contextLimit,
        cap: contextCap(caps.value, state.backend),
        maxNewTokens: probe.maxNewTokens,
        scale: budgetScale(loadedModel.value?.name ?? state.modelId),
      });
      const chars = prompt * 3;
      const system = systemPromptFor('notebook', { maxChars: Math.min(systemRoom(prompt), Math.floor(chars / 4)) });
      const req = codeRequest(ctx, chars, system, narrow);
      if (!req) return { kind: 'none', reason: 'the cell is too long for this model' };
      const maxNewTokens = Math.min(req.maxNewTokens, reply);
      const result = await generate(req.turns, { maxNewTokens, temperature: req.temperature, contextTokens: prompt }, () => {}, own.signal);
      if (result.interrupted || own.signal.aborted) return { kind: 'cancelled' };
      const code = mergeWithCell(ctx.cell, cleanCode(result.text));
      // Python's own parser, when Python is already running (it isn't started just for this).
      const analysis = python.value.kind === 'ready' ? (await analyzeCells([{ id: 'suggestion', code }]))[0] : undefined;
      if (own.signal.aborted) return { kind: 'cancelled' };
      const check = checkCode(code, ctx.defined, analysis, ctx.others);
      if (check.ok) return { kind: 'ok', code: check.code };
      reason = check.reason;
      if (import.meta.env.DEV) console.info(`Code suggestion dropped (${check.reason}):`, code);
    }
    return { kind: 'none', reason };
  } finally {
    if (current === own) current = null;
  }
}

export type ExplainResult = { kind: 'ok'; text: string } | { kind: 'none'; reason: string } | { kind: 'busy' } | { kind: 'cancelled' };

/** Ask the loaded model why a cell failed, in a few plain sentences. */
export async function explainError(ctx: ErrorContext): Promise<ExplainResult> {
  const state = engine.value;
  if (state.kind !== 'ready') return { kind: 'none', reason: 'No model is loaded.' };
  if (generating.value) return { kind: 'busy' };
  const own = new AbortController();
  current?.abort();
  current = own;
  try {
    const probe = explainRequest(ctx, Infinity)!;
    const { prompt, reply } = allowances({
      contextLimit: state.contextLimit,
      cap: contextCap(caps.value, state.backend),
      maxNewTokens: probe.maxNewTokens,
      scale: budgetScale(loadedModel.value?.name ?? state.modelId),
    });
    const chars = prompt * 3;
    const system = systemPromptFor('notebook', { maxChars: Math.min(systemRoom(prompt), Math.floor(chars / 4)) });
    const req = explainRequest(ctx, chars, system);
    if (!req) return { kind: 'none', reason: 'the cell is too long for this model' };
    const result = await generate(req.turns, { maxNewTokens: Math.min(req.maxNewTokens, reply), temperature: req.temperature, contextTokens: prompt }, () => {}, own.signal);
    if (result.interrupted || own.signal.aborted) return { kind: 'cancelled' };
    const text = cleanExplanation(result.text);
    return text ? { kind: 'ok', text } : { kind: 'none', reason: 'the reply wasn’t an explanation' };
  } finally {
    if (current === own) current = null;
  }
}

export function cancelCodeSuggestion(): void {
  current?.abort();
}
