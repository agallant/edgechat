/**
 * Books from Open Library and papers from Crossref (both free, no key): "books by Ursula K. Le
 * Guin", "book The Left Hand of Darkness", "look up ISBN 9780261103344", "doi 10.1038/nature14539".
 * Only the title, author, ISBN or DOI is sent.
 */
import { getJSON, NotFoundError } from './net';
import type { ToolAnswer } from './types';

export type BookIntent =
  | { kind: 'by'; author: string }
  | { kind: 'title'; title: string }
  | { kind: 'isbn'; isbn: string }
  | { kind: 'doi'; doi: string };

/** A DOI: "10." then a registrant code, "/" and a suffix (anything up to whitespace; old Wiley suffixes have angle brackets). */
const DOI = /\b(10\.\d{4,9}\/[^\s"]+)/i;

/** Drops sentence punctuation after a DOI, and a ")" only when it closes nothing in the DOI itself. */
export function trimDoi(doi: string): string {
  let d = doi.replace(/[.,;\]]+$/, '');
  const count = (c: string) => d.split(c).length - 1;
  while (d.endsWith(')') && count(')') > count('(')) d = d.slice(0, -1).replace(/[.,;\]]+$/, '');
  return d;
}

export function detectBook(message: string): BookIntent | null {
  const raw = message.trim().replace(/’/g, "'");
  if (raw.length > 200 || raw.includes('\n')) return null;
  // A DOI with little else around it: "doi 10.1038/…", "https://doi.org/10.…", "cite 10.…".
  const doi = DOI.exec(raw);
  if (doi) {
    const rest = raw
      .replace(doi[0], '')
      .replace(/https?:\/\/(?:dx\.)?doi\.org\/?/i, '')
      .replace(/^\s*(?:doi:?|look up|lookup|find|cite|citation for|reference for|what is|what's|paper|article)\s*/gi, '')
      .replace(/^\s*(?:doi:?|the|this|paper|article)\s*/gi, '')
      .replace(/[\s?.!:]+/g, '');
    if (!rest) return { kind: 'doi', doi: trimDoi(doi[1]!) };
  }
  const s = raw.toLowerCase().replace(/[?!.]+$/, '').replace(/\s+/g, ' ');
  const isbn = /^(?:(?:look ?up|find|search(?: for)?|what(?:'s| is)(?: the)? book(?: with)?|which book (?:has|is)|book(?: with)?)\s+)?isbn(?:-1[03])?:?\s*([\dx -]{10,17})$/.exec(s);
  if (isbn) {
    const digits = isbn[1]!.replace(/[\s-]/g, '').toUpperCase();
    if (/^(?:\d{9}[\dX]|\d{13})$/.test(digits)) return { kind: 'isbn', isbn: digits };
  }
  const by = /^(?:(?:list|show|show me|find|what are|what were|which are)\s+)?(?:(?:some|all|the|any) )?(?:books|novels) (?:by|written by|from) (.{2,60})$|^what (?:books|novels) (?:did|has|have) (.{2,60}?) (?:write|written)$/.exec(s);
  if (by) {
    const author = (by[1] ?? by[2] ?? '').trim();
    if (!/^(?:you|me|my|him|her|them|this|that|someone|people|kids|children|women|men|black|local)\b/.test(author)) return { kind: 'by', author };
  }
  const title = /^(?:(?:find|look ?up|search(?: for)?|tell me about|info on|details (?:of|for|on))\s+)?the (?:book|novel) (.{2,80})$|^(?:find|look ?up|search(?: for)?)\s+(?:a )?(?:book|novel)(?: called| titled| named)? (.{2,80})$|^(?:book|novel):? (.{2,80})$/.exec(s);
  if (title) {
    const t = (title[1] ?? title[2] ?? title[3] ?? '').replace(/^(?:called|titled|named) /, '').trim();
    // "book a table", "book a flight": a booking, not a book. Only a bare "book …" can be one; after
    // "the book" or "find a book called", "A Tale of Two Cities" is a title.
    const booking = title[3] !== undefined && /^(?:a|an|me|my|us|our|your|for|on|tickets?|flights?|tables?|rooms?|hotels?|appointments?)\b/.test(t);
    if (!booking && !/^(?:reviews?|club|recommendations?|ideas?|about)\b/.test(t)) {
      return { kind: 'title', title: t };
    }
  }
  return null;
}

interface OLDoc {
  key: string;
  title: string;
  author_name?: string[];
  first_publish_year?: number;
  edition_count?: number;
  number_of_pages_median?: number;
}

const OL = 'https://openlibrary.org';
const OL_FIELDS = 'key,title,author_name,first_publish_year,edition_count,number_of_pages_median';
const OL_SOURCE = { title: 'Open Library', url: 'https://openlibrary.org' };

export async function getBook(intent: BookIntent): Promise<ToolAnswer> {
  switch (intent.kind) {
    case 'doi':
      return getPaper(intent.doi);
    case 'isbn': {
      const params = new URLSearchParams({ isbn: intent.isbn, fields: OL_FIELDS, limit: '1' });
      const r = await getJSON<{ docs?: OLDoc[] }>(`${OL}/search.json?${params}`, 'Open Library');
      const doc = r.docs?.[0];
      if (!doc) return { tool: 'books', markdown: `Open Library has no book with ISBN ${intent.isbn}.`, sources: [OL_SOURCE] };
      return bookAnswer(doc, `ISBN ${intent.isbn}`);
    }
    case 'title': {
      const params = new URLSearchParams({ title: intent.title, fields: OL_FIELDS, limit: '5' });
      const r = await getJSON<{ docs?: OLDoc[] }>(`${OL}/search.json?${params}`, 'Open Library');
      // The edition-richest match is the book people mean (not a study guide of the same name).
      const doc = [...(r.docs ?? [])].sort((a, b) => (b.edition_count ?? 0) - (a.edition_count ?? 0))[0];
      if (!doc) return { tool: 'books', markdown: `Open Library has no book called “${intent.title}”.`, sources: [OL_SOURCE] };
      return bookAnswer(doc);
    }
    case 'by': {
      const params = new URLSearchParams({ author: intent.author, fields: OL_FIELDS, sort: 'editions', limit: '30' });
      const r = await getJSON<{ docs?: OLDoc[]; numFound?: number }>(`${OL}/search.json?${params}`, 'Open Library');
      return authorAnswer(intent.author, r.docs ?? []);
    }
  }
}

export function bookAnswer(doc: OLDoc, lead?: string): ToolAnswer {
  const authors = doc.author_name?.slice(0, 3).join(', ');
  const rows = [
    authors && { label: doc.author_name!.length > 1 ? 'Authors' : 'Author', value: authors },
    doc.first_publish_year && { label: 'First published', value: String(doc.first_publish_year) },
    doc.number_of_pages_median && { label: 'Pages', value: `about ${doc.number_of_pages_median}` },
    doc.edition_count && { label: 'Editions', value: doc.edition_count.toLocaleString('en') },
  ].filter((r): r is { label: string; value: string } => !!r);
  const url = `${OL}${doc.key}`;
  return {
    tool: 'books',
    markdown: [`**${doc.title}**${authors ? ` by ${authors}` : ''}${doc.first_publish_year ? ` (${doc.first_publish_year})` : ''}.`, '', ...rows.map((r) => `- ${r.label}: ${r.value}`)].join('\n'),
    card: { label: 'Book · Open Library', ...(lead && { lead }), headline: doc.title, ...(authors && { sub: authors }), rows },
    sources: [{ title: `${doc.title} — Open Library`, url }],
  };
}

/** Folds a name for comparing ("J.R.R. Tolkien" and "j r r tolkien"). */
const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function authorAnswer(asked: string, docs: OLDoc[]): ToolAnswer {
  // Only works the person wrote, by a name like the one asked for (not books about them).
  const want = fold(asked).split(' ').filter(Boolean);
  const theirs = docs.filter((d) => d.author_name?.some((n) => want.every((w) => fold(n).split(' ').some((p) => p.startsWith(w) || w.startsWith(p)))));
  const seen = new Set<string>();
  const unique = theirs.filter((d) => {
    const k = fold(d.title);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!unique.length) return { tool: 'books', markdown: `Open Library has no books by “${asked}”.`, sources: [OL_SOURCE] };
  const name = unique[0]!.author_name?.find((n) => want.every((w) => fold(n).includes(w))) ?? asked;
  const shown = unique.slice(0, 10);
  const rows = shown.map((d) => ({ label: d.first_publish_year ? String(d.first_publish_year) : '—', value: d.title }));
  return {
    tool: 'books',
    markdown: [`**Books by ${name}** (the most published, from Open Library):`, '', ...shown.map((d) => `- ${d.title}${d.first_publish_year ? ` (${d.first_publish_year})` : ''}`)].join('\n'),
    card: { label: 'Books · Open Library', lead: 'Most published', headline: name, rows },
    sources: [{ title: `Books by ${name} — Open Library`, url: `${OL}/search?${new URLSearchParams({ author: name, sort: 'editions' })}` }],
  };
}

// ---- Crossref ----

interface CrossrefWork {
  title?: string[];
  author?: { given?: string; family?: string; name?: string }[];
  'container-title'?: string[];
  publisher?: string;
  issued?: { 'date-parts'?: number[][] };
  volume?: string;
  issue?: string;
  page?: string;
  type?: string;
  DOI?: string;
  'is-referenced-by-count'?: number;
}

async function getPaper(doi: string): Promise<ToolAnswer> {
  try {
    const r = await getJSON<{ message?: CrossrefWork }>(`https://api.crossref.org/works/${doi.split('/').map(encodeURIComponent).join('/')}`, 'Crossref');
    if (!r.message) throw new NotFoundError();
    return paperAnswer(r.message, doi);
  } catch (err) {
    if (err instanceof NotFoundError) return { tool: 'books', markdown: `Crossref has no record of DOI ${doi}. DOIs registered elsewhere (DataCite, for datasets) aren't covered.` };
    throw err;
  }
}

const authorName = (a: { given?: string; family?: string; name?: string }) => a.name ?? [a.given, a.family].filter(Boolean).join(' ');
/** "Family, G." for a citation. */
const citeName = (a: { given?: string; family?: string; name?: string }) =>
  a.family ? `${a.family}${a.given ? `, ${a.given.split(/[\s-]+/).map((g) => `${g[0]}.`).join(' ')}` : ''}` : (a.name ?? '');

/**
 * Crossref titles carry JATS markup (<i>, <sub>): drop the tags and keep the words. A "<" or ">" that
 * isn't part of a known tag ("p < 0.05") stays as a look-alike (＜ ＞) that can never form one, however the
 * input nests ("<scr<script>ipt>").
 */
export function plainTitle(raw: string): string {
  // Only names Crossref deposits use (JATS, HTML, MathML), optionally prefixed jats: or mml:, with
  // attributes only as name=value: "x<y and z>0" is text, not a tag.
  const TAG =
    /^<\/?(?:jats:|mml:)?(?:i|b|u|em|strong|sub|sup|sc|scp|italic|bold|underline|monospace|small-caps|span|p|br|title|inline-formula|alternatives|tex-math|math|mi|mo|mn|ms|mtext|mrow|msub|msup|msubsup|mfrac|msqrt|mover|munder|mspace|mstyle|mfenced|menclose|mtable|mtr|mtd|semantics|annotation)(?:\s+[\w:.-]+\s*=\s*(?:"[^"<>]*"|'[^'<>]*'|[^\s<>"'=]+))*\s*\/?>/i;
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '<') {
      const tag = TAG.exec(raw.slice(i));
      if (tag) {
        i += tag[0].length - 1;
        continue;
      }
      out += '＜';
    } else if (ch === '>') out += '＞';
    else out += ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function paperAnswer(w: CrossrefWork, doi: string): ToolAnswer {
  const title = plainTitle(w.title?.[0] ?? '') || doi;
  const authors = w.author ?? [];
  const year = w.issued?.['date-parts']?.[0]?.[0];
  const journal = w['container-title']?.[0];
  const byline = authors.length > 3 ? `${authorName(authors[0]!)} and ${authors.length - 1} others` : authors.map(authorName).join(', ');
  const cited = authors.length > 20 ? [...authors.slice(0, 19).map(citeName), '…', citeName(authors.at(-1)!)] : authors.map(citeName);
  const names = cited.length > 1 ? `${cited.slice(0, -1).join(', ')}, & ${cited.at(-1)}` : (cited[0] ?? '');
  const where = [journal && `*${journal}*`, w.volume && `${w.volume}${w.issue ? `(${w.issue})` : ''}`, w.page].filter(Boolean).join(', ');
  const citation = `${names}${names ? ' ' : ''}(${year ?? 'n.d.'}). ${title}. ${where ? `${where}. ` : ''}https://doi.org/${doi}`;
  const rows = [
    byline && { label: authors.length > 1 ? 'Authors' : 'Author', value: byline },
    journal && { label: 'Published in', value: journal },
    year && { label: 'Year', value: String(year) },
    w.publisher && { label: 'Publisher', value: w.publisher },
    typeof w['is-referenced-by-count'] === 'number' && { label: 'Cited by', value: `${w['is-referenced-by-count'].toLocaleString('en')} (Crossref)` },
  ].filter((r): r is { label: string; value: string } => !!r);
  return {
    tool: 'books',
    markdown: [`**${title}**`, '', ...rows.map((r) => `- ${r.label}: ${r.value}`), '', 'Citation (APA style):', '', `> ${citation}`].join('\n'),
    card: { label: 'Paper · Crossref', lead: `DOI ${doi}`, headline: title, ...(byline && { sub: byline }), rows },
    sources: [{ title: `${title} — doi.org`, url: `https://doi.org/${doi}` }],
  };
}
