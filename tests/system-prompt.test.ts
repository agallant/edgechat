import { describe, expect, it } from 'vitest';
import { buildRequest, WRITING_RULES, type WriteContext } from '../src/artifacts/suggest';
import { systemPromptFor, systemRoom } from '../src/chat/active-prompt';
import { DEFAULT_SYSTEM_PROMPT, PREVIOUS_DEFAULTS, renderSystemPrompt, type PromptEnv } from '../src/chat/system-prompt';
import { DEFAULT_TOOLS, type ToolSettings } from '../src/onebox/router';
import { DEFAULTS, parseSettings, settings } from '../src/settings';
import { collections } from '../src/zim/collections';

const date = new Date(2026, 11, 10);
const env = (over: Partial<PromptEnv> = {}): PromptEnv => ({ task: 'chat', tools: { ...DEFAULT_TOOLS }, date, ...over });
const allOff = Object.fromEntries(Object.keys(DEFAULT_TOOLS).map((k) => [k, false])) as unknown as ToolSettings;

describe('renderSystemPrompt', () => {
  it('fills in the date, the task and what the app provides', () => {
    const p = renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env());
    expect(p).not.toMatch(/\{(date|task|resources)\}/);
    expect(p).toContain('2026');
    expect(p).toContain('Help with questions');
    expect(p).toContain('passages from Wikipedia and the user’s notes');
    expect(p).toContain('cite them like [1]');
    expect(p).toContain('The app answers maths, unit conversions and dates, weather, exchange rates, word definitions, public holidays, recent earthquakes, books, papers by DOI, crypto prices and facts such as populations and capitals by itself.');
    expect(p).toContain('can’t browse the web');
    expect(p).toMatch(/say so plainly/);
    expect(p).not.toMatch(/\n{3,}/);
  });

  it('stays small: read with every message by models with little room', () => {
    expect(renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env()).length).toBeLessThan(1000);
    expect(renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ tiny: true })).length).toBeLessThan(600);
  });

  it('names offline collections first when the device has any', () => {
    const p = renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ knowledge: true }));
    expect(p).toContain('passages from offline collections on this device, Wikipedia and the user’s notes');
    const only = renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ knowledge: true, tools: allOff }));
    expect(only).toContain('passages from offline collections on this device to the message');
    expect(renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ knowledge: true })).length).toBeLessThan(1000);
  });

  it('only mentions sources and tools that are on', () => {
    const p = renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ tools: { ...allOff, notes: true } }));
    expect(p).toContain('passages from the user’s notes');
    expect(p).not.toContain('Wikipedia');
    expect(p).not.toContain('The app answers');
    const none = renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ tools: allOff }));
    expect(none).not.toContain('passages');
    expect(none).toContain('can’t browse the web');
  });

  it('describes writing slides, without the chat sources', () => {
    const p = renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ task: 'slides' }));
    expect(p).toMatch(/slide deck/);
    expect(p).not.toMatch(/Wikipedia/);
    expect(renderSystemPrompt('{task}', env({ task: 'slides', tiny: true }))).toBe('Right now you are helping the user write slides.');
  });

  it('describes writing a document, without the chat sources', () => {
    const p = renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ task: 'writing' }));
    expect(p).toContain('helping the user write a document');
    expect(p).toContain('don’t invent facts');
    expect(p).not.toContain('Help with questions');
    expect(p).not.toContain('passages');
  });

  it('uses the shortest wording for a tiny model', () => {
    const p = renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env({ tiny: true }));
    expect(p).toContain('cite them like [1]');
    expect(p).toContain('Answer clearly and briefly.');
    expect(p).not.toContain('Help with questions');
    expect(p).not.toContain('The app answers');
  });

  it("keeps the person's own text and unknown braces, and an empty template stays empty", () => {
    expect(renderSystemPrompt('Talk like a pirate. {name} {date}', env())).toMatch(/^Talk like a pirate\. \{name\} .*2026/);
    expect(renderSystemPrompt('', env())).toBe('');
    expect(renderSystemPrompt('{resources}', env({ task: 'writing', tiny: true }))).toBe('');
  });

  it('drops spaces and tabs at line ends only, and quickly even for a long run inside a line', () => {
    expect(renderSystemPrompt('a  \t\nb\r\n c \t', env())).toBe('a\nb\r\n c');
    expect(renderSystemPrompt('a \r\nb\t\rc \u2028d \u2029e', env())).toBe('a\r\nb\rc\u2028d\u2029e');
    const long = `x${' '.repeat(200_000)}y`;
    const start = performance.now();
    expect(renderSystemPrompt(long, env())).toBe(long);
    expect(performance.now() - start).toBeLessThan(200);
    const lines = 'line \u2028'.repeat(200_000);
    const t = performance.now();
    expect(renderSystemPrompt(lines, env())).toBe('line\u2028'.repeat(200_000).slice(0, -1));
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe('systemPromptFor', () => {
  it('fits the room it is given: whole, then the short wording, then nothing', () => {
    settings.value = { ...DEFAULTS };
    const full = systemPromptFor('chat', { now: date });
    expect(full).toContain('The app answers');
    const short = systemPromptFor('chat', { now: date, maxChars: full.length - 1 });
    expect(short.length).toBeLessThan(full.length);
    expect(short).toContain('Answer clearly and briefly.');
    expect(systemPromptFor('chat', { now: date, maxChars: 100 })).toBe('');
    // A 2,048-token prompt holds the whole default; the 384-token floor holds none of it.
    expect(full.length).toBeLessThanOrEqual(systemRoom(2048));
    expect(systemPromptFor('chat', { now: date, maxChars: systemRoom(384) })).toBe('');
  });

  it('names offline collections only when lookups use them', () => {
    const saved = collections.value;
    collections.value = [{ id: 'c', file: 'c.zim', title: 'Chemistry', size: 1, addedAt: 0 }];
    settings.value = { ...DEFAULTS };
    expect(systemPromptFor('chat', { now: date })).toContain('offline collections on this device');
    settings.value = { ...DEFAULTS, offlineLookups: false };
    expect(systemPromptFor('chat', { now: date })).not.toContain('offline collections');
    collections.value = [];
    settings.value = { ...DEFAULTS };
    expect(systemPromptFor('chat', { now: date })).not.toContain('offline collections');
    collections.value = saved;
  });

  it('is empty when turned off', () => {
    settings.value = { ...DEFAULTS, systemPromptOn: false };
    expect(systemPromptFor('chat')).toBe('');
    settings.value = { ...DEFAULTS };
  });
});

describe('system prompt settings', () => {
  it('is on with the default template unless changed', () => {
    expect(DEFAULTS.systemPromptOn).toBe(true);
    expect(DEFAULTS.systemPrompt).toBe(DEFAULT_SYSTEM_PROMPT);
  });

  it('moves a prompt left at the old default to the new one, and keeps an edited one', () => {
    expect(parseSettings(JSON.stringify({ systemPrompt: PREVIOUS_DEFAULTS[0] })).systemPrompt).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(parseSettings(JSON.stringify({ systemPrompt: 'Be terse.' })).systemPrompt).toBe('Be terse.');
    expect(parseSettings(JSON.stringify({ systemPrompt: '' })).systemPrompt).toBe('');
  });

  it('remembers turning it off', () => {
    expect(parseSettings(JSON.stringify({ systemPromptOn: false })).systemPromptOn).toBe(false);
    expect(parseSettings(JSON.stringify({})).systemPromptOn).toBe(true);
  });
});

describe('writing requests', () => {
  const ctx: WriteContext = { title: 'Trip', before: 'We left early.', selected: '', after: '', inline: true };

  it('put the writing rules after the person’s prompt, and keep them when it is off', () => {
    const own = buildRequest('continue', ctx, 4000, false, 'You are EdgeChat.');
    expect(own.turns[0]).toEqual({ role: 'system', content: `You are EdgeChat.\n\n${WRITING_RULES}` });
    expect(buildRequest('continue', ctx, 4000).turns[0]).toEqual({ role: 'system', content: WRITING_RULES });
  });

  it('leave the document less room as the system prompt grows', () => {
    const long = 'x'.repeat(3000);
    const doc = { ...ctx, before: 'word '.repeat(2000) };
    const plain = buildRequest('continue', doc, 6000).turns[1]!.content.length;
    const withPrompt = buildRequest('continue', doc, 6000, false, long).turns[1]!.content.length;
    expect(plain - withPrompt).toBeGreaterThan(2500);
  });
});
