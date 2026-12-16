import { describe, expect, it } from 'vitest';
import { answerReference, detectReference, fromMorse, toMorse, toNato } from '../src/onebox/reference';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

const answer = (q: string) => {
  const i = detectReference(q);
  if (!i) throw new Error(`not detected: ${q}`);
  return answerReference(i);
};

describe('NATO alphabet', () => {
  it('spells', () => {
    expect(toNato('Hi 5!')).toEqual(['Hotel', 'India', '/', 'Five', '!']);
    expect(toNato('Zoë')).toEqual(['Zulu', 'Oscar', 'Echo']);
  });

  it('detects', () => {
    expect(detectReference('spell Gallant in the NATO alphabet')).toEqual({ kind: 'nato', text: 'Gallant' });
    expect(detectReference('how do you say "AB12" in phonetic alphabet?')).toEqual({ kind: 'nato', text: 'AB12' });
    expect(detectReference('nato: XK7')).toEqual({ kind: 'nato', text: 'XK7' });
    expect(answer('nato for abc').markdown).toContain('Alfa Bravo Charlie');
    expect(detectReference('what is the nato alphabet')).toBeNull();
  });
});

describe('Morse code', () => {
  it('round-trips', () => {
    expect(toMorse('SOS help')).toEqual({ morse: '... --- ... / .... . .-.. .--.', skipped: [] });
    expect(toMorse('hi #1')).toEqual({ morse: '.... .. / .----', skipped: ['#'] });
    expect(fromMorse('... --- ... / .... . .-.. .--.')).toEqual({ text: 'SOS HELP', unknown: 0 });
    expect(fromMorse('•••  –––  •••')).toEqual({ text: 'SOS', unknown: 0 });
    expect(fromMorse('.... ........')).toEqual({ text: 'H?', unknown: 1 });
  });

  it('detects both ways', () => {
    expect(detectReference('SOS in morse code')).toEqual({ kind: 'morse', direction: 'encode', text: 'SOS' });
    expect(detectReference('translate hello world to morse')).toEqual({ kind: 'morse', direction: 'encode', text: 'hello world' });
    expect(detectReference('decode morse: .... ..')).toEqual({ kind: 'morse', direction: 'decode', text: '.... ..' });
    expect(detectReference('.... .. / - .... . .-. .')).toEqual({ kind: 'morse', direction: 'decode', text: '.... .. / - .... . .-. .' });
    expect(detectReference('... --- ... to morse')).toMatchObject({ direction: 'decode' });
    expect(answer('SOS in morse').markdown).toContain('... --- ...');
    expect(detectReference('what is morse code')).toBeNull();
    expect(detectReference('...')).toBeNull();
  });

  it('decodes "decode … in morse" instead of encoding the command', () => {
    expect(detectReference('decode .... .. in morse')).toEqual({ kind: 'morse', direction: 'decode', text: '.... ..' });
    expect(answer('decode .... .. in morse').markdown).toContain('HI');
  });

  it('keeps punctuation in a payload after a colon', () => {
    expect(detectReference('morse: hi!')).toEqual({ kind: 'morse', direction: 'encode', text: 'hi!' });
    expect(answer('morse: hi!').markdown).toContain('.... .. -.-.--');
    expect(detectReference('nato: ok?')).toEqual({ kind: 'nato', text: 'ok?' });
    // Everything after the colon is the text, even when it reads like a request.
    expect(detectReference('morse: hi in morse')).toEqual({ kind: 'morse', direction: 'encode', text: 'hi in morse' });
    expect(detectReference('nato: spell ok in nato')).toEqual({ kind: 'nato', text: 'spell ok in nato' });
    // A payload can run over several lines.
    expect(detectReference('morse: hi\nin morse')).toEqual({ kind: 'morse', direction: 'encode', text: 'hi\nin morse' });
    expect(detectReference('nato: hi\nthere')).toEqual({ kind: 'nato', text: 'hi\nthere' });
    expect(detectReference('spell hi\nthere in nato')).toEqual({ kind: 'nato', text: 'hi\nthere' });
    expect(answer('morse: hi\nthere').markdown).toContain('.... .. / - .... . .-. .');
    // The wording's own question mark is still dropped.
    expect(detectReference('how do you say hi in morse code?')).toEqual({ kind: 'morse', direction: 'encode', text: 'hi' });
  });
});

describe('HTTP status codes', () => {
  it.each([
    ['what is http 404', '404 Not Found'],
    ['429 status code', '429 Too Many Requests'],
    ['what does a 503 error mean', '503 Service Unavailable'],
    ['http status 418', "418 I'm a teapot"],
  ])('%s', (q, headline) => {
    expect(answer(q).card?.headline).toBe(headline);
  });

  it('only knows real codes, and only when asked about HTTP', () => {
    expect(detectReference('http 299')).toBeNull();
    expect(detectReference('what is 404')).toBeNull();
    expect(answer('error 500').card?.label).toBe('HTTP status · Server error');
  });

  it('routes', () => {
    expect(route('what is http 404', DEFAULT_TOOLS)?.tool).toBe('reference');
    expect(route('spell bob in nato alphabet', DEFAULT_TOOLS)?.tool).toBe('reference');
  });
});
