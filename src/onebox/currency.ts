import { formatNumber } from './calc';
import { getJSON } from './net';
import { escapeRegExp } from './regex';
import type { ToolAnswer } from './types';

/** Exchange rates from Frankfurter (European Central Bank reference rates, free, no key). */

const NAMES: Record<string, string> = {
  $: 'USD',
  'us$': 'USD',
  dollar: 'USD',
  dollars: 'USD',
  'us dollar': 'USD',
  'us dollars': 'USD',
  buck: 'USD',
  bucks: 'USD',
  '€': 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  '£': 'GBP',
  pound: 'GBP',
  pounds: 'GBP',
  'british pound': 'GBP',
  'british pounds': 'GBP',
  sterling: 'GBP',
  quid: 'GBP',
  '¥': 'JPY',
  yen: 'JPY',
  'japanese yen': 'JPY',
  yuan: 'CNY',
  renminbi: 'CNY',
  rmb: 'CNY',
  rupee: 'INR',
  rupees: 'INR',
  'indian rupee': 'INR',
  'indian rupees': 'INR',
  '₹': 'INR',
  franc: 'CHF',
  francs: 'CHF',
  'swiss franc': 'CHF',
  'swiss francs': 'CHF',
  won: 'KRW',
  '₩': 'KRW',
  peso: 'MXN',
  pesos: 'MXN',
  'mexican peso': 'MXN',
  'mexican pesos': 'MXN',
  real: 'BRL',
  reais: 'BRL',
  rand: 'ZAR',
  'canadian dollar': 'CAD',
  'canadian dollars': 'CAD',
  'australian dollar': 'AUD',
  'australian dollars': 'AUD',
  'new zealand dollar': 'NZD',
  'new zealand dollars': 'NZD',
  'hong kong dollar': 'HKD',
  'hong kong dollars': 'HKD',
  'singapore dollar': 'SGD',
  'singapore dollars': 'SGD',
  krona: 'SEK',
  kronor: 'SEK',
  krone: 'NOK',
  zloty: 'PLN',
  lira: 'TRY',
  baht: 'THB',
  shekel: 'ILS',
  shekels: 'ILS',
  forint: 'HUF',
};

/** Currencies Frankfurter publishes. */
const CODES = new Set(
  'AUD BGN BRL CAD CHF CNY CZK DKK EUR GBP HKD HUF IDR ILS INR ISK JPY KRW MXN MYR NOK NZD PHP PLN RON SEK SGD THB TRY USD ZAR'.split(
    ' ',
  ),
);

export function currencyCode(word: string): string | null {
  const w = word.trim().toLowerCase();
  const upper = w.toUpperCase();
  if (CODES.has(upper)) return upper;
  const named = NAMES[w];
  return named && CODES.has(named) ? named : null;
}

export interface CurrencyIntent {
  amount: number;
  from: string;
  to: string;
}

const NAME_ALT = Object.keys(NAMES)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|');
const CUR = `([a-z]{3}|${NAME_ALT})`;
const AMOUNT = '(\\d[\\d,]*(?:\\.\\d+)?)';
const PATTERNS = [
  // "100 usd to eur", "convert 50 dollars into yen", "how much is 20 gbp in usd"
  new RegExp(`^(?:convert |exchange |how much is |what(?:'s| is) )?${AMOUNT}\\s*${CUR} (?:to|in|into|as) ${CUR}$`, 'i'),
  // "$100 in euros", "€20 to dollars"
  new RegExp(`^(?:convert |how much is |what(?:'s| is) )?([$€£¥₹₩])\\s*${AMOUNT} (?:to|in|into|as) ${CUR}$`, 'i'),
  // "usd to eur", "exchange rate usd to jpy", "euro to dollar rate"
  new RegExp(`^(?:what(?:'s| is) the )?(?:exchange rate (?:from |for )?)?${CUR} (?:to|in|into|vs|/) ${CUR}(?: (?:exchange )?rate)?$`, 'i'),
];

export function detectCurrency(message: string): CurrencyIntent | null {
  const s = message.trim().replace(/[?!.]+$/, '').trim();
  let m = PATTERNS[0]?.exec(s);
  if (m) return make(m[1], m[2], m[3]);
  m = PATTERNS[1]?.exec(s);
  if (m) return make(m[2], m[1], m[3]);
  m = PATTERNS[2]?.exec(s);
  if (m) return make('1', m[1], m[2]);
  return null;
}

function make(amount: string | undefined, from: string | undefined, to: string | undefined): CurrencyIntent | null {
  const a = Number(amount?.replace(/,/g, ''));
  const f = currencyCode(from ?? '');
  const t = currencyCode(to ?? '');
  if (!f || !t || f === t || !Number.isFinite(a)) return null;
  return { amount: a, from: f, to: t };
}

export async function getExchange(intent: CurrencyIntent): Promise<ToolAnswer> {
  const url = `https://api.frankfurter.dev/v1/latest?base=${intent.from}&symbols=${intent.to}`;
  const data = await getJSON<{ date: string; rates: Record<string, number> }>(url, 'Frankfurter');
  const rate = data.rates[intent.to];
  if (rate === undefined) throw new Error(`No rate for ${intent.from} to ${intent.to}.`);
  const result = intent.amount * rate;
  const money = (v: number, code: string) =>
    `${formatNumber(Math.round(v * 100) / 100)} ${code}`;
  return {
    tool: 'currency',
    markdown: `${money(intent.amount, intent.from)} = **${money(result, intent.to)}** (1 ${intent.from} = ${formatNumber(rate)} ${intent.to}, European Central Bank reference rate for ${data.date}).`,
    card: {
      label: 'Currency · ECB reference rate',
      headline: `${money(intent.amount, intent.from)} = ${money(result, intent.to)}`,
      sub: `1 ${intent.from} = ${formatNumber(rate)} ${intent.to} · rates from ${data.date}`,
    },
    sources: [{ title: 'Frankfurter (ECB rates)', url: 'https://frankfurter.dev/' }],
  };
}
