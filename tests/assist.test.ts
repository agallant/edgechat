import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelSuggestion, suggest } from '../src/artifacts/assist';
import { WRITING_RULES, type WriteContext } from '../src/artifacts/suggest';
import { engine, generating } from '../src/llm/engine';
import type { ChatTurn, GenerationOptions } from '../src/llm/protocol';
import { DEFAULTS, settings } from '../src/settings';

const ctx = (over: Partial<WriteContext> = {}): WriteContext => ({ title: 'Notes', before: '', selected: '', after: '', inline: false, ...over });
const ready = (contextLimit: number) => {
  engine.value = { kind: 'ready', modelId: 'test-model', backend: 'webgpu', dtype: 'q4', contextLimit };
};
const sentences = (n: number) => Array.from({ length: n }, (_, i) => `Sentence number ${i} says something about the plan.`).join(' ');

afterEach(() => {
  settings.value = { ...DEFAULTS };
  engine.value = { kind: 'idle' };
  generating.value = false;
});

describe('writing help requests', () => {
  it('sizes the reply from the whole selection', async () => {
    ready(8192);
    const selected = sentences(24); // about 1,200 characters
    let asked: GenerationOptions | undefined;
    await suggest('rewrite', ctx({ selected }), async (_t, options) => {
      asked = options;
      return { text: '', tokens: 0, seconds: 0, dropped: 0, interrupted: false };
    });
    expect(selected.length).toBeGreaterThan(1100);
    // A cut-down selection would have asked for at most 182 tokens.
    expect(asked?.maxNewTokens).toBeGreaterThan(300);
  });

  it("doesn't send a selection the model can't read whole", async () => {
    ready(1024);
    const run = vi.fn();
    const r = await suggest('shorten', ctx({ selected: sentences(200) }), run);
    expect(r.kind).toBe('too-long');
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps the system prompt to what leaves the document room', async () => {
    const sent: string[] = [];
    const run = async (turns: ChatTurn[]) => {
      sent.push(turns[0]?.content ?? '');
      return { text: '', tokens: 0, seconds: 0, dropped: 0, interrupted: false };
    };
    const asks = () => suggest('continue', ctx({ before: 'We left early.' }), run);
    ready(8192);
    await asks();
    expect(sent.at(-1)).toContain('Today is'); // room enough: the whole prompt
    ready(600); // a budget at its smallest: the prompt is left out, the writing rules stay
    await asks();
    expect(sent.at(-1)).toBe(WRITING_RULES);
    ready(8192);
    settings.value = { ...DEFAULTS, systemPrompt: 'Be helpful. '.repeat(2000) }; // longer than any room
    await asks();
    expect(sent.at(-1)).toBe(WRITING_RULES);
  });

  it('stops its own generation and nothing else', async () => {
    ready(8192);
    let signal: AbortSignal | undefined;
    const pending = suggest('rewrite', ctx({ selected: sentences(3) }), (_t, _o, _tok, s) => {
      signal = s;
      return new Promise((resolve) =>
        s?.addEventListener('abort', () => resolve({ text: '', tokens: 0, seconds: 0, dropped: 0, interrupted: true })),
      );
    });
    await vi.waitFor(() => expect(signal).toBeDefined());
    cancelSuggestion();
    expect(signal?.aborted).toBe(true);
    expect((await pending).kind).toBe('cancelled');
  });
});
