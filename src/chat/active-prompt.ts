import { paramsB } from '../llm/catalog';
import { loadedModel } from '../llm/engine';
import { settings } from '../settings';
import { collections } from '../zim/collections';
import { usesOffline } from '../zim/mode';
import { renderSystemPrompt, type PromptTask } from './system-prompt';

/** The share of a prompt the system prompt may use: the question, sources or document need the rest. */
const SHARE = 0.2;

/** Characters of system prompt a prompt of `promptTokens` has room for (about three a token). */
export function systemRoom(promptTokens: number): number {
  return Math.floor(promptTokens * 3 * SHARE);
}

/**
 * The system prompt for `task` as the person set it up, for the loaded model; '' when it's off.
 * Given `maxChars`, a prompt longer than that gets the short wording, and is left out of this
 * request when even that doesn't fit: a device whose budget was cut after crashes, or a very
 * long custom prompt, mustn't push the question or the document out of what the model can read.
 */
export function systemPromptFor(task: PromptTask, opts: { maxChars?: number; now?: Date } = {}): string {
  const s = settings.value;
  if (!s.systemPromptOn) return '';
  const env = {
    task,
    tools: s.tools,
    date: opts.now ?? new Date(),
    tiny: isTinyModel(loadedModel.value?.params),
    knowledge: usesOffline(s, collections.value.length > 0),
  };
  const full = renderSystemPrompt(s.systemPrompt, env);
  const max = opts.maxChars ?? Infinity;
  if (full.length <= max) return full;
  const short = env.tiny ? full : renderSystemPrompt(s.systemPrompt, { ...env, tiny: true });
  return short.length <= max ? short : '';
}

/** Under half a billion parameters: the shortest wording. Unknown size counts as not tiny. */
function isTinyModel(params: string | undefined): boolean {
  const b = paramsB(params);
  return b > 0 && b < 0.5;
}
