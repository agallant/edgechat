import { allowances, budgetScale, contextCap } from '../llm/budget';
import { caps, engine, generate, generating, loadedModel } from '../llm/engine';
import type { ChatTurn, GenerationOptions } from '../llm/protocol';
import type { GenerationResult } from '../llm/engine';
import { systemPromptFor, systemRoom } from '../chat/active-prompt';
import { checkFormula, cleanExplanation, cleanFormula, explainRequest, formulaRequest, type SheetContext, type SheetRequest } from './assist';

type Generate = (turns: ChatTurn[], options: GenerationOptions, onToken: (t: string) => void, signal?: AbortSignal) => Promise<GenerationResult>;

export type FormulaResult = { kind: 'ok'; formula: string } | { kind: 'none'; reason: string } | { kind: 'busy' } | { kind: 'cancelled' };
export type ExplainResult = { kind: 'ok'; text: string } | { kind: 'none'; reason: string } | { kind: 'busy' } | { kind: 'cancelled' };

let current: AbortController | null = null;

/** The room a request has on the loaded model, and the system prompt that fits in it. */
function budget(maxNewTokens: number) {
  const state = engine.value;
  if (state.kind !== 'ready') return null;
  const { prompt, reply } = allowances({
    contextLimit: state.contextLimit,
    cap: contextCap(caps.value, state.backend),
    maxNewTokens,
    scale: budgetScale(loadedModel.value?.name ?? state.modelId),
  });
  const chars = prompt * 3;
  const system = systemPromptFor('sheet', { maxChars: Math.min(systemRoom(prompt), Math.floor(chars / 4)) });
  return { prompt, reply, chars, system };
}

async function ask(req: SheetRequest, b: { prompt: number; reply: number }, signal: AbortSignal, run: Generate) {
  return run(req.turns, { maxNewTokens: Math.min(req.maxNewTokens, b.reply), temperature: req.temperature, contextTokens: b.prompt }, () => {}, signal);
}

function begin(): AbortController {
  const own = new AbortController();
  current?.abort();
  current = own;
  return own;
}

/** Ask the loaded model for a formula from a description; checked, and retried once narrower. */
export async function suggestFormula(ctx: SheetContext, description: string, run: Generate = generate): Promise<FormulaResult> {
  if (engine.value.kind !== 'ready') return { kind: 'none', reason: 'No model is loaded.' };
  if (generating.value) return { kind: 'busy' };
  const own = begin();
  let reason = '';
  try {
    for (const narrow of [false, true]) {
      const b = budget(formulaRequest(ctx, description, Infinity, '', narrow)!.maxNewTokens);
      if (!b) return { kind: 'none', reason: 'No model is loaded.' };
      const req = formulaRequest(ctx, description, b.chars, b.system, narrow);
      if (!req) return { kind: 'none', reason: 'the description is too long for this model' };
      const result = await ask(req, b, own.signal, run);
      if (result.interrupted || own.signal.aborted) return { kind: 'cancelled' };
      const check = checkFormula(cleanFormula(result.text), ctx);
      if (check.ok) return { kind: 'ok', formula: check.formula };
      reason = check.reason;
      if (import.meta.env.DEV) console.info(`Formula suggestion dropped (${check.reason}):`, result.text);
    }
    return { kind: 'none', reason };
  } finally {
    if (current === own) current = null;
  }
}

/** Ask the loaded model what a cell's formula works out, in a few plain sentences. */
export async function explainFormula(ctx: SheetContext, run: Generate = generate): Promise<ExplainResult> {
  if (engine.value.kind !== 'ready') return { kind: 'none', reason: 'No model is loaded.' };
  if (generating.value) return { kind: 'busy' };
  const own = begin();
  try {
    const probe = explainRequest(ctx, Infinity);
    if (!probe) return { kind: 'none', reason: 'this cell has no formula' };
    const b = budget(probe.maxNewTokens);
    if (!b) return { kind: 'none', reason: 'No model is loaded.' };
    const req = explainRequest(ctx, b.chars, b.system);
    if (!req) return { kind: 'none', reason: 'the formula is too long for this model' };
    const result = await ask(req, b, own.signal, run);
    if (result.interrupted || own.signal.aborted) return { kind: 'cancelled' };
    const text = cleanExplanation(result.text);
    return text ? { kind: 'ok', text } : { kind: 'none', reason: 'the reply wasn’t an explanation' };
  } finally {
    if (current === own) current = null;
  }
}

export function cancelSheetHelp(): void {
  current?.abort();
}
