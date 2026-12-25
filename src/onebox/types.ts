export type ToolId =
  | 'calculator'
  | 'units'
  | 'datetime'
  | 'random'
  | 'numbers'
  | 'text'
  | 'stats'
  | 'money'
  | 'colors'
  | 'reference'
  | 'elements'
  | 'dev'
  | 'equations'
  | 'sky'
  | 'codes'
  | 'timer'
  | 'weather'
  | 'currency'
  | 'dictionary'
  | 'holidays'
  | 'facts'
  | 'quakes'
  | 'books'
  | 'crypto'
  | 'wikipedia'
  /** An offline collection (Kiwix) on the device. */
  | 'knowledge'
  | 'notes';

export interface Source {
  title: string;
  url: string;
}

/** A compact, structured card shown above (or instead of) prose. */
export interface Card {
  /** What answered, e.g. "Calculator" or "Weather · Open-Meteo". */
  label: string;
  /** Small line above the headline, e.g. the expression for a calculation. */
  lead?: string;
  headline: string;
  /** Small line below the headline. */
  sub?: string;
  rows?: { label: string; value: string }[];
  /** A closing line in small print, e.g. other places with the same name. */
  note?: string;
  /** A color sample (#rrggbb) shown beside the headline. */
  swatch?: string;
  /** With a swatch: a text color (#rrggbb) shown on it, for contrast checks. */
  swatchText?: string;
  /** A live countdown: when it ends (ms since 1970) and how long it was set for. */
  timer?: { endsAt: number; seconds: number };
  /** A stopwatch that counts up from this time; its pause and laps are kept on the device. */
  stopwatch?: { startedAt: number };
}

/** A tool that answered by itself; the model isn't involved. */
export interface ToolAnswer {
  tool: ToolId;
  /** The answer as Markdown. Also what the model sees in later turns. */
  markdown: string;
  card?: Card;
  sources?: Source[];
}

/** Retrieved text for the model to answer from. */
export interface RetrievedContext {
  tool: ToolId;
  /** What was searched, shown to the user. */
  query: string;
  passages: { title: string; text: string; url: string }[];
}

export class OfflineError extends Error {
  constructor(service: string) {
    super(`You're offline, and ${service} needs a connection.`);
  }
}
