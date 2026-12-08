import { getJSON, NotFoundError } from './net';
import type { ToolAnswer } from './types';

/** Word definitions from the Free Dictionary API (Wiktionary data, free, no key). */

export function detectDefine(message: string): string | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/[’"“”]/g, "'");
  const m =
    /^(?:define|definition of|meaning of|what(?:'s| is) the (?:meaning|definition) of|dictionary) '?([a-z][a-z' -]{0,40}?)'?$/.exec(s) ??
    /^what does (?:the word )?'?([a-z][a-z' -]{0,40}?)'? mean$/.exec(s);
  const word = m?.[1]?.trim();
  if (!word || word.split(/\s+/).length > 3) return null;
  return word;
}

interface Entry {
  word: string;
  phonetic?: string;
  meanings: { partOfSpeech: string; definitions: { definition: string; example?: string }[] }[];
  sourceUrls?: string[];
}

export async function getDefinition(word: string): Promise<ToolAnswer> {
  let entries: Entry[];
  try {
    entries = await getJSON<Entry[]>(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
      'the dictionary',
    );
  } catch (err) {
    if (err instanceof NotFoundError) {
      return { tool: 'dictionary', markdown: `I couldn't find "${word}" in the dictionary. Check the spelling?` };
    }
    throw err;
  }
  const entry = entries[0];
  if (!entry) return { tool: 'dictionary', markdown: `No definition found for "${word}".` };
  const rows = entry.meanings.slice(0, 3).flatMap((m) =>
    m.definitions.slice(0, 2).map((d) => ({ label: m.partOfSpeech, value: d.definition + (d.example ? ` — “${d.example}”` : '') })),
  );
  const markdown = [
    `**${entry.word}**${entry.phonetic ? ` ${entry.phonetic}` : ''}`,
    '',
    ...rows.map((r, i) => `${i + 1}. *${r.label}*: ${r.value}`),
  ].join('\n');
  return {
    tool: 'dictionary',
    markdown,
    card: { label: 'Dictionary', headline: entry.word, sub: entry.phonetic, rows },
    sources: [{ title: 'Wiktionary via Free Dictionary API', url: entry.sourceUrls?.[0] ?? 'https://dictionaryapi.dev/' }],
  };
}
