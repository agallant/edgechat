import { describe, expect, it } from 'vitest';
import { COMMANDS, expandSlash, HELP, isHelpCommand, isOff, isUnfilled, pickedAlone, pickedText, slashMatches } from '../src/onebox/help';
import { DEFAULT_TOOLS, route, type ToolSettings } from '../src/onebox/router';

describe('help', () => {
  it.each(COMMANDS.flatMap((c) => c.examples.map((e) => [c.command, e, c.tool] as const)))('/%s: "%s" goes to %s', (_cmd, example, tool) => {
    expect(route(example, DEFAULT_TOOLS)?.tool).toBe(tool);
  });

  it.each(COMMANDS.map((c) => [c.command, c.arg, c.tool] as const))('/%s %s goes to %s', (cmd, arg, tool) => {
    expect(route(expandSlash(`/${cmd} ${arg}`), DEFAULT_TOOLS)?.tool).toBe(tool);
  });

  // "Off in Settings" is shown exactly when a switch its examples need is off.
  it.each(COMMANDS.map((c) => [c.command, c] as const))('/%s lists the switches it needs', (_cmd, c) => {
    const none = Object.fromEntries(Object.keys(DEFAULT_TOOLS).map((k) => [k, false])) as unknown as ToolSettings;
    const only = { ...none, ...Object.fromEntries(c.needs.map((k) => [k, true])) };
    expect(isOff(c, only)).toBe(false);
    for (const e of c.examples) expect(route(e, only)?.tool, e).toBe(c.tool);
    for (const k of c.needs) {
      const without = { ...only, [k]: false };
      expect(isOff(c, without)).toBe(true);
      // Without it, the example goes elsewhere, or (sunrise) is answered without the place lookup.
      const answered = c.examples.every((e) => {
        const r = route(e, without);
        return r?.tool === c.tool && !(r.tool === 'sky' && !r.lookup);
      });
      expect(answered, `${c.command} without ${k}`).toBe(false);
    }
  });

  it('sends a picked lead-in on its own as asking about here', () => {
    const weather = pickedText(COMMANDS.find((x) => x.command === 'weather')!).text;
    expect(pickedAlone(weather)).toBe('weather');
    expect(route(pickedAlone(weather), DEFAULT_TOOLS)?.tool).toBe('weather');
    // Anything but a lead-in exactly as picked stays as it is.
    for (const t of ['weather in Lisbon', 'Weather in ', 'STOPWATCH', 'stopwatch', 'in', '']) expect(pickedAlone(t), t).toBe(t);
  });

  it('knows a picked template still waiting for its subject', () => {
    const morse = pickedText(COMMANDS.find((x) => x.command === 'morse')!).text;
    expect(isUnfilled(morse)).toBe(true);
    // Spaces where the subject goes count as nothing typed, for every template.
    for (const t of ['   in morse code', ' to rgb', '\t to rgb']) expect(isUnfilled(t), t).toBe(true);
    for (const t of ['SOS in morse code', ' x in morse code', 'red to rgb', 'weather in ', '']) expect(isUnfilled(t), t).toBe(false);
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
    // Messages without a shortcut are sent as typed, case and all.
    for (const t of ['weather in ', 'time in', 'STOPWATCH']) expect(expandSlash(t), t).toBe(t);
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
