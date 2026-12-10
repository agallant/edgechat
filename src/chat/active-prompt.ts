import { paramsB } from '../llm/catalog';
import { loadedModel } from '../llm/engine';
import { settings } from '../settings';
import { renderSystemPrompt, type PromptTask } from './system-prompt';

/** The system prompt for `task` as the person set it up, for the loaded model; '' when it's off. */
export function systemPromptFor(task: PromptTask, now = new Date()): string {
  const s = settings.value;
  if (!s.systemPromptOn) return '';
  return renderSystemPrompt(s.systemPrompt, { task, tools: s.tools, date: now, tiny: isTinyModel(loadedModel.value?.params) });
}

/** Under half a billion parameters: the shortest wording. Unknown size counts as not tiny. */
function isTinyModel(params: string | undefined): boolean {
  const b = paramsB(params);
  return b > 0 && b < 0.5;
}
