/**
 * The "one box": before a message reaches the language model, check whether plain code can
 * answer it exactly (arithmetic, unit conversions, dates, dice) or a free public service can
 * (weather, exchange rates, definitions). Factual questions get Wikipedia passages to answer
 * from. Each detector is a strict pattern with its own argument extraction, so ordinary chat
 * passes straight through to the model.
 *
 * Detection is pure and synchronous (`route`); running a tool is async (`runTool`).
 */
import { detectCalc, formatNumber } from './calc';
import { detectCurrency, getExchange, type CurrencyIntent } from './currency';
import { daysBetween, detectDate, formatTimeIn, instantAt, zoneFor, zoneForCity, type DateIntent } from './datetime';
import { answerCode, detectCode, type CodeIntent } from './codes';
import { answerColor, detectColor, type ColorIntent } from './colors';
import { answerDev, detectDev, type DevIntent } from './devtools';
import { detectDefine, getDefinition } from './dictionary';
import { findOverlap, meetingRange, type MeetingIntent } from './meetings';
import { answerElement, detectElement, type ElementIntent } from './elements';
import { answerEquation, detectEquation, type EquationIntent } from './equations';
import { answerMoney, detectMoney, type MoneyIntent } from './money';
import { answerNumbers, detectNumbers, type NumberIntent } from './numbers';
import { detectRandom, makePassword, randomInt, type RandomIntent } from './random';
import { answerReference, detectReference, type ReferenceIntent } from './reference';
import { answerSky, detectSky, type SkyIntent } from './sky';
import { answerList, detectList, type ListIntent } from './stats';
import { answerTimer, detectTimer, type TimerIntent } from './timers';
import { answerText, codeBlock, detectText, type TextIntent } from './texttools';
import type { ToolAnswer, ToolId } from './types';
import { detectConversion, type Conversion } from './units';
import { detectAir, getAir, type AirIntent } from './air';
import { detectMarine, getMarine, type MarineIntent } from './marine';
import { detectQuakes, getQuakes, type QuakeIntent } from './quakes';
import { detectBook, getBook, type BookIntent } from './books';
import { detectCrypto, getCrypto, type CryptoIntent } from './crypto';
import { detectFact, getFact, type FactIntent } from './facts';
import { detectHolidays, getHolidays, type HolidayIntent } from './holidays';
import { detectWeather, geocode, getWeather, type WeatherIntent } from './weather';
import { detectLookup } from './wikipedia';
import { detectNotesQuery } from '../notes/intent';

export interface ToolSettings {
  /** Calculator, conversions, dates, number and text tools, and random: all on-device. */
  offline: boolean;
  weather: boolean;
  currency: boolean;
  dictionary: boolean;
  /** Public holidays by country and year, from Nager.Date. */
  holidays: boolean;
  /** Recent earthquakes, from the USGS. */
  earthquakes: boolean;
  /** Books from Open Library. */
  books: boolean;
  /** Papers by DOI, from Crossref. */
  papers: boolean;
  /** Cryptocurrency prices, from CoinGecko. */
  crypto: boolean;
  /** Facts such as populations, capitals and heights, from Wikidata. */
  wikidata: boolean;
  wikipedia: boolean;
  /** Answer from the notes you've added, when a question matches them. On-device. */
  notes: boolean;
}

export const DEFAULT_TOOLS: ToolSettings = {
  offline: true,
  weather: true,
  currency: true,
  dictionary: true,
  holidays: true,
  earthquakes: true,
  books: true,
  papers: true,
  crypto: true,
  wikidata: true,
  wikipedia: true,
  notes: true,
};

export type Route =
  | { tool: 'calculator'; expression: string; value: number }
  | { tool: 'units'; conversion: Conversion }
  | { tool: 'datetime'; intent: DateIntent; lookup: boolean }
  | { tool: 'random'; intent: RandomIntent }
  | { tool: 'numbers'; intent: NumberIntent }
  | { tool: 'text'; intent: TextIntent }
  | { tool: 'stats'; intent: ListIntent }
  | { tool: 'money'; intent: MoneyIntent }
  | { tool: 'colors'; intent: ColorIntent }
  | { tool: 'reference'; intent: ReferenceIntent }
  | { tool: 'elements'; intent: ElementIntent }
  | { tool: 'dev'; intent: DevIntent }
  | { tool: 'equations'; intent: EquationIntent }
  | { tool: 'sky'; intent: SkyIntent; lookup: boolean }
  | { tool: 'codes'; intent: CodeIntent }
  | { tool: 'timer'; intent: TimerIntent }
  | { tool: 'weather'; intent: WeatherIntent | AirIntent | MarineIntent }
  | { tool: 'currency'; intent: CurrencyIntent }
  | { tool: 'dictionary'; word: string }
  | { tool: 'holidays'; intent: HolidayIntent }
  | { tool: 'books'; intent: BookIntent }
  | { tool: 'crypto'; intent: CryptoIntent }
  /** Places are found on Open-Meteo, so only with Weather on. */
  | { tool: 'quakes'; intent: QuakeIntent; lookup: boolean }
  /** With the lookup to make instead when Wikidata has no value. */
  | { tool: 'facts'; intent: FactIntent; fallback: string | null }
  | { tool: 'wikipedia'; query: string };

/** Which tool, if any, should handle this message. */
export function route(message: string, tools: ToolSettings = DEFAULT_TOOLS, now = new Date()): Route | null {
  const text = message.trim();
  if (!text) return null;
  // Text and list tools take a long paste after their command; the rest want a short question.
  if (tools.offline) {
    const textTool = detectText(text);
    if (textTool) return { tool: 'text', intent: textTool };
    const list = detectList(text);
    if (list) return { tool: 'stats', intent: list };
  }
  if (text.length > 300) return null;
  if (tools.offline) {
    const color = detectColor(text);
    if (color) return { tool: 'colors', intent: color };
    const reference = detectReference(text);
    if (reference) return { tool: 'reference', intent: reference };
    const dev = detectDev(text);
    if (dev) return { tool: 'dev', intent: dev };
    // Places are found on Open-Meteo, so only with Weather on, as for "time in …".
    const sky = detectSky(text, now);
    if (sky) return { tool: 'sky', intent: sky, lookup: tools.weather };
    const timer = detectTimer(text);
    if (timer) return { tool: 'timer', intent: timer };
    const code = detectCode(text);
    if (code) return { tool: 'codes', intent: code };
    const equation = detectEquation(text);
    if (equation) return { tool: 'equations', intent: equation };
    const element = detectElement(text);
    if (element) return { tool: 'elements', intent: element };
    const money = detectMoney(text);
    if (money) return { tool: 'money', intent: money };
    const numbers = detectNumbers(text);
    if (numbers) return { tool: 'numbers', intent: numbers };
    const random = detectRandom(text);
    if (random) return { tool: 'random', intent: random };
    const date = detectDate(text, now);
    // Towns the browser doesn't know by name are looked up on Open-Meteo, so only with Weather on.
    if (date) return { tool: 'datetime', intent: date, lookup: tools.weather };
    const conversion = detectConversion(text);
    if (conversion) return { tool: 'units', conversion };
  }
  if (tools.crypto) {
    const crypto = detectCrypto(text);
    if (crypto) return { tool: 'crypto', intent: crypto };
  }
  if (tools.currency) {
    const currency = detectCurrency(text);
    if (currency) return { tool: 'currency', intent: currency };
  }
  if (tools.offline) {
    const calc = detectCalc(text);
    if (calc) return { tool: 'calculator', ...calc };
  }
  // Before Weather: "book The Weather Machine" names a book.
  if (tools.books || tools.papers) {
    const book = detectBook(text);
    if (book && (book.kind === 'doi' ? tools.papers : tools.books)) return { tool: 'books', intent: book };
  }
  if (tools.weather) {
    const air = detectAir(text);
    if (air) return { tool: 'weather', intent: air };
    const marine = detectMarine(text);
    if (marine) return { tool: 'weather', intent: marine };
    const weather = detectWeather(text);
    if (weather) return { tool: 'weather', intent: weather };
  }
  if (tools.earthquakes) {
    const quakes = detectQuakes(text);
    if (quakes) return { tool: 'quakes', intent: quakes, lookup: tools.weather };
  }
  if (tools.holidays) {
    const holidays = detectHolidays(text, now);
    if (holidays) return { tool: 'holidays', intent: holidays };
  }
  // A question asked of the user's own notes ("… according to my notes") isn't sent to Wikidata.
  if (tools.wikidata && detectNotesQuery(text) === null) {
    const fact = detectFact(text);
    // "population of France" isn't phrased as a question, but is still worth looking up.
    if (fact) return { tool: 'facts', intent: fact, fallback: tools.wikipedia ? (detectLookup(text) ?? text.toLowerCase().replace(/[?!.]+$/, '')) : null };
  }
  if (tools.dictionary) {
    const word = detectDefine(text);
    if (word) return { tool: 'dictionary', word };
  }
  // A request for a tool that is switched off goes to the model, not to a Wikipedia search.
  if (!tools.weather && (detectWeather(text) || detectAir(text) || detectMarine(text))) return null;
  if (!tools.earthquakes && detectQuakes(text)) return null;
  if (!tools.crypto && detectCrypto(text)) return null;
  const book = detectBook(text);
  if (book && !(book.kind === 'doi' ? tools.papers : tools.books)) return null;
  if (!tools.currency && detectCurrency(text)) return null;
  if (!tools.dictionary && detectDefine(text)) return null;
  if (!tools.holidays && detectHolidays(text, now)) return null;
  if (tools.wikipedia) {
    const query = detectLookup(text);
    if (query) return { tool: 'wikipedia', query };
  }
  return null;
}

export const TOOL_LABELS: Record<ToolId, string> = {
  calculator: 'Calculator',
  units: 'Unit converter',
  datetime: 'Date & time',
  random: 'Random',
  numbers: 'Number tools',
  text: 'Text tools',
  stats: 'Lists & statistics',
  money: 'Money',
  colors: 'Colors',
  reference: 'Reference',
  elements: 'Periodic table',
  dev: 'Developer tools',
  equations: 'Equation solver',
  sky: 'Sun & moon',
  codes: 'ISO codes',
  timer: 'Timer',
  weather: 'Weather',
  currency: 'Currency',
  dictionary: 'Dictionary',
  holidays: 'Public holidays',
  quakes: 'Earthquakes',
  books: 'Books & papers',
  crypto: 'Crypto prices',
  facts: 'Wikidata',
  wikipedia: 'Wikipedia',
  knowledge: 'Offline knowledge',
  notes: 'Your notes',
};

/** Answer a routed message with a tool. (Wikipedia is retrieval for the model; see session.) */
export async function runTool(r: Exclude<Route, { tool: 'wikipedia' }>, now = new Date()): Promise<ToolAnswer> {
  switch (r.tool) {
    case 'calculator':
      return calculator(r.expression, r.value);
    case 'units':
      return units(r.conversion);
    case 'datetime':
      return datetime(r.intent, now, r.lookup);
    case 'random':
      return random(r.intent);
    case 'numbers':
      return answerNumbers(r.intent);
    case 'text':
      return answerText(r.intent);
    case 'stats':
      return answerList(r.intent);
    case 'money':
      return answerMoney(r.intent);
    case 'colors':
      return answerColor(r.intent);
    case 'reference':
      return answerReference(r.intent);
    case 'elements':
      return answerElement(r.intent);
    case 'dev':
      return answerDev(r.intent);
    case 'equations':
      return answerEquation(r.intent);
    case 'sky':
      return answerSky(r.intent, now, r.lookup);
    case 'codes':
      return answerCode(r.intent);
    case 'timer':
      return answerTimer(r.intent, now);
    case 'weather':
      if (!('kind' in r.intent)) return getWeather(r.intent);
      return r.intent.kind === 'air' ? getAir(r.intent) : getMarine(r.intent);
    case 'currency':
      return getExchange(r.intent);
    case 'dictionary':
      return getDefinition(r.word);
    case 'holidays':
      return getHolidays(r.intent, now);
    case 'facts':
      return getFact(r.intent, now);
    case 'quakes':
      return getQuakes(r.intent, r.lookup, now);
    case 'books':
      return getBook(r.intent);
    case 'crypto':
      return getCrypto(r.intent);
  }
}

function calculator(expression: string, value: number): ToolAnswer {
  const result = formatNumber(value);
  return {
    tool: 'calculator',
    markdown: `${expression} = **${result}**`,
    card: { label: 'Calculator', lead: `${expression} =`, headline: result },
  };
}

function units(c: Conversion): ToolAnswer {
  const v = formatNumber(c.value);
  const r = formatNumber(c.result, 6);
  return {
    tool: 'units',
    markdown: `${v} ${c.fromName} = **${r} ${c.toName}**`,
    card: { label: 'Unit converter', lead: `${v} ${c.fromName} =`, headline: `${r} ${c.toName}` },
  };
}

async function datetime(intent: DateIntent, now: Date, lookup: boolean): Promise<ToolAnswer> {
  const long: Intl.DateTimeFormatOptions = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
  switch (intent.kind) {
    case 'now': {
      const time = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      const date = now.toLocaleDateString(undefined, long);
      const headline = intent.what === 'time' ? time : intent.what === 'day' ? now.toLocaleDateString(undefined, { weekday: 'long' }) : date;
      return {
        tool: 'datetime',
        markdown: `It's **${headline}** (${intent.what === 'time' ? date : time}, on this device's clock).`,
        card: { label: 'Date & time', headline, sub: intent.what === 'time' ? date : time },
      };
    }
    case 'time-in': {
      let zone = zoneForCity(intent.place);
      let name = titleCase(intent.place);
      if (!zone && lookup) {
        // Not a city the browser knows by name: look it up (works for most towns worldwide).
        const place = await geocode(intent.place);
        zone = place?.timezone ?? null;
        if (place) name = place.name;
      }
      if (!zone) {
        return {
          tool: 'datetime',
          markdown: lookup
            ? `I couldn't find a time zone for "${intent.place}".`
            : `I don't know the time zone for "${intent.place}" on this device. Turn on Weather in Settings to look places up online.`,
        };
      }
      const t = formatTimeIn(zone, now);
      return {
        tool: 'datetime',
        markdown: `It's **${t.time}** in ${name} (${t.date}, ${t.offset}).`,
        card: { label: `Time · ${name}`, headline: t.time, sub: `${t.date} · ${t.offset} · ${zone.replace(/_/g, ' ')}` },
      };
    }
    case 'until': {
      const days = daysBetween(now, intent.date);
      const when = intent.date.toLocaleDateString(undefined, long);
      const headline = days === 0 ? 'Today!' : days === 1 ? '1 day' : `${formatNumber(Math.abs(days))} days${days < 0 ? ' ago' : ''}`;
      return {
        tool: 'datetime',
        markdown: days === 0 ? `${titleCase(intent.label)} is today (${when}).` : `**${headline}** until ${titleCase(intent.label)} (${when}).`,
        card: { label: 'Date & time', headline, sub: `until ${titleCase(intent.label)} · ${when}` },
      };
    }
    case 'convert':
      return convertTime(intent, now, lookup);
    case 'meeting':
      return meetingTimes(intent, now, lookup);
    case 'weekday': {
      const day = intent.date.toLocaleDateString(undefined, { weekday: 'long' });
      const when = intent.date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
      const past = daysBetween(now, intent.date) < 0;
      return {
        tool: 'datetime',
        markdown: `${when} ${past ? 'was' : 'is'} a **${day}**.`,
        card: { label: 'Date & time', headline: day, sub: when },
      };
    }
  }
}

/** A place's zone and how to name it, looking it up online only when allowed. Null is this device. */
async function resolveZone(place: string | null, lookup: boolean): Promise<{ zone: string; name: string } | string> {
  if (place === null) return { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, name: 'your time' };
  const zone = zoneFor(place);
  if (zone) return { zone, name: /^[a-z]{1,4}$/.test(place) && !zoneForCity(place) ? place.toUpperCase() : titleCase(place) };
  if (lookup) {
    const found = await geocode(place);
    if (found?.timezone) return { zone: found.timezone, name: found.name };
  }
  return place;
}

async function convertTime(intent: Extract<DateIntent, { kind: 'convert' }>, now: Date, lookup: boolean): Promise<ToolAnswer> {
  const [from, to] = await Promise.all([resolveZone(intent.from, lookup), resolveZone(intent.to, lookup)]);
  const unknown = [from, to].filter((z): z is string => typeof z === 'string');
  if (typeof from === 'string' || typeof to === 'string') {
    return {
      tool: 'datetime',
      markdown: lookup
        ? `I couldn't find a time zone for "${unknown.join('" or "')}".`
        : `I don't know the time zone for "${unknown.join('" or "')}" on this device. Turn on Weather in Settings to look places up online.`,
    };
  }
  const at = instantAt(from.zone, intent.hour, intent.minute, now);
  const a = formatTimeIn(from.zone, at);
  const b = formatTimeIn(to.zone, at);
  const dayNote = a.date === b.date ? '' : ` (${b.date})`;
  return {
    tool: 'datetime',
    markdown: `${a.time} in ${from.name} (${a.offset}) is **${b.time}${dayNote}** in ${to.name} (${b.offset}).`,
    card: {
      label: `Time zones · ${from.name} → ${to.name}`,
      lead: `${a.time} ${from.name} · ${a.date} · ${a.offset}`,
      headline: b.time,
      sub: `${to.name} · ${b.date} · ${b.offset}`,
    },
  };
}

async function meetingTimes(intent: MeetingIntent, now: Date, lookup: boolean): Promise<ToolAnswer> {
  const found = await Promise.all(intent.places.map((p) => resolveZone(p, lookup)));
  const unknown = found.filter((z): z is string => typeof z === 'string');
  if (unknown.length) {
    return {
      tool: 'datetime',
      markdown: lookup
        ? `I couldn't find a time zone for "${unknown.join('" or "')}".`
        : `I don't know the time zone for "${unknown.join('" or "')}" on this device. Turn on Weather in Settings to look places up online.`,
    };
  }
  const places = found as { zone: string; name: string }[];
  const { slots, nearest } = findOverlap(
    places.map((p) => p.zone),
    intent.start,
    intent.end,
    now,
  );
  const range = (zone: string, slot: { from: Date; to: Date }) => meetingRange(zone, slot.from, slot.to);
  const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const hours = `${clockText(intent.start)}–${clockText(intent.end)}`;
  const names = places.map((p) => p.name).join(', ');
  const rowsFor = (slot: { from: Date; to: Date }) => [
    ...places.map((p) => ({ label: p.name, value: range(p.zone, slot) })),
    { label: 'Your time', value: range(mine, slot) },
  ];
  const longest = slots.reduce<{ from: Date; to: Date } | null>((a, b) => (!a || b.to.getTime() - b.from.getTime() > a.to.getTime() - a.from.getTime() ? b : a), null);
  if (!longest) {
    const near = nearest ?? { from: now, to: now };
    return {
      tool: 'datetime',
      markdown: `There's no time when it's ${hours} in all of ${names}. The least awkward hour is ${rowsFor(near).map((r) => `${r.label} ${r.value}`).join('; ')}.`,
      card: { label: 'Meeting times', lead: `${hours} in ${names}`, headline: 'No overlap', sub: 'least awkward hour:', rows: rowsFor(near) },
    };
  }
  const minutes = (longest.to.getTime() - longest.from.getTime()) / 60_000;
  const length = minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`;
  return {
    tool: 'datetime',
    markdown: `${length} when it's ${hours} in all of ${names}: ${rowsFor(longest).map((r) => `${r.label} ${r.value}`).join('; ')}.`,
    card: { label: 'Meeting times', lead: `${hours} in ${names}`, headline: `${length} overlap`, rows: rowsFor(longest) },
  };
}

function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const label = `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
  return `${label}${h < 12 ? 'am' : 'pm'}`;
}

function random(intent: RandomIntent): ToolAnswer {
  switch (intent.kind) {
    case 'coin': {
      const flips = Array.from({ length: intent.count }, () => (randomInt(0, 1) ? 'Heads' : 'Tails'));
      return { tool: 'random', markdown: `🪙 **${flips.join(', ')}**`, card: { label: 'Coin flip', headline: flips.join(' · ') } };
    }
    case 'dice': {
      const rolls = Array.from({ length: intent.count }, () => randomInt(1, intent.sides));
      const total = rolls.reduce((a, b) => a + b, 0);
      const label = `${intent.count > 1 ? intent.count : ''}d${intent.sides}`;
      const sub = rolls.length > 1 ? `${rolls.join(' + ')} = ${total}` : undefined;
      return {
        tool: 'random',
        markdown: `🎲 ${label}: **${rolls.length > 1 ? `${rolls.join(', ')} (total ${total})` : total}**`,
        card: { label: `Dice · ${label}`, headline: String(total), sub },
      };
    }
    case 'number': {
      const n = randomInt(intent.min, intent.max);
      return {
        tool: 'random',
        markdown: `Random number between ${intent.min} and ${intent.max}: **${n}**`,
        card: { label: 'Random number', headline: String(n), sub: `between ${intent.min} and ${intent.max}` },
      };
    }
    case 'password': {
      const pw = makePassword(intent.length, intent.symbols);
      return {
        tool: 'random',
        markdown: `A ${intent.length}-character password, made on this device:\n\n${codeBlock(pw)}`,
      };
    }
    case 'uuid': {
      const ids = Array.from({ length: intent.count }, () => crypto.randomUUID());
      return { tool: 'random', markdown: `${intent.count === 1 ? 'A random UUID (v4)' : `${intent.count} random UUIDs (v4)`}:\n\n${codeBlock(ids.join('\n'))}` };
    }
    case 'pick': {
      const choice = intent.options[randomInt(0, intent.options.length - 1)] ?? '';
      return {
        tool: 'random',
        markdown: `I pick: **${choice}**`,
        card: { label: 'Random pick', headline: choice, sub: `from ${intent.options.join(', ')}` },
      };
    }
  }
}

function titleCase(s: string): string {
  return s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}
