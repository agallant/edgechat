/**
 * Public holidays from Nager.Date (free, no key): "public holidays in Japan 2027", "UK bank
 * holidays", "next holiday in Canada", "when is the next bank holiday". Only the country code
 * and the year are sent.
 */
import { countryByName, flag } from './codes';
import { getJSON, NotFoundError } from './net';
import type { ToolAnswer } from './types';

export interface HolidayIntent {
  /** A year's list, the next one, or whether a day is one ("is tomorrow a bank holiday"). */
  kind: 'list' | 'next' | 'today' | 'tomorrow';
  /** ISO 3166-1 alpha-2. */
  country: string;
  year: number;
}

interface Holiday {
  date: string;
  localName: string;
  name: string;
  global: boolean;
  counties: string[] | null;
  types: string[];
}

const KIND = String.raw`(?:public|bank|national|federal|official|statutory|legal)`;
const LEAD = String.raw`^(?:(?:what|which|list|show me|show|tell me|give me|get me)\s+)?(?:are\s+|is\s+)?(?:all\s+)?(?:the\s+)?`;
const COUNTRY = String.raw`([\p{L}][\p{L}\p{M} .'&-]{1,50}?)`;

/** The country this browser is set to (its language tag's region), for "next bank holiday". */
export function homeCountry(): string | null {
  const lang = typeof navigator !== 'undefined' ? navigator.language : '';
  try {
    const region = new Intl.Locale(lang).maximize().region;
    return region && /^[A-Z]{2}$/.test(region) ? region : null;
  } catch {
    return null;
  }
}

export function detectHolidays(message: string, now = new Date(), home: string | null = homeCountry()): HolidayIntent | null {
  let s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/’/g, "'")
    .replace(/\s+/g, ' ');
  if (s.length > 100 || !/\bholidays?\b/.test(s)) return null;
  // A year, written or relative, anywhere in the message.
  let year = now.getFullYear();
  let hasYear = false;
  const y = /\b(?:in |for )?((?:19|20)\d\d)\b/.exec(s);
  if (y) {
    year = Number(y[1]);
    hasYear = true;
    s = s.replace(y[0], ' ');
  }
  const rel = /\b(?:in |for )?(this|next|last) year\b/.exec(s);
  if (rel) {
    year += rel[1] === 'next' ? 1 : rel[1] === 'last' ? -1 : 0;
    hasYear = true;
    s = s.replace(rel[0], ' ');
  }
  s = s.replace(/\s+/g, ' ').trim();
  if (year < 1975 || year > 2075) return null;

  // "is today a public holiday in France", "is tomorrow a bank holiday".
  const is = new RegExp(String.raw`^is (today|tomorrow) an? (${KIND} )?holiday(?: (?:in|for) (?:the )?${COUNTRY})?$`, 'u').exec(s);
  if (is && !hasYear) {
    const name = is[3];
    if (!name && !is[2]) return null;
    const country = name ? (countryByName(name) ?? null) : home;
    return country ? { kind: is[1] as 'today' | 'tomorrow', country, year: now.getFullYear() } : null;
  }

  // "next holiday in Canada", "when is the next bank holiday", "upcoming public holidays uk".
  const next = new RegExp(
    String.raw`^(?:when(?:'s| is| are)? |what(?:'s| is| are)? )?(?:the )?(?:next|upcoming|coming)( ${KIND})? holidays?(?: (?:in|for) (?:the )?${COUNTRY})?$` +
      String.raw`|^(?:when(?:'s| is| are)? |what(?:'s| is| are)? )?(?:the )?(?:next|upcoming|coming) ${COUNTRY} (${KIND} )?holidays?$`,
    'u',
  ).exec(s);
  if (next) {
    const name = next[2] ?? next[3];
    const kindWord = next[1] ?? next[4];
    // "next holiday" alone could mean a trip; only with a kind or a country is it a public one.
    if (!name && !kindWord) return null;
    const country = name ? countryByName(name) : home;
    // A year names where to start looking ("next bank holiday in 2027"); a past one makes no sense.
    if (hasYear && year < now.getFullYear()) return null;
    return country ? { kind: 'next', country, year: hasYear ? year : now.getFullYear() } : null;
  }

  // "public holidays in Japan", "holidays in Japan 2027", "uk bank holidays", "german public holidays".
  const after = new RegExp(`${LEAD}(${KIND} )?holidays (?:in|for|of) (?:the )?${COUNTRY}$`, 'u').exec(s);
  const before = new RegExp(`${LEAD}(?:${COUNTRY} )(${KIND} )?holidays$`, 'u').exec(s);
  const m = after ?? before;
  if (m) {
    const kindWord = after ? after[1] : before?.[2];
    const name = (after ? after[2] : before?.[1]) ?? '';
    // "holidays in Spain" is a trip in British English; a kind word or a year makes it the calendar.
    const country = countryByName(name) ?? DEMONYMS[name.trim()] ?? null;
    if (country) return kindWord || hasYear ? { kind: 'list', country, year } : null;
    // Not a country ("bank holidays" read "bank" as one): the browser's own country, below, or nothing.
  }
  // "bank holidays 2027", "public holidays this year": the browser's own country.
  if (new RegExp(`${LEAD}${KIND} holidays$`).test(s) && home) return { kind: 'list', country: home, year };
  return null;
}

/** Adjectives for common countries ("french public holidays"); names themselves come from Intl. */
const DEMONYMS: Record<string, string> = {
  american: 'US',
  british: 'GB',
  english: 'GB',
  scottish: 'GB',
  welsh: 'GB',
  irish: 'IE',
  french: 'FR',
  german: 'DE',
  spanish: 'ES',
  italian: 'IT',
  portuguese: 'PT',
  dutch: 'NL',
  belgian: 'BE',
  swiss: 'CH',
  austrian: 'AT',
  swedish: 'SE',
  norwegian: 'NO',
  danish: 'DK',
  finnish: 'FI',
  icelandic: 'IS',
  polish: 'PL',
  czech: 'CZ',
  hungarian: 'HU',
  greek: 'GR',
  turkish: 'TR',
  russian: 'RU',
  ukrainian: 'UA',
  canadian: 'CA',
  mexican: 'MX',
  brazilian: 'BR',
  argentinian: 'AR',
  argentine: 'AR',
  chilean: 'CL',
  colombian: 'CO',
  peruvian: 'PE',
  australian: 'AU',
  'new zealand': 'NZ',
  japanese: 'JP',
  chinese: 'CN',
  korean: 'KR',
  'south korean': 'KR',
  indian: 'IN',
  indonesian: 'ID',
  filipino: 'PH',
  thai: 'TH',
  vietnamese: 'VN',
  singaporean: 'SG',
  malaysian: 'MY',
  'south african': 'ZA',
  nigerian: 'NG',
  kenyan: 'KE',
  egyptian: 'EG',
  moroccan: 'MA',
  israeli: 'IL',
  romanian: 'RO',
  bulgarian: 'BG',
  croatian: 'HR',
  serbian: 'RS',
  slovak: 'SK',
  slovenian: 'SI',
  estonian: 'EE',
  latvian: 'LV',
  lithuanian: 'LT',
  luxembourgish: 'LU',
};

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();
export const countryName = (code: string) => regionNames?.of(code) ?? code;

export async function getHolidays(intent: HolidayIntent, now = new Date()): Promise<ToolAnswer> {
  const name = countryName(intent.country);
  const fetchYear = (year: number) => getJSON<Holiday[]>(`https://date.nager.at/api/v3/PublicHolidays/${year}/${intent.country}`, 'Nager.Date').then(prepare);
  try {
    if (intent.kind === 'next') {
      // From today, or from the start of a later year that was asked for.
      const from = intent.year > now.getFullYear() ? new Date(intent.year, 0, 1, 12) : now;
      // That year's, and the next in case none are left.
      const [a, b] = await Promise.allSettled([fetchYear(intent.year), fetchYear(intent.year + 1)]);
      if (a.status === 'rejected') throw a.reason;
      let later: Holiday[] = [];
      if (b.status === 'fulfilled') later = b.value;
      // The next year was needed and couldn't be read: say so, rather than that there are none.
      else if (!(b.reason instanceof NotFoundError) && !a.value.some((h) => h.global && h.date >= today(from))) throw b.reason;
      return nextAnswer(intent.country, [...a.value, ...later], now, from);
    }
    if (intent.kind === 'today' || intent.kind === 'tomorrow') {
      const when = new Date(now);
      if (intent.kind === 'tomorrow') when.setDate(when.getDate() + 1);
      return dayAnswer(intent.country, intent.kind, await fetchYear(when.getFullYear()), when);
    }
    return listAnswer(intent.country, intent.year, await fetchYear(intent.year), now);
  } catch (err) {
    if (err instanceof NotFoundError) {
      return {
        tool: 'holidays',
        markdown: `Nager.Date has no public holiday data for ${name}.`,
        sources: [SOURCE],
      };
    }
    throw err;
  }
}

const day = (iso: string) => new Date(`${iso}T12:00:00`);
const dateLabel = (iso: string) =>
  day(iso).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
const today = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** Countries whose local holiday names are in English, and so read better than Nager's own ("Boxing Day", not "St. Stephen's Day"). */
const ENGLISH = new Set('US GB IE AU NZ CA ZA JM BS BB BZ GY TT MT GI IM JE GG'.split(' '));

/** A holiday's name as shown in a sentence. */
const short = (h: Holiday, country: string) => (ENGLISH.has(country) && h.localName ? h.localName : h.name);

/** A holiday's name, with its local name and where it applies when that matters. */
function title(h: Holiday, country = ''): string {
  const [main, other] = ENGLISH.has(country) && h.localName ? [h.localName, h.name] : [h.name, h.localName];
  const second = other && other !== main ? ` (${other})` : '';
  return `${main}${second}${h.global ? '' : ' · some regions'}`;
}

/** Holidays on the same date (Nager lists regional variants separately) shown once, as national if any copy is. */
function unique(list: Holiday[]): Holiday[] {
  const byKey = new Map<string, Holiday>();
  for (const h of list) {
    const k = `${h.date}|${h.name}`;
    const prev = byKey.get(k);
    if (!prev || (h.global && !prev.global)) byKey.set(k, h);
  }
  return [...byKey.values()];
}

/**
 * Only days off (Public and Bank, not observances or school holidays). A holiday Nager lists for
 * every region rather than as global (the UK lists its four nations) is national: "every region"
 * is all the regions the year's list names, when it names several different sets of them.
 */
export function prepare(list: Holiday[]): Holiday[] {
  const off = list.filter((h) => h.types?.some((t) => t === 'Public' || t === 'Bank'));
  const regional = off.filter((h) => !h.global && h.counties?.length);
  const sets = new Set(regional.map((h) => [...(h.counties ?? [])].sort().join(',')));
  const all = new Set(regional.flatMap((h) => h.counties ?? []));
  const everywhere = (h: Holiday) => sets.size > 1 && all.size > 1 && [...all].every((c) => h.counties?.includes(c));
  return off.map((h) => (!h.global && everywhere(h) ? { ...h, global: true } : h));
}

export function listAnswer(country: string, year: number, list: Holiday[], now = new Date()): ToolAnswer {
  const name = countryName(country);
  const all = unique(list).sort((a, b) => a.date.localeCompare(b.date));
  if (!all.length)
    return {
      tool: 'holidays',
      markdown: `Nager.Date lists no public holidays for ${name} in ${year}.`,
      sources: [SOURCE],
    };
  const t = today(now);
  const upcoming = all.find((h) => h.date >= t);
  const national = all.filter((h) => h.global).length;
  const sub = upcoming && year === now.getFullYear() ? `Next: ${short(upcoming, country)}, ${dateLabel(upcoming.date)}` : undefined;
  const regional = all.length - national;
  return {
    tool: 'holidays',
    markdown: [
      `**Public holidays in ${name}, ${year}** (${national} national${regional ? `, ${regional} regional` : ''}):`,
      '',
      ...all.map((h) => `- ${dateLabel(h.date)}: ${title(h, country)}`),
    ].join('\n'),
    card: {
      label: `Public holidays · ${flag(country)} ${name}`,
      lead: String(year),
      headline: `${national} national holiday${national === 1 ? '' : 's'}`,
      ...(sub && { sub }),
      rows: all.map((h) => ({ label: dateLabel(h.date), value: title(h, country) })),
    },
    sources: [SOURCE],
  };
}

/** The next holiday on or after `from` (today unless a later year was asked for), counted in days from now. */
export function nextAnswer(country: string, list: Holiday[], now = new Date(), from = now): ToolAnswer {
  const name = countryName(country);
  const t = today(now);
  const start = today(from);
  const upcoming = unique(list)
    .filter((h) => h.date >= start)
    .sort((a, b) => a.date.localeCompare(b.date) || Number(b.global) - Number(a.global));
  // A national holiday first; a regional one only if it comes sooner, and then it says so.
  const nextNational = upcoming.find((h) => h.global);
  const first = upcoming[0];
  if (!first)
    return {
      tool: 'holidays',
      markdown: `Nager.Date lists no upcoming public holidays for ${name}.`,
      sources: [SOURCE],
    };
  const pick = nextNational ?? first;
  const days = Math.round((day(pick.date).getTime() - day(t).getTime()) / 86_400_000);
  const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days.toLocaleString('en')} days`;
  const longDate = day(pick.date).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const after = upcoming.filter((h) => h.global && h.date > pick.date).slice(0, 3);
  const rows = after.map((h) => ({
    label: dateLabel(h.date),
    value: title(h, country),
  }));
  const earlier = upcoming.filter((h) => !h.global && h.date < pick.date);
  const regionalFirst = earlier.length
    ? `${earlier.map((h) => `${short(h, country)} (${dateLabel(h.date)})`).join(', ')} ${earlier.length === 1 ? 'comes' : 'come'} first, in some regions only.`
    : undefined;
  return {
    tool: 'holidays',
    markdown: [
      `The next public holiday in ${name} is **${title(pick, country)}**, ${longDate} (${when}).`,
      regionalFirst ?? '',
      after.length ? `After that: ${after.map((h) => `${short(h, country)} (${dateLabel(h.date)})`).join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' '),
    card: {
      label: `Next public holiday · ${flag(country)} ${name}`,
      headline: title(pick, country),
      sub: `${longDate} · ${when}`,
      ...(rows.length && { rows }),
      ...(regionalFirst && { note: regionalFirst }),
    },
    sources: [SOURCE],
  };
}

/** Whether a day is a public holiday: national ones, or regional ones said as such. */
export function dayAnswer(country: string, word: 'today' | 'tomorrow', list: Holiday[], when: Date): ToolAnswer {
  const name = countryName(country);
  const t = today(when);
  const on = unique(list).filter((h) => h.date === t);
  const longDate = when.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const national = on.filter((h) => h.global);
  const Word = word === 'today' ? 'Today' : 'Tomorrow';
  const headline = national.length
    ? `Yes: ${national.map((h) => short(h, country)).join(', ')}`
    : on.length
      ? `In some regions: ${on.map((h) => short(h, country)).join(', ')}`
      : 'No';
  const markdown = national.length
    ? `Yes, ${word} (${longDate}) is a public holiday in ${name}: **${national.map((h) => title(h, country)).join(', ')}**.`
    : on.length
      ? `${Word} (${longDate}) is a public holiday only in some regions of ${name}: **${on.map((h) => short(h, country)).join(', ')}**.`
      : `No, ${word} (${longDate}) isn't a public holiday in ${name}.`;
  return {
    tool: 'holidays',
    markdown,
    card: { label: `Public holidays · ${flag(country)} ${name}`, lead: `${Word} · ${longDate}`, headline },
    sources: [SOURCE],
  };
}

const SOURCE = {
  title: 'Nager.Date public holidays',
  url: 'https://date.nager.at',
};
