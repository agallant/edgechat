/**
 * Small reference tables bundled with the app: spelling in the NATO alphabet, Morse code both
 * ways, and HTTP status codes. All on the device.
 */
import { codeBlock } from './texttools';
import type { ToolAnswer } from './types';

export type ReferenceIntent =
  | { kind: 'nato'; text: string }
  | { kind: 'morse'; direction: 'encode' | 'decode'; text: string }
  | { kind: 'http'; code: number };

export function detectReference(message: string): ReferenceIntent | null {
  const full = message.trim();
  if (full.length > 500) return null;
  const lead = /^(?:(?:please|can you|could you|how do (?:you|i)|what(?:'s| is)(?: the)?)\s+)+/i;
  // Trailing "?" or "!" is dropped from a request's wording, but kept in a payload after a colon
  // ("morse: hi!"), where it's part of the text.
  const s = full.replace(/[?!]+$/, '').replace(lead, '');
  const payload = full.replace(lead, '');
  // A colon form is matched first: everything after the colon is the text ("nato: spell it").
  let m = /^(?:nato(?: phonetic)?(?: alphabet)?|phonetic alphabet)(?: for| spelling(?: of)?)?\s*:\s*(.+)$/is.exec(payload);
  m ??= /^(?:spell|say)\s+(.+?)\s+(?:in|using|with)\s+(?:the\s+)?(?:nato|phonetic|nato phonetic|military|radio)(?: phonetic)?(?: alphabet)?$/is.exec(s);
  m ??= /^(?:nato|phonetic)(?: spelling)? (?:for|of) (.+)$/is.exec(s);
  if (m) {
    const text = unquote(m[1] ?? '');
    return /[a-z\d]/i.test(text) && text.length <= 100 ? { kind: 'nato', text } : null;
  }
  // Decoding comes first, so "decode .... .. in morse" isn't read as text to encode.
  m = /^(?:decode(?: (?:this|the))?(?: morse(?: code)?)?|morse(?: code)? decode|translate(?: from)? morse(?: code)?|from morse(?: code)?)\s*:?\s*([.\-–—·•_/|\s]+)$/i.exec(s);
  m ??= /^(?:(?:decode|translate)\s+)?([.\-–—·•_/|\s]+?)\s+(?:from|in) morse(?: code)?$/i.exec(s);
  if (m) {
    const text = (m[1] ?? '').trim();
    return isMorse(text) ? { kind: 'morse', direction: 'decode', text } : null;
  }
  m = /^morse(?: code)?(?: for| encode)?\s*:\s*(.+)$/is.exec(payload);
  m ??= /^(?:(?:translate|convert|write|encode|say)\s+)?(.+?)\s+(?:in|to|into)\s+morse(?: code)?$/is.exec(s);
  if (m) {
    const text = unquote(m[1] ?? '');
    // Text already in Morse code, "to morse", is a request to decode it.
    if (isMorse(text)) return { kind: 'morse', direction: 'decode', text };
    return /[a-z\d]/i.test(text) && text.length <= 200 ? { kind: 'morse', direction: 'encode', text } : null;
  }
  // A bare string of dots and dashes is Morse whatever else is said.
  if (isMorse(s) && /\s/.test(s.trim())) return { kind: 'morse', direction: 'decode', text: s.trim() };
  m = /^(?:http(?: status)?(?: code)?|status code|http error|error)\s+(\d{3})(?: status)?(?: code)?(?: mean(?:s|ing)?)?$|^(?:what does |meaning of )?(?:an? )?(?:http )?(\d{3})(?: http)? (?:status|status code|error|response)(?: mean| code)?$/i.exec(s);
  if (m) {
    const code = Number(m[1] ?? m[2]);
    return HTTP[code] ? { kind: 'http', code } : null;
  }
  return null;
}

function unquote(text: string): string {
  return text.trim().replace(/^["“'‘](.*)["”'’]$/s, '$1').trim();
}

const DOT_DASH = /^[.\-–—·•_]+$/;

function isMorse(text: string): boolean {
  const t = text.trim();
  if (!/[.\-–—·•_]/.test(t) || !/^[.\-–—·•_/|\s]+$/.test(t)) return false;
  return t.split(/[\s/|]+/).filter(Boolean).every((w) => DOT_DASH.test(w) && w.length <= 7);
}

// ---- NATO ----

const NATO: Record<string, string> = {
  a: 'Alfa', b: 'Bravo', c: 'Charlie', d: 'Delta', e: 'Echo', f: 'Foxtrot', g: 'Golf', h: 'Hotel',
  i: 'India', j: 'Juliett', k: 'Kilo', l: 'Lima', m: 'Mike', n: 'November', o: 'Oscar', p: 'Papa',
  q: 'Quebec', r: 'Romeo', s: 'Sierra', t: 'Tango', u: 'Uniform', v: 'Victor', w: 'Whiskey',
  x: 'X-ray', y: 'Yankee', z: 'Zulu', '0': 'Zero', '1': 'One', '2': 'Two', '3': 'Three', '4': 'Four',
  '5': 'Five', '6': 'Six', '7': 'Seven', '8': 'Eight', '9': 'Niner',
};

/** Each letter or digit as its NATO word; spaces become " / ", anything else is kept as is. */
export function toNato(text: string): string[] {
  const out: string[] = [];
  for (const ch of text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')) {
    if (/\s/.test(ch)) {
      if (out.length && out[out.length - 1] !== '/') out.push('/');
      continue;
    }
    out.push(NATO[ch.toLowerCase()] ?? ch);
  }
  return out;
}

// ---- Morse ----

const MORSE: Record<string, string> = {
  a: '.-', b: '-...', c: '-.-.', d: '-..', e: '.', f: '..-.', g: '--.', h: '....', i: '..', j: '.---',
  k: '-.-', l: '.-..', m: '--', n: '-.', o: '---', p: '.--.', q: '--.-', r: '.-.', s: '...', t: '-',
  u: '..-', v: '...-', w: '.--', x: '-..-', y: '-.--', z: '--..',
  '0': '-----', '1': '.----', '2': '..---', '3': '...--', '4': '....-', '5': '.....', '6': '-....',
  '7': '--...', '8': '---..', '9': '----.',
  '.': '.-.-.-', ',': '--..--', '?': '..--..', "'": '.----.', '!': '-.-.--', '/': '-..-.', '(': '-.--.',
  ')': '-.--.-', '&': '.-...', ':': '---...', ';': '-.-.-.', '=': '-...-', '+': '.-.-.', '-': '-....-',
  _: '..--.-', '"': '.-..-.', $: '...-..-', '@': '.--.-.',
};
const FROM_MORSE = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));

/** Morse with letters separated by spaces and words by " / ". Characters without a code are dropped. */
export function toMorse(text: string): { morse: string; skipped: string[] } {
  const skipped = new Set<string>();
  const words = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) =>
      [...w]
        .map((c) => {
          const code = MORSE[c];
          if (!code) skipped.add(c);
          return code;
        })
        .filter(Boolean)
        .join(' '),
    )
    .filter(Boolean);
  return { morse: words.join(' / '), skipped: [...skipped] };
}

/** Text from Morse; unknown letters come back as "?" with a count. */
export function fromMorse(morse: string): { text: string; unknown: number } {
  let unknown = 0;
  const norm = morse.replace(/[–—_]/g, '-').replace(/[·•]/g, '.');
  const text = norm
    .trim()
    .split(/\s*[/|]\s*|\s{3,}/)
    .map((w) =>
      w
        .split(/\s+/)
        .filter(Boolean)
        .map((code) => {
          const c = FROM_MORSE[code];
          if (c === undefined) unknown++;
          return c ?? '?';
        })
        .join(''),
    )
    .filter(Boolean)
    .join(' ');
  return { text: text.toUpperCase(), unknown };
}

// ---- HTTP ----

/** Status codes with a name and a one-line meaning (RFC 9110 and common extensions). */
export const HTTP: Record<number, [string, string]> = {
  100: ['Continue', 'The server got the request headers; the client should send the body.'],
  101: ['Switching Protocols', 'The server is switching to the protocol the client asked for, e.g. WebSocket.'],
  103: ['Early Hints', 'Headers sent ahead of the final response so the browser can start preloading.'],
  200: ['OK', 'The request succeeded.'],
  201: ['Created', 'The request succeeded and created a new resource.'],
  202: ['Accepted', 'The request was accepted for processing, which has not finished yet.'],
  204: ['No Content', 'The request succeeded and there is no body to send back.'],
  206: ['Partial Content', 'Only the requested range of the resource is sent (Range requests).'],
  301: ['Moved Permanently', 'The resource has a new permanent URL, given in the Location header.'],
  302: ['Found', 'The resource is temporarily at another URL, given in the Location header.'],
  303: ['See Other', 'The response is at another URL, to be fetched with GET.'],
  304: ['Not Modified', 'The cached copy is still valid; nothing new to send.'],
  307: ['Temporary Redirect', 'Temporarily at another URL; repeat the request there with the same method.'],
  308: ['Permanent Redirect', 'Permanently at another URL; repeat the request there with the same method.'],
  400: ['Bad Request', 'The server could not understand the request (malformed syntax or invalid data).'],
  401: ['Unauthorized', 'Authentication is required and was missing or wrong.'],
  402: ['Payment Required', 'Reserved; some services use it for billing or quota problems.'],
  403: ['Forbidden', 'The server understood the request but refuses it; signing in again won’t help.'],
  404: ['Not Found', 'There is nothing at this URL.'],
  405: ['Method Not Allowed', 'The URL exists but does not accept this method (e.g. POST).'],
  406: ['Not Acceptable', 'No version of the resource matches the Accept headers sent.'],
  408: ['Request Timeout', 'The server gave up waiting for the request.'],
  409: ['Conflict', 'The request conflicts with the current state of the resource, e.g. an edit clash.'],
  410: ['Gone', 'The resource was here but has been removed for good.'],
  411: ['Length Required', 'The server needs a Content-Length header.'],
  412: ['Precondition Failed', 'A condition in the request headers (e.g. If-Match) was not met.'],
  413: ['Content Too Large', 'The request body is larger than the server will take.'],
  414: ['URI Too Long', 'The URL is longer than the server will read.'],
  415: ['Unsupported Media Type', 'The server does not accept the body’s format.'],
  416: ['Range Not Satisfiable', 'The requested range is outside the resource, e.g. past its end.'],
  418: ["I'm a teapot", 'An April Fools’ joke from 1998 (RFC 2324): the server refuses to brew coffee.'],
  421: ['Misdirected Request', 'The request went to a server that can’t answer for this host.'],
  422: ['Unprocessable Content', 'The request is well-formed but its contents are invalid.'],
  423: ['Locked', 'The resource is locked (WebDAV).'],
  425: ['Too Early', 'The server won’t risk processing a request that might be replayed.'],
  426: ['Upgrade Required', 'The client must switch to another protocol, named in the Upgrade header.'],
  428: ['Precondition Required', 'The server requires the request to be conditional.'],
  429: ['Too Many Requests', 'Rate limited: too many requests in too short a time. Retry-After may say when to try again.'],
  431: ['Request Header Fields Too Large', 'The request headers are too large.'],
  451: ['Unavailable For Legal Reasons', 'The resource is blocked for legal reasons.'],
  500: ['Internal Server Error', 'Something went wrong on the server.'],
  501: ['Not Implemented', 'The server does not support what the request needs.'],
  502: ['Bad Gateway', 'A proxy or gateway got an invalid response from the server behind it.'],
  503: ['Service Unavailable', 'The server is overloaded or down for maintenance; try again later.'],
  504: ['Gateway Timeout', 'A proxy or gateway timed out waiting for the server behind it.'],
  505: ['HTTP Version Not Supported', 'The server does not support the HTTP version used.'],
  507: ['Insufficient Storage', 'The server has no room to store what the request needs (WebDAV).'],
  508: ['Loop Detected', 'The server found an infinite loop while processing the request (WebDAV).'],
  511: ['Network Authentication Required', 'You need to sign in to the network first, e.g. a hotel Wi-Fi portal.'],
};

const CLASS: Record<number, string> = { 1: 'Informational', 2: 'Success', 3: 'Redirection', 4: 'Client error', 5: 'Server error' };

// ---- Answers ----

export function answerReference(intent: ReferenceIntent): ToolAnswer {
  switch (intent.kind) {
    case 'nato': {
      const words = toNato(intent.text);
      return {
        tool: 'reference',
        markdown: `“${intent.text}” in the NATO phonetic alphabet:\n\n${codeBlock(words.join(' '))}`,
      };
    }
    case 'morse': {
      if (intent.direction === 'encode') {
        const { morse, skipped } = toMorse(intent.text);
        const note = skipped.length ? `\n\nLeft out (no Morse code): ${skipped.map((c) => `“${c}”`).join(', ')}` : '';
        return { tool: 'reference', markdown: `“${intent.text}” in Morse code:\n\n${codeBlock(morse)}${note}` };
      }
      const { text, unknown } = fromMorse(intent.text);
      const note = unknown ? `\n\n${unknown} code${unknown === 1 ? '' : 's'} didn’t match a letter and show as “?”.` : '';
      return { tool: 'reference', markdown: `From Morse code:\n\n${codeBlock(text)}${note}` };
    }
    case 'http': {
      const [name, meaning] = HTTP[intent.code] ?? ['', ''];
      const kind = CLASS[Math.floor(intent.code / 100)] ?? '';
      return {
        tool: 'reference',
        markdown: `HTTP **${intent.code} ${name}** (${kind.toLowerCase()}): ${meaning}`,
        card: { label: `HTTP status · ${kind}`, headline: `${intent.code} ${name}`, sub: meaning },
      };
    }
  }
}
