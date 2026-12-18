import { describe, expect, it } from 'vitest';
import { COMMANDS, expandSlash, HELP, isHelpCommand, pickedText, slashMatches } from '../src/onebox/help';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

describe('help', () => {
  it.each(COMMANDS.flatMap((c) => c.examples.map((e) => [c.command, e, c.tool] as const)))('/%s: "%s" goes to %s', (_cmd, example, tool) => {
    expect(route(example, DEFAULT_TOOLS)?.tool).toBe(tool);
  });

  it.each(COMMANDS.map((c) => [c.command, c.arg, c.tool] as const))('/%s %s goes to %s', (cmd, arg, tool) => {
    expect(route(expandSlash(`/${cmd} ${arg}`), DEFAULT_TOOLS)?.tool).toBe(tool);
  });

  it('has one entry per shortcut', () => {
    const names = COMMANDS.map((c) => c.command);
    expect(new Set(names).size).toBe(names.length);
    expect(HELP.every((s) => s.commands.length > 0)).toBe(true);
  });
});

describe('slash shortcuts', () => {
  const names = (t: string) => slashMatches(t).map((c) => c.command);

  it('suggests only while the message is a slash and a word', () => {
    expect(names('/')).toHaveLength(8);
    expect(names('/we')).toEqual(['weather']);
    expect(names('/ti')).toEqual(['timer', 'time']);
    // By title too, after names that start with it.
    expect(names('/moon')).toEqual(['moon']);
    expect(names('/sunset')).toEqual(['sun']);
    for (const t of ['', 'weather', 'hi /we', '/weather Lisbon', '/xyzzy']) expect(names(t), t).toEqual([]);
  });

  it('turns a shortcut into the question it stands for', () => {
    expect(expandSlash('/weather Lisbon')).toBe('weather in Lisbon');
    expect(expandSlash('/WEATHER  Lisbon ')).toBe('weather in Lisbon');
    expect(expandSlash('/morse SOS')).toBe('SOS in morse code');
    expect(expandSlash('/calc 2+2')).toBe('2+2');
    expect(expandSlash('/stopwatch')).toBe('stopwatch');
    // A bare shortcut drops its trailing "in", so "/weather" asks about here, not a place called "in".
    expect(expandSlash('/weather')).toBe('weather');
    expect(route(expandSlash('/weather'), DEFAULT_TOOLS)?.tool).toBe('weather');
    expect(expandSlash('/sun')).toBe('sunrise');
    // A picked lead-in sent with nothing typed after it does the same; with a place it's untouched.
    expect(expandSlash('weather in ')).toBe('weather');
    expect(expandSlash('Weather in')).toBe('weather');
    expect(route(expandSlash(pickedText(COMMANDS.find((x) => x.command === 'weather')!).text), DEFAULT_TOOLS)?.tool).toBe('weather');
    expect(expandSlash('weather in Lisbon')).toBe('weather in Lisbon');
    expect(expandSlash('in')).toBe('in');
    // What was typed is kept literally, "$" included.
    expect(expandSlash('/morse A$$B')).toBe('A$$B in morse code');
    // Unknown shortcuts, a shortcut with nothing to fill in, and ordinary messages stay as typed.
    for (const t of ['/xyzzy now', '/morse', '/calc', 'weather in Lisbon', 'a/b']) expect(expandSlash(t), t).toBe(t);
  });

  it('puts the cursor where the text goes', () => {
    const get = (name: string) => COMMANDS.find((c) => c.command === name)!;
    expect(pickedText(get('weather'))).toEqual({ text: 'weather in ', start: 11, end: 11 });
    expect(pickedText(get('morse'))).toEqual({ text: ' in morse code', start: 0, end: 0 });
    expect(pickedText(get('calc'))).toEqual({ text: '15% of 240', start: 0, end: 10 });
  });

  it('knows /help', () => {
    expect(isHelpCommand('/help')).toBe(true);
    expect(isHelpCommand(' /? ')).toBe(true);
    expect(isHelpCommand('/help me with this')).toBe(false);
  });
});
