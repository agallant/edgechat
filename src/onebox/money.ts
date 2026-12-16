/**
 * Money questions worked out on the device: loan and mortgage payments, compound interest and
 * splitting a bill (with a tip). Amounts keep the currency sign they were typed with.
 */
import type { ToolAnswer } from './types';

export type MoneyIntent =
  | { kind: 'loan'; principal: number; rate: number; months: number; sign: string; what: string }
  | { kind: 'compound'; principal: number; rate: number; years: number; perYear: number; sign: string; apy?: boolean }
  | { kind: 'split'; total: number; people: number; tip: number; sign: string };

const AMOUNT = String.raw`([$€£¥₹]?)\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(k|m|thousand|million)?\b`;
const RATE = String.raw`(\d+(?:\.\d+)?)\s?%`;
const SPAN = String.raw`(\d+(?:\.\d+)?)[- ](years?|yrs?|months?|mos?)`;
const PER_YEAR: Record<string, number> = { annually: 1, yearly: 1, 'semi-annually': 2, quarterly: 4, monthly: 12, weekly: 52, daily: 365 };

export function detectMoney(message: string): MoneyIntent | null {
  const s = message
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/^(?:(?:what(?:'s| is| are| would be)|whats|how much (?:is|are|would be)|calculate|compute|work out|please)\s+)+/i, '')
    .replace(/^(?:the|my)\s+/i, '');
  if (s.length > 200) return null;
  return loan(s) ?? compound(s) ?? split(s);
}

function amount(digits: string | undefined, scale: string | undefined): number {
  const n = Number((digits ?? '').replace(/,/g, ''));
  const k = (scale ?? '').toLowerCase();
  return n * (k === 'k' || k === 'thousand' ? 1e3 : k === 'm' || k === 'million' ? 1e6 : 1);
}

function loan(s: string): MoneyIntent | null {
  // "monthly payment on a $300k mortgage at 6.5% for 30 years", "$25,000 car loan at 7% over 60 months"
  const re = new RegExp(
    String.raw`^(?:(?:monthly )?payments? (?:on|for) (?:a |an )?)?${AMOUNT} (?:(mortgage|home loan|car loan|auto loan|student loan|personal loan|loan))(?: payment)? at ${RATE}(?: (?:interest|apr|a year|per year|annual(?:ly)?|fixed))? (?:for|over) ${SPAN}$`,
    'i',
  );
  const m = re.exec(s);
  if (!m) return null;
  const principal = amount(m[2], m[3]);
  const rate = Number(m[5]);
  const span = Number(m[6]);
  const months = /^m/i.test(m[7] ?? '') ? span : span * 12;
  if (!(principal > 0) || rate < 0 || rate > 100 || !Number.isInteger(months) || months < 1 || months > 1200) return null;
  return { kind: 'loan', principal, rate, months, sign: m[1] ?? '', what: (m[4] ?? 'loan').toLowerCase() };
}

function compound(s: string): MoneyIntent | null {
  // "compound interest on $10,000 at 5% for 10 years", "$1000 at 7% for 30 years compounded monthly"
  const re = new RegExp(
    String.raw`^(?:(?:compound )?interest on |how much will |how much would )?${AMOUNT}(?: invested| saved| grow(?: to)?| be worth)? at ${RATE}(?: (interest|a year|per year|annually|annual|apy|apr))?(?: compounded (annually|yearly|semi-annually|quarterly|monthly|weekly|daily))? (?:for|over|after|in) ${SPAN}(?: compounded (annually|yearly|semi-annually|quarterly|monthly|weekly|daily))?(?: be worth| grow to)?$`,
    'i',
  );
  const m = re.exec(s);
  if (!m) return null;
  // Without the word "compound", only a question about growth counts ("how much will $X … be worth").
  if (!/compound|how much|worth|grow|invested|saved/i.test(s)) return null;
  const principal = amount(m[2], m[3]);
  const rate = Number(m[4]);
  const span = Number(m[7]);
  const years = /^m/i.test(m[8] ?? '') ? span / 12 : span;
  // An APY already includes compounding: the money grows by exactly that much a year.
  const apy = (m[5] ?? '').toLowerCase() === 'apy';
  const perYear = apy ? 1 : (PER_YEAR[(m[6] ?? m[9] ?? 'annually').toLowerCase()] ?? 1);
  if (!(principal > 0) || rate < 0 || rate > 1000 || !(years > 0) || years > 200) return null;
  return { kind: 'compound', principal, rate, years, perYear, sign: m[1] ?? '', ...(apy ? { apy: true } : {}) };
}

function split(s: string): MoneyIntent | null {
  // "split $120 between 4 people with a 20% tip", "split the bill of €85 4 ways"
  const re = new RegExp(
    String.raw`^split (?:(?:the|a) (?:bill|check|cheque|tab) (?:of |for )?)?${AMOUNT}(?: (?:bill|check|cheque|tab))? (?:(?:between|among|by|for|with) )?(\d+)(?: (?:people|persons|ways|friends|of us))?(?: (?:with|plus|and|incl(?:uding)?\.?) (?:an? )?${RATE} tip)?$`,
    'i',
  );
  const m = re.exec(s);
  if (!m) return null;
  const total = amount(m[2], m[3]);
  const people = Number(m[4]);
  const tip = m[5] ? Number(m[5]) : 0;
  if (!(total > 0) || !Number.isInteger(people) || people < 2 || people > 1000 || tip > 100) return null;
  return { kind: 'split', total, people, tip, sign: m[1] ?? '' };
}

// ---- The maths ----

/** Fixed monthly payment that pays off `principal` over `months` at `rate`% a year. */
export function monthlyPayment(principal: number, rate: number, months: number): number {
  const r = rate / 100 / 12;
  if (r === 0) return principal / months;
  return (principal * r) / (1 - (1 + r) ** -months);
}

export function compoundValue(principal: number, rate: number, years: number, perYear: number): number {
  return principal * (1 + rate / 100 / perYear) ** (perYear * years);
}

// ---- Answers ----

function money(sign: string, v: number): string {
  const n = v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sign ? `${sign}${n}` : n;
}

function span(months: number): string {
  if (months % 12 === 0) return `${months / 12} year${months === 12 ? '' : 's'}`;
  return `${months} months`;
}

export function answerMoney(intent: MoneyIntent): ToolAnswer {
  switch (intent.kind) {
    case 'loan': {
      const pay = monthlyPayment(intent.principal, intent.rate, intent.months);
      const total = pay * intent.months;
      const lead = `${money(intent.sign, intent.principal)} ${intent.what} at ${intent.rate}% over ${span(intent.months)}`;
      return {
        tool: 'money',
        markdown: `Monthly payment on a ${lead}: **${money(intent.sign, pay)}** (total ${money(intent.sign, total)}, of which ${money(intent.sign, total - intent.principal)} interest). Fixed rate, monthly payments, no fees or taxes.`,
        card: {
          label: 'Loan payment',
          lead,
          headline: `${money(intent.sign, pay)} / month`,
          sub: 'fixed rate, no fees or taxes',
          rows: [
            { label: 'Payments', value: String(intent.months) },
            { label: 'Total paid', value: money(intent.sign, total) },
            { label: 'Total interest', value: money(intent.sign, total - intent.principal) },
          ],
        },
      };
    }
    case 'compound': {
      const value = compoundValue(intent.principal, intent.rate, intent.years, intent.perYear);
      const how = Object.entries(PER_YEAR).find(([, n]) => n === intent.perYear)?.[0] ?? 'annually';
      const years = Number(intent.years.toFixed(2));
      const when = `for ${years} year${years === 1 ? '' : 's'}`;
      const lead = intent.apy
        ? `${money(intent.sign, intent.principal)} at ${intent.rate}% APY ${when}`
        : `${money(intent.sign, intent.principal)} at ${intent.rate}% ${when}, compounded ${how}`;
      return {
        tool: 'money',
        markdown: `${lead}: **${money(intent.sign, value)}** (${money(intent.sign, value - intent.principal)} interest).`,
        card: {
          label: 'Compound interest',
          lead,
          headline: money(intent.sign, value),
          rows: [
            { label: 'Interest earned', value: money(intent.sign, value - intent.principal) },
            { label: 'Growth', value: `×${(value / intent.principal).toFixed(3)}` },
          ],
        },
      };
    }
    case 'split': {
      const tip = (intent.total * intent.tip) / 100;
      const all = intent.total + tip;
      // Round each share up to the cent, so the shares never come to less than the bill.
      const each = Math.ceil((all / intent.people) * 100 - 1e-9) / 100;
      const rows = [{ label: 'Bill', value: money(intent.sign, intent.total) }];
      if (intent.tip) rows.push({ label: `Tip (${intent.tip}%)`, value: money(intent.sign, tip) }, { label: 'Total', value: money(intent.sign, all) });
      return {
        tool: 'money',
        markdown: `${money(intent.sign, all)}${intent.tip ? ` (with a ${intent.tip}% tip)` : ''} split ${intent.people} ways: **${money(intent.sign, each)} each**.`,
        card: { label: 'Split the bill', lead: `${intent.people} people`, headline: `${money(intent.sign, each)} each`, rows },
      };
    }
  }
}
