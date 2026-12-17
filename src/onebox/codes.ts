/**
 * ISO country and currency codes, both ways ("what country is NZ", "ISO code for Germany",
 * "what currency is CHF", "currency code for the Swiss franc"). The names come from the
 * browser's own Intl data, so nothing is bundled and they follow the device's language data.
 */
import type { ToolAnswer } from './types';

export type CodeIntent =
  | { kind: 'country'; code: string; name: string }
  | { kind: 'currency'; code: string; name: string };

type Names = { of(code: string): string | undefined };

function displayNames(type: 'region' | 'currency'): Names | null {
  try {
    return new Intl.DisplayNames(['en'], { type });
  } catch {
    return null;
  }
}

/**
 * Codes the browser names that aren't current ISO 3166-1 codes: withdrawn ones (DD East Germany,
 * SU, YU…), aliases (UK), groupings (EU, UN), and reserved places (AC, IC…). The user-assigned
 * ranges (AA, QM–QZ, XA–XZ, ZZ) are skipped by `userAssigned`, so XK (Kosovo) isn't called ISO.
 */
const NOT_ISO = new Set('AN BU CS DD DY FX HV NH RH SU TP UK VD YD YU ZR AC CP CQ DG EA EU EZ IC TA UN'.split(' '));
const userAssigned = (code: string) => code === 'AA' || code === 'ZZ' || code[0] === 'X' || (code[0] === 'Q' && code[1]! >= 'M');

/**
 * Currencies withdrawn from ISO 4217 that browsers may still list and name without a date range,
 * such as HRK (replaced by the euro in 2023). Names with a date range, "(1964—2022)", are dropped
 * as well.
 */
const WITHDRAWN = new Set(
  'ANG BYR CYP EEK HRK LTL LVL MRO MTL SIT SKK SLL STD VEF ZWL ZWD ZMK GHC MZM ROL TRL CSD SDD AZM'.split(' '),
);

let regions: Map<string, string> | null = null;
let currencies: Map<string, string> | null = null;

/** Two-letter region codes the browser has an English name for, without the reserved ones. */
function regionTable(): Map<string, string> {
  if (regions) return regions;
  regions = new Map();
  const names = displayNames('region');
  if (!names) return regions;
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (NOT_ISO.has(code) || userAssigned(code)) continue;
      const name = names.of(code);
      if (name && name !== code && !/unknown/i.test(name)) regions.set(code, name);
    }
  }
  return regions;
}

function currencyTable(): Map<string, string> {
  if (currencies) return currencies;
  currencies = new Map();
  const names = displayNames('currency');
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  if (!names || !supported) return currencies;
  for (const code of supported('currency')) {
    if (WITHDRAWN.has(code)) continue;
    const name = names.of(code);
    if (name && name !== code && !/\(\d{4}\s*[–—-]\s*\d{4}\)/.test(name)) currencies.set(code, name);
  }
  return currencies;
}

/** Folds a name for matching; drops "(…)" qualifiers unless `keep` is set. */
const norm = (s: string, keep = false) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*\(.*?\)/g, (q) => (keep ? ` ${q} ` : ''))
    .replace(/&/g, ' and ')
    .replace(/\bsaint\b/g, 'st')
    .replace(/^the /, '')
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const COUNTRY_ALIASES: Record<string, string> = {
  usa: 'US',
  'united states of america': 'US',
  america: 'US',
  uk: 'GB',
  britain: 'GB',
  'great britain': 'GB',
  england: 'GB',
  holland: 'NL',
  'south korea': 'KR',
  'north korea': 'KP',
  russia: 'RU',
  'czech republic': 'CZ',
  'ivory coast': 'CI',
  vatican: 'VA',
  turkey: 'TR',
  'hong kong': 'HK',
  macau: 'MO',
  macao: 'MO',
  'democratic republic of the congo': 'CD',
  'republic of the congo': 'CG',
  'east timor': 'TL',
  burma: 'MM',
  swaziland: 'SZ',
};

const CURRENCY_ALIASES: Record<string, string> = {
  dollar: 'USD',
  'us dollar': 'USD',
  euro: 'EUR',
  pound: 'GBP',
  'british pound': 'GBP',
  'pound sterling': 'GBP',
  sterling: 'GBP',
  yen: 'JPY',
  yuan: 'CNY',
  renminbi: 'CNY',
  rupee: 'INR',
  franc: 'CHF',
  'swiss franc': 'CHF',
};

export function countryByName(name: string): string | null {
  const n = norm(name);
  if (COUNTRY_ALIASES[n]) return COUNTRY_ALIASES[n] ?? null;
  for (const [code, full] of regionTable()) if (norm(full) === n) return code;
  return null;
}

export function currencyByName(name: string): string | null {
  // Qualifiers matter for currencies: "US Dollar (Next day)" is USN, not USD. So they are kept,
  // and a qualified name only matches a currency whose own name has the same qualifier.
  const n = norm(name, true).replace(/s$/, '');
  if (!/\(/.test(name) && CURRENCY_ALIASES[n]) return CURRENCY_ALIASES[n] ?? null;
  for (const [code, full] of currencyTable()) if (norm(full, true).replace(/s$/, '') === n) return code;
  return null;
}

export function detectCode(message: string): CodeIntent | null {
  const s = message
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/^(?:(?:what(?:'s| is)|whats|tell me|give me)\s+)+/i, '')
    .replace(/^the\s+/i, '');
  if (s.length > 80) return null;
  // Code to name: "what country is NZ", "country code DE", "which country is ISO code BR".
  let m = /^(?:which |what )?country (?:is|has(?: the)? code|uses(?: the)? code)\s+(?:iso\s+)?(?:code\s+)?([a-z]{2})$|^(?:iso )?(?:country|region) code ([a-z]{2})$|^iso(?: 3166)? code ([a-z]{2})$/i.exec(s);
  if (m) {
    const code = (m[1] ?? m[2] ?? m[3] ?? '').toUpperCase();
    const name = regionTable().get(code);
    return name ? { kind: 'country', code, name } : null;
  }
  // Name to code: "ISO code for Germany", "two-letter code of Japan". ("Country code" alone
  // usually means the phone prefix, which isn't in the browser's data.)
  m = /^(?:iso(?: 3166)?(?: country)? code|two-letter(?: country)? code|alpha-2 code|country iso code) (?:for|of)\s+(.+)$/i.exec(s);
  if (m) {
    const code = countryByName(m[1] ?? '');
    const name = code ? regionTable().get(code) : undefined;
    // "ISO code for the euro" is a currency: try that next.
    if (code && name) return { kind: 'country', code, name };
  }
  // Currency code to name: "what currency is CHF", "currency code JPY".
  m = /^(?:which |what )?currency (?:is|has(?: the)? code)\s+([a-z]{3})$|^currency code ([a-z]{3})$|^iso 4217 code ([a-z]{3})$/i.exec(s);
  if (m) {
    const code = (m[1] ?? m[2] ?? m[3] ?? '').toUpperCase();
    const name = currencyTable().get(code);
    return name ? { kind: 'currency', code, name } : null;
  }
  m = /^(?:iso )?(?:currency code|iso 4217 code|iso code|three-letter code) (?:for|of)(?: the)?\s+(.+)$/i.exec(s);
  if (m) {
    const code = currencyByName(m[1] ?? '');
    const name = code ? currencyTable().get(code) : undefined;
    return code && name ? { kind: 'currency', code, name } : null;
  }
  return null;
}

/** The emoji flag for a two-letter region code. */
export function flag(code: string): string {
  return [...code.toUpperCase()].map((c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65)).join('');
}

export function answerCode(intent: CodeIntent): ToolAnswer {
  if (intent.kind === 'country') {
    return {
      tool: 'codes',
      markdown: `${flag(intent.code)} **${intent.code}** is the ISO 3166-1 code for **${intent.name}**.`,
      card: { label: 'Country code · ISO 3166-1', headline: `${flag(intent.code)} ${intent.code}`, sub: intent.name },
    };
  }
  return {
    tool: 'codes',
    markdown: `**${intent.code}** is the ISO 4217 code for the **${intent.name}**.`,
    card: { label: 'Currency code · ISO 4217', headline: intent.code, sub: intent.name },
  };
}
