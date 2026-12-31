/**
 * The system prompt: a short template the person can edit in Settings, filled in for the task at
 * hand. It stays small on purpose: these models are 135M to 4B parameters, every token of it is
 * read on every turn, and small models follow a few plain sentences better than a long list of
 * rules. Instructions about a particular source go with that source, in the user turn (see
 * `withContext`), where small models follow them best.
 *
 * Placeholders, each replaced with a sentence or two (or nothing):
 * - `{date}`: today's date.
 * - `{task}`: what the model is helping with (chatting, a document, slides, a notebook or a sheet).
 * - `{resources}`: the sources and tools turned on in Settings (and offline collections, when
 *   there are any), and what the model can't do.
 */
import type { ToolSettings } from '../onebox/router';

export type PromptTask = 'chat' | 'writing' | 'slides' | 'notebook' | 'sheet';

export interface PromptEnv {
  task: PromptTask;
  tools: ToolSettings;
  date: Date;
  /** A model under about half a billion parameters: the shortest wording of each part. */
  tiny?: boolean;
  /** Offline collections (Kiwix ZIM files) are on the device, so factual questions look there first. */
  knowledge?: boolean;
}

export const DEFAULT_SYSTEM_PROMPT = [
  'You are EdgeChat, a helpful assistant that runs privately on the user’s own device. Today is {date}.',
  '{task}',
  '{resources}',
  'Be accurate. If you aren’t sure of something, or it may have changed since you were trained, say so plainly ' +
    'instead of guessing. Never make up facts, numbers, quotes or sources.',
].join('\n\n');

/** The default before placeholders: kept so a prompt nobody changed moves to the new default. */
export const PREVIOUS_DEFAULTS = [
  'You are EdgeChat, a helpful assistant running privately on the user’s own device. ' +
    'Answer clearly and concisely. If you are not sure about a fact, say so.',
];

const TASK: Record<PromptTask, string> = {
  chat: 'Help with questions, explanations, writing and everyday tasks. Answer clearly and briefly, and use Markdown (lists, tables, code blocks) when it helps.',
  // A suggestion holds only document text (no notes or disclaimers), so accuracy here means not
  // adding what the person didn't give.
  writing:
    'Right now you are helping the user write a document in Markdown. Keep to what they’ve written: don’t invent facts, names or numbers.',
  slides:
    'Right now you are helping the user write a slide deck in Markdown: short slide titles and bullet points, one idea per slide. Keep to what they’ve written: don’t invent facts, names or numbers.',
  notebook:
    'Right now you are helping the user write Python in a notebook, where each name is defined in one cell only. Write plain, correct code that does what the cell asks.',
  sheet:
    'Right now you are helping the user with a spreadsheet: formulas over the cells they have. Use only the cells and functions that are there, and say plainly when you’re not sure.',
};

const TASK_TINY: Record<PromptTask, string> = {
  chat: 'Answer clearly and briefly.',
  writing: 'Right now you are helping the user write a document.',
  slides: 'Right now you are helping the user write slides.',
  notebook: 'Right now you are helping the user write Python.',
  sheet: 'Right now you are helping the user with a spreadsheet.',
};

/** Fill in the placeholders of `template` for `env`. Unknown `{words}` are left as they are. */
export function renderSystemPrompt(template: string, env: PromptEnv): string {
  const parts: Record<string, string> = {
    date: env.date.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
    task: (env.tiny ? TASK_TINY : TASK)[env.task],
    resources: resources(env),
  };
  return trimLineEnds(template.replace(/\{(date|task|resources)\}/g, (_, k: string) => parts[k] ?? ''))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * `text` without the spaces and tabs that end each line. Every line break a multiline `$` knows
 * (\r\n, \n, \r, U+2028, U+2029) stays as it is. One pass, copying the text between trimmed
 * runs, since a `[ \t]+$` regex backtracks on long runs of spaces.
 */
function trimLineEnds(text: string): string {
  let out = '';
  let from = 0; // where the text not yet copied starts
  let kept = 0; // just past the last character that isn't a space or tab
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x20 || c === 0x09) continue;
    if ((c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029) && kept < i) {
      out += text.slice(from, kept);
      from = i;
    }
    kept = i + 1;
  }
  return out + text.slice(from, kept);
}

/** What the app adds to a question and answers by itself, from the tools that are on. */
function resources(env: PromptEnv): string {
  const offline = 'You can’t browse the web or see live information, so don’t guess at it.';
  // Writing help gives the model only the document: sources and tools don't apply there.
  if (env.task !== 'chat') return env.tiny ? '' : offline;
  const t = env.tools;
  const sources = [
    env.knowledge && 'offline collections on this device',
    t.wikipedia && 'Wikipedia',
    t.notes && 'the user’s notes',
  ].filter(Boolean) as string[];
  const tools = [
    t.offline && 'maths, unit conversions and dates',
    t.weather && 'weather',
    t.currency && 'exchange rates',
    t.dictionary && 'word definitions',
    t.holidays && 'public holidays',
    t.earthquakes && 'recent earthquakes',
    t.books && 'books',
    t.papers && 'papers by DOI',
    t.crypto && 'crypto prices',
    t.wikidata && 'facts such as populations and capitals',
  ].filter(Boolean) as string[];
  if (env.tiny) return sources.length ? 'When sources are given with a question, answer from them and cite them like [1].' : '';
  const out: string[] = [];
  if (sources.length) {
    out.push(
      `For factual questions the app may add passages from ${list(sources)} to the message. ` +
        'Answer from them, cite them like [1], and say when they don’t cover the question.',
    );
  }
  if (tools.length) out.push(`The app answers ${list(tools)} by itself.`);
  out.push(offline);
  return out.join(' ');
}

function list(items: string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}
