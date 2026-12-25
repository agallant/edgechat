/**
 * Cryptocurrency prices from CoinGecko's free API (no key): "bitcoin price", "price of ethereum
 * in euros", "0.5 btc to usd", "how much is dogecoin worth". Only the coin and currency are sent.
 * The coins are a fixed list of the best-known ones, so a word like "ada" only means Cardano next
 * to a price.
 */
import { getJSON } from './net';
import type { ToolAnswer } from './types';

export interface CryptoIntent {
  /** CoinGecko id, e.g. "bitcoin". */
  coin: string;
  /** Lowercase currency code CoinGecko accepts, e.g. "usd". */
  vs: string;
  amount: number;
}

/** Names and tickers → CoinGecko id and display name. */
const COINS: Record<string, [string, string, string]> = {};
for (const [id, name, ticker, ...aliases] of [
  ['bitcoin', 'Bitcoin', 'BTC'],
  ['ethereum', 'Ethereum', 'ETH', 'ether'],
  ['tether', 'Tether', 'USDT'],
  ['binancecoin', 'BNB', 'BNB', 'binance coin'],
  ['solana', 'Solana', 'SOL'],
  ['ripple', 'XRP', 'XRP', 'ripple'],
  ['usd-coin', 'USD Coin', 'USDC', 'usd coin'],
  ['dogecoin', 'Dogecoin', 'DOGE'],
  ['cardano', 'Cardano', 'ADA'],
  ['tron', 'TRON', 'TRX'],
  ['avalanche-2', 'Avalanche', 'AVAX'],
  ['shiba-inu', 'Shiba Inu', 'SHIB'],
  ['polkadot', 'Polkadot', 'DOT'],
  ['chainlink', 'Chainlink', 'LINK'],
  ['litecoin', 'Litecoin', 'LTC'],
  ['bitcoin-cash', 'Bitcoin Cash', 'BCH'],
  ['monero', 'Monero', 'XMR'],
  ['stellar', 'Stellar', 'XLM'],
  ['the-open-network', 'Toncoin', 'TON', 'toncoin'],
  ['near', 'NEAR Protocol', 'NEAR', 'near protocol'],
  ['uniswap', 'Uniswap', 'UNI'],
  ['ethereum-classic', 'Ethereum Classic', 'ETC'],
  ['cosmos', 'Cosmos', 'ATOM'],
  ['filecoin', 'Filecoin', 'FIL'],
  ['aptos', 'Aptos', 'APT'],
  ['arbitrum', 'Arbitrum', 'ARB'],
  ['sui', 'Sui', 'SUI'],
  ['pepe', 'Pepe', 'PEPE'],
]) {
  COINS[name!.toLowerCase()] = [id!, name!, ticker!];
  COINS[ticker!.toLowerCase()] = [id!, name!, ticker!];
  COINS[id!] = [id!, name!, ticker!];
  for (const a of aliases) COINS[a] = [id!, name!, ticker!];
}

/** Currencies CoinGecko prices in, by code and common name. */
const FIAT: Record<string, string> = {
  usd: 'usd', dollar: 'usd', dollars: 'usd', 'us dollars': 'usd', eur: 'eur', euro: 'eur', euros: 'eur', gbp: 'gbp', pound: 'gbp', pounds: 'gbp', sterling: 'gbp',
  jpy: 'jpy', yen: 'jpy', cad: 'cad', aud: 'aud', chf: 'chf', 'swiss francs': 'chf', cny: 'cny', yuan: 'cny', inr: 'inr', rupees: 'inr', krw: 'krw', won: 'krw',
  brl: 'brl', reais: 'brl', mxn: 'mxn', 'mexican pesos': 'mxn', sek: 'sek', nok: 'nok', dkk: 'dkk', pln: 'pln', zloty: 'pln', try: 'try', lira: 'try', zar: 'zar', rand: 'zar',
  nzd: 'nzd', sgd: 'sgd', hkd: 'hkd', twd: 'twd', thb: 'thb', baht: 'thb', idr: 'idr', php: 'php', czk: 'czk', huf: 'huf', ils: 'ils', shekels: 'ils', aed: 'aed', sar: 'sar',
};

const coinNames = Object.keys(COINS).sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('|');
const fiatNames = Object.keys(FIAT).sort((a, b) => b.length - a.length).join('|');
const COIN = `(${coinNames})`;
const IN = String.raw`(?:\s+(?:in|to|into|as|vs\.?|against)\s+(${fiatNames}))?`;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?|\.\d+)`;

const PATTERNS: RegExp[] = [
  // "bitcoin price", "btc price in eur", "price of ethereum", "what is the price of solana in gbp"
  new RegExp(String.raw`^(?:(?:what(?:'s| is)|show me|get me|check)\s+)?(?:the\s+)?(?:current\s+|latest\s+|live\s+)?(?:price|value|rate) of ${COIN}${IN}$`),
  new RegExp(String.raw`^(?:(?:what(?:'s| is)|show me|get me|check)\s+)?(?:the\s+)?(?:current\s+|latest\s+)?${COIN} (?:price|value|rate)(?: today| now)?${IN}$`),
  // "how much is bitcoin (worth) (in euros)", "how much is 1 btc in usd"
  new RegExp(String.raw`^how much (?:is|are|does)\s+(?:(?:a|one|1)\s+)?${COIN}(?: worth| cost)?${IN}$`),
];
const AMOUNT = new RegExp(String.raw`^(?:(?:what(?:'s| is)|how much is|convert)\s+)?${NUM}\s*${COIN}(?:\s+(?:in|to|into|as)\s+(${fiatNames}))(?: worth)?$`);

export function detectCrypto(message: string): CryptoIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[?!]+$/, '')
    .replace(/\.$/, '')
    .replace(/\s+/g, ' ')
    .replace(/ (?:right now|today|now|currently)$/, '');
  if (s.length > 80) return null;
  const amount = AMOUNT.exec(s);
  if (amount) {
    const coin = COINS[amount[2]!];
    // "1,000" is a thousand, as the app writes numbers; "0,5" (a decimal comma) is a half.
    const n = Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(amount[1]!) ? amount[1]!.replace(/,/g, '') : amount[1]!.replace(',', '.'));
    if (coin && Number.isFinite(n) && n > 0) return { coin: coin[0], vs: FIAT[amount[3]!] ?? 'usd', amount: n };
  }
  for (const re of PATTERNS) {
    const m = re.exec(s);
    if (!m) continue;
    const coin = COINS[m[1]!];
    if (coin) return { coin: coin[0], vs: m[2] ? (FIAT[m[2]] ?? 'usd') : 'usd', amount: 1 };
  }
  return null;
}

const byId = (id: string) => Object.values(COINS).find((c) => c[0] === id) ?? [id, id, id.toUpperCase()];

export async function getCrypto(intent: CryptoIntent): Promise<ToolAnswer> {
  const params = new URLSearchParams({ ids: intent.coin, vs_currencies: intent.vs, include_24hr_change: 'true', include_last_updated_at: 'true' });
  const data = await getJSON<Record<string, Record<string, number>>>(`https://api.coingecko.com/api/v3/simple/price?${params}`, 'CoinGecko');
  return cryptoAnswer(intent, data);
}

export function cryptoAnswer(intent: CryptoIntent, data: Record<string, Record<string, number>>): ToolAnswer {
  const [, name, ticker] = byId(intent.coin);
  const row = data[intent.coin] ?? {};
  const price = row[intent.vs];
  const code = intent.vs.toUpperCase();
  if (typeof price !== 'number') return { tool: 'crypto', markdown: `CoinGecko has no ${code} price for ${name} right now.`, sources: [SOURCE] };
  const money = (v: number) => {
    const digits = v >= 100 ? 2 : v >= 1 ? 4 : 8;
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency: code, maximumFractionDigits: digits, minimumFractionDigits: v >= 100 ? 2 : 0 }).format(v);
    } catch {
      return `${v.toLocaleString('en', { maximumFractionDigits: digits })} ${code}`;
    }
  };
  const change = row[`${intent.vs}_24h_change`];
  const updated = row.last_updated_at;
  const sub = [
    typeof change === 'number' && `${change >= 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(1)}% in 24 h`,
    typeof updated === 'number' && `as of ${new Date(updated * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`,
  ]
    .filter(Boolean)
    .join(' · ');
  const total = price * intent.amount;
  const one = intent.amount === 1;
  const lead = one ? `1 ${ticker} (${name}) =` : `${intent.amount.toLocaleString('en', { maximumFractionDigits: 8 })} ${ticker} =`;
  return {
    tool: 'crypto',
    markdown: `${lead} **${money(total)}**${one ? '' : ` (1 ${ticker} = ${money(price)})`}${sub ? ` · ${sub}` : ''}. Prices move fast; this is CoinGecko's average across exchanges, not a quote to trade at.`,
    card: { label: `Crypto · ${name}`, lead, headline: money(total), ...(sub && { sub }), ...(!one && { rows: [{ label: `1 ${ticker}`, value: money(price) }] }), note: 'Average across exchanges, from CoinGecko. Not a quote to trade at.' },
    sources: [SOURCE],
  };
}

const SOURCE = { title: 'CoinGecko', url: 'https://www.coingecko.com' };
