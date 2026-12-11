import { effect, signal } from '@preact/signals';
import { DEFAULT_SYSTEM_PROMPT, PREVIOUS_DEFAULTS } from './chat/system-prompt';
import { DEFAULT_TOOLS, type ToolSettings } from './onebox/router';

export { DEFAULT_SYSTEM_PROMPT };

export type Theme = 'system' | 'light' | 'dark';

export interface Settings {
  /** The system prompt template, with `{date}`, `{task}` and `{resources}` filled in per request. */
  systemPrompt: string;
  /** Off: the model gets no system prompt in chat (writing help keeps its format rules). */
  systemPromptOn: boolean;
  temperature: number;
  maxNewTokens: number;
  theme: Theme;
  /** Last model the user chose; reloaded automatically on the next visit if it's downloaded. */
  lastModelId: string | null;
  /** Run on the CPU even when WebGPU is available (a workaround for flaky GPU drivers). */
  preferCpu: boolean;
  /** Which one-box tools may answer before the model. */
  tools: ToolSettings;
  /** Look factual questions up in offline collections, when there are any. */
  offlineLookups: boolean;
}

export const DEFAULTS: Settings = {
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  systemPromptOn: true,
  temperature: 0.7,
  maxNewTokens: 512,
  theme: 'system',
  lastModelId: null,
  preferCpu: false,
  tools: { ...DEFAULT_TOOLS },
  offlineLookups: true,
};

const KEY = 'edgechat:settings';

export function parseSettings(raw: string | null): Settings {
  if (!raw) return { ...DEFAULTS };
  try {
    const v = JSON.parse(raw) as Partial<Settings>;
    return {
      // A prompt left at an earlier default moves to the current one; an edited one is kept.
      systemPrompt:
        typeof v.systemPrompt === 'string' && !PREVIOUS_DEFAULTS.includes(v.systemPrompt) ? v.systemPrompt : DEFAULTS.systemPrompt,
      systemPromptOn: v.systemPromptOn !== false,
      temperature: clamp(Number(v.temperature ?? DEFAULTS.temperature), 0, 1.5, DEFAULTS.temperature),
      maxNewTokens: Math.round(clamp(Number(v.maxNewTokens ?? DEFAULTS.maxNewTokens), 64, 2048, DEFAULTS.maxNewTokens)),
      theme: v.theme === 'light' || v.theme === 'dark' ? v.theme : 'system',
      lastModelId: typeof v.lastModelId === 'string' ? v.lastModelId : null,
      preferCpu: v.preferCpu === true,
      tools: parseTools(v.tools),
      offlineLookups: v.offlineLookups !== false,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function parseTools(v: unknown): ToolSettings {
  const t = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof ToolSettings, unknown>>;
  const out = { ...DEFAULT_TOOLS };
  for (const k of Object.keys(out) as (keyof ToolSettings)[]) {
    if (typeof t[k] === 'boolean') out[k] = t[k];
  }
  return out;
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function read(): Settings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings = signal<Settings>(read());

export function updateSettings(patch: Partial<Settings>): void {
  settings.value = { ...settings.value, ...patch };
}

effect(() => {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings.value));
  } catch {
    // Private mode or storage full: settings just won't persist.
  }
});
