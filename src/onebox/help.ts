/**
 * What the one box can answer, for the help screen and the "/" shortcuts in the message box.
 * Plain data and string matching, no model. Every example is checked against the router in the
 * tests, so the help can't promise something that isn't answered.
 */
import type { ToolSettings } from './router';
import type { ToolId } from './types';

export interface HelpCommand {
  /** Typed after "/", e.g. "weather". */
  command: string;
  title: string;
  /**
   * What "/weather" becomes in the box: the start of a question, to finish typing. "{}" marks
   * where the typed text goes when it isn't at the end ("{} in morse code").
   */
  insert: string;
  /** What to type after the shortcut, as shown in help: "/weather Lisbon". Empty if nothing. */
  arg: string;
  /** Questions that work, as typed. The first is shown under the shortcut. */
  examples: string[];
  /** The tool that answers the examples. */
  tool: ToolId;
  /** The Settings → Smart answers switches it needs, all of them on. */
  needs: (keyof ToolSettings)[];
}

export interface HelpSection {
  title: string;
  note: string;
  commands: HelpCommand[];
}

const ARGS: Record<string, string> = {
  calc: "15% of 240",
  convert: "5 miles in km",
  timer: "5 minutes",
  stopwatch: "",
  date: "christmas",
  time: "Tokyo",
  meet: "London and New York",
  sun: "Paris",
  holidays: "Japan",
  sea: "Biarritz",
  books: "Ursula K. Le Guin",
  doi: "10.1038/nature14539",
  crypto: "bitcoin",
  fact: "France",
  roll: "2d6",
  number: "255 in hex",
  solve: "2x + 3 = 11",
  loan: "compound interest on $1000 at 5% for 10 years",
  split: "120 between 4 with 15% tip",
  stats: "3, 7, 8, 12",
  count: "the quick brown fox",
  case: "hello world",
  base64: "hello",
  hash: "hello",
  json: "{\"a\":1}",
  password: "",
  subnet: "10.0.0.0/8",
  cron: "0 9 * * 1-5",
  color: "#ff8800",
  element: "gold",
  nato: "EdgeChat",
  morse: "SOS",
  http: "404",
  iso: "Germany",
  weather: "Lisbon",
  air: "Delhi",
  rate: "100 USD to EUR",
  define: "serendipity",
  wiki: "Ada Lovelace",
};

type Needs = keyof ToolSettings | (keyof ToolSettings)[];
const c = (command: string, title: string, insert: string, tool: ToolId, needs: Needs, ...examples: string[]): HelpCommand => ({
  command,
  title,
  insert,
  arg: ARGS[command] ?? '',
  examples,
  tool,
  needs: Array.isArray(needs) ? needs : [needs],
});

/** Whether a switch it needs is off in Settings, so its examples won't be answered by EdgeChat. */
export const isOff = (cmd: HelpCommand, tools: ToolSettings) => cmd.needs.some((k) => !tools[k]);

export const HELP: HelpSection[] = [
  {
    title: 'Everyday',
    note: 'Answered on this device, instantly, without the model.',
    commands: [
      c('calc', 'Calculator', '', 'calculator', 'offline', '15% of 240', 'sqrt(2) * 10', '(3 + 4) ^ 2'),
      c('convert', 'Units', 'convert ', 'units', 'offline', '5 miles in km', '350 F to C', '2 cups in ml'),
      c('timer', 'Timer', 'set a timer for ', 'timer', 'offline', 'set a timer for 5 minutes', 'a 3 minute timer for the eggs'),
      c('stopwatch', 'Stopwatch', 'stopwatch', 'timer', 'offline', 'stopwatch'),
      c('date', 'Dates', 'days until ', 'datetime', 'offline', 'days until christmas', 'what day is 4 july 2027'),
      c('time', 'Time zones', 'time in ', 'datetime', 'offline', 'time in Tokyo', '3pm London in New York'),
      c('meet', 'Meeting times', 'meeting time for ', 'datetime', 'offline', 'meeting time for London and New York'),
      c('moon', 'Moon phase', 'moon phase', 'sky', 'offline', 'moon phase', 'when is the next full moon'),
      c('roll', 'Dice and random', 'roll ', 'random', 'offline', 'roll 2d6', 'flip a coin', 'random number between 1 and 100'),
    ],
  },
  {
    title: 'Numbers, money and lists',
    note: 'Also on this device.',
    commands: [
      c('number', 'Numbers', '', 'numbers', 'offline', '255 in hex', '1994 in roman numerals', 'prime factors of 360', 'gcd of 48 and 180'),
      c('solve', 'Equations', 'solve ', 'equations', 'offline', 'solve 2x + 3 = 11', 'solve x^2 - 5x + 6 = 0'),
      c('loan', 'Loans and interest', '', 'money', 'offline', 'monthly payment on a $250k mortgage at 6% for 30 years', 'compound interest on $1000 at 5% for 10 years'),
      c('split', 'Splitting a bill', 'split ', 'money', 'offline', 'split 120 between 4 with 15% tip'),
      c('stats', 'Lists and statistics', 'average of ', 'stats', 'offline', 'average of 3, 7, 8, 12', 'sort: 9, 2, 7, 4'),
    ],
  },
  {
    title: 'Text and code',
    note: 'On this device. Put the text after a colon or in quotes.',
    commands: [
      c('count', 'Count words', 'word count: ', 'text', 'offline', 'word count: the quick brown fox'),
      c('case', 'Change case', 'uppercase: ', 'text', 'offline', 'uppercase: hello world', 'title case: a tale of two cities'),
      c('base64', 'Base64', 'base64 encode: ', 'text', 'offline', 'base64 encode: hello'),
      c('hash', 'Hashes', 'sha256: ', 'text', 'offline', 'sha256: hello'),
      c('json', 'Check JSON', 'format json: ', 'text', 'offline', 'format json: {"a":1,"b":[2,3]}'),
      c('password', 'Passwords and UUIDs', 'generate a password', 'random', 'offline', 'generate a password', 'password with 20 characters', 'uuid'),
      c('subnet', 'IP subnets', 'subnet ', 'dev', 'offline', '192.168.1.0/24'),
      c('cron', 'Cron in words', 'cron ', 'dev', 'offline', 'cron 0 9 * * 1-5'),
    ],
  },
  {
    title: 'Reference',
    note: 'On this device.',
    commands: [
      c('color', 'Colors', '{} to rgb', 'colors', 'offline', '#ff8800 to rgb', 'contrast #ffffff on #0066cc'),
      c('element', 'Elements', 'atomic number of ', 'elements', 'offline', 'atomic number of gold', 'molar mass of H2SO4'),
      c('nato', 'NATO spelling', 'nato spelling of ', 'reference', 'offline', 'nato spelling of EdgeChat'),
      c('morse', 'Morse code', '{} in morse code', 'reference', 'offline', 'SOS in morse code'),
      c('http', 'HTTP status codes', 'http ', 'reference', 'offline', 'http 418'),
      c('iso', 'Country and currency codes', 'ISO code for ', 'codes', 'offline', 'ISO code for Germany', 'what currency is JPY'),
    ],
  },
  {
    title: 'Online lookups',
    note: 'Only what the question is about (a place, country, word, title or search phrase) is sent, never your chat. Each can be turned off in Settings → Smart answers.',
    commands: [
      c('weather', 'Weather', 'weather in ', 'weather', 'weather', 'weather in Lisbon', 'will it rain tomorrow'),
      c('air', 'Air quality', 'air quality in ', 'weather', 'weather', 'air quality in Delhi'),
      c('sea', 'Waves and sea temperature', 'wave height in ', 'weather', 'weather', 'waves in Biarritz', 'sea temperature in Nice'),
      c('sun', 'Sunrise and sunset', 'sunrise in ', 'sky', ['offline', 'weather'], 'sunrise in Paris', 'sunset in Tokyo'),
      c('rate', 'Exchange rates', 'convert ', 'currency', 'currency', '100 USD to EUR'),
      c('holidays', 'Public holidays', 'public holidays in ', 'holidays', 'holidays', 'public holidays in Japan', 'next bank holiday in the UK'),
      c('books', 'Books', 'books by ', 'books', 'books', 'books by Ursula K. Le Guin', 'book The Left Hand of Darkness'),
      c('doi', 'Papers by DOI', 'doi ', 'books', 'papers', 'doi 10.1038/nature14539'),
      c('crypto', 'Crypto prices', '{} price', 'crypto', 'crypto', 'bitcoin price', '0.5 eth in eur'),
      c('define', 'Definitions', 'define ', 'dictionary', 'dictionary', 'define serendipity'),
      c('quakes', 'Recent earthquakes', 'recent earthquakes', 'quakes', 'earthquakes', 'recent earthquakes', 'any earthquakes today'),
      c('fact', 'Facts from Wikidata', 'population of ', 'facts', 'wikidata', 'population of France', 'how tall is Mount Everest', 'when was Ada Lovelace born'),
      c('wiki', 'Facts from Wikipedia', 'who was ', 'wikipedia', 'wikipedia', 'who was Ada Lovelace', 'what is photosynthesis'),
    ],
  },
];

export const COMMANDS: HelpCommand[] = HELP.flatMap((s) => s.commands);

const SLASH = /^\/([a-z0-9]*)$/i;

/** Shortcuts matching what's typed so far, while the message is just "/" and letters. */
export function slashMatches(text: string, limit = 8): HelpCommand[] {
  const m = SLASH.exec(text.trimStart());
  if (!m) return [];
  const typed = (m[1] ?? '').toLowerCase();
  const starts = COMMANDS.filter((x) => x.command.startsWith(typed));
  // From three letters, also any shortcut with a word in its title that starts with them ("/moon").
  const word = (x: HelpCommand) => x.title.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.startsWith(typed));
  const inside = typed.length >= 3 ? COMMANDS.filter((x) => !x.command.startsWith(typed) && word(x)) : [];
  return [...starts, ...inside].slice(0, limit);
}

/** Whether a message asks for the help screen. */
export function isHelpCommand(text: string): boolean {
  return /^\/(?:help|\?)\s*$/i.test(text.trim());
}

/**
 * A message written with a shortcut, as the question it stands for: "/weather Lisbon" →
 * "weather in Lisbon", "/calc 2+2" → "2+2". Anything else is returned unchanged.
 */
/** A lead-in sent with nothing after it, without its dangling "in"/"for": "weather in" → "weather". */
const bare = (cmd: HelpCommand) => cmd.insert.trim().replace(/\s+(?:in|for|of|at|near|to)$/i, '');

export function expandSlash(text: string): string {
  const m = /^\s*\/([a-z0-9]+)(?:\s+([\s\S]*))?$/i.exec(text);
  if (!m) return text;
  const cmd = COMMANDS.find((x) => x.command === (m[1] ?? '').toLowerCase());
  if (!cmd) return text;
  const rest = (m[2] ?? '').trim();
  // Nothing typed after it: the lead-in without a dangling "in"/"for" ("/weather" → "weather", here).
  if (!rest) return cmd.insert.includes('{}') ? text : bare(cmd) || text;
  // A function, so "$" in what was typed stays as typed.
  if (cmd.insert.includes('{}')) return cmd.insert.replace('{}', () => rest);
  return cmd.insert.endsWith(' ') || !cmd.insert ? `${cmd.insert}${rest}` : `${cmd.insert} ${rest}`;
}

/**
 * What to send for a shortcut's lead-in, picked and then sent with nothing typed after it:
 * "weather in " → "weather", so it asks about here, not a place called "in". Only for the text
 * exactly as picked; the composer calls it only while that text is unedited.
 */
export function pickedAlone(text: string): string {
  const cmd = COMMANDS.find((x) => x.insert && !x.insert.includes('{}') && x.insert === text);
  return (cmd && bare(cmd)) || text;
}

/**
 * Whether the text is a shortcut's template with nothing but spaces where its subject goes:
 * " in morse code", "  in morse code", " to rgb".
 */
export function isUnfilled(text: string): boolean {
  return COMMANDS.some((x) => {
    const at = x.insert.indexOf('{}');
    if (at === -1) return false;
    const before = x.insert.slice(0, at);
    const after = x.insert.slice(at + 2);
    return (
      text.length >= before.length + after.length &&
      text.startsWith(before) &&
      text.endsWith(after) &&
      !text.slice(before.length, text.length - after.length).trim()
    );
  });
}

/**
 * The box after picking a shortcut: its text, and what to select (start = end puts the cursor
 * there). A shortcut with nothing to lead in with ("/calc") fills in its first example, selected,
 * so typing replaces it.
 */
export function pickedText(cmd: HelpCommand): { text: string; start: number; end: number } {
  if (!cmd.insert) {
    const text = cmd.examples[0] ?? '';
    return { text, start: 0, end: text.length };
  }
  const at = cmd.insert.indexOf('{}');
  const text = cmd.insert.replace('{}', '');
  const cursor = at === -1 ? text.length : at;
  return { text, start: cursor, end: cursor };
}
