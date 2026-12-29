/**
 * Slide rendering with Marpit, loaded only when a deck is opened. Marpit reads the same Markdown
 * as Marp (directives, `---` between slides, comments as speaker notes) without Marp Core's math
 * and highlighting bundles. Raw HTML in a deck is shown as text, never run.
 *
 * The page's Content-Security-Policy allows no inline `<style>`, so a deck is drawn in a shadow
 * root and styled with constructed stylesheets, which the policy doesn't block and which keep
 * the deck's CSS and the app's apart.
 */
import { Marpit } from '@marp-team/marpit';
import MarkdownIt from 'markdown-it';
import type { Env, Token } from 'markdown-it';
import { bulletsAt } from '../../artifacts/slides';

/** Named "default" so a deck that says `theme: default` looks like this here and like Marp's own in Marp. */
const THEME = `
/* @theme default */
section {
  width: 1280px;
  height: 720px;
  box-sizing: border-box;
  padding: 64px 80px;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  font: 32px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: #1f2328;
  background: #fff;
  overflow: hidden;
  position: relative;
}
section h1, section h2, section h3 { color: #1e2a5a; line-height: 1.2; margin: 0 0 0.45em; }
section h1 { font-size: 1.9em; }
section h2 { font-size: 1.45em; }
section h3 { font-size: 1.15em; }
section p { margin: 0 0 0.6em; }
section ul, section ol { margin: 0 0 0.6em; padding-left: 1.2em; }
section li { margin: 0.2em 0; }
section a { color: #4f46e5; }
section code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85em; background: #eef0f4; padding: 0 0.2em; border-radius: 4px; }
section pre { background: #0f172a; color: #e2e8f0; padding: 0.6em 0.8em; border-radius: 10px; font-size: 0.7em; line-height: 1.4; overflow: hidden; }
section pre code { background: none; padding: 0; color: inherit; font-size: 1em; }
section table { border-collapse: collapse; font-size: 0.8em; }
section th, section td { border: 1px solid #d0d7de; padding: 0.25em 0.6em; text-align: left; }
section th { background: #f4f5f7; }
section img { max-width: 100%; max-height: 520px; }
section blockquote { margin: 0 0 0.6em; padding-left: 0.8em; border-left: 6px solid #c7cdf8; color: #4b5563; }
section.lead { justify-content: center; text-align: center; }
section.lead h1 { font-size: 2.3em; }
section.invert { color: #f3f4f6; background: #111827; }
section.invert h1, section.invert h2, section.invert h3 { color: #c7d2fe; }
section.invert code { background: #1f2937; }
section[data-marpit-pagination]::after {
  content: attr(data-marpit-pagination);
  position: absolute;
  right: 40px;
  bottom: 24px;
  font-size: 20px;
  color: #8b93a1;
}
`;

let marpit: Marpit | null = null;

/** The Marpit the app renders decks with. The PowerPoint export reads decks with it too, so both agree on slides and notes. */
export function engine(): Marpit {
  if (marpit) return marpit;
  marpit = new Marpit({ inlineSVG: true, markdown: new MarkdownIt({ html: false, breaks: false, linkify: false }) });
  marpit.themeSet.default = marpit.themeSet.add(THEME);
  return marpit;
}

/** Marpit's parse of `md`: its slides and their blocks, each with the lines it came from. */
function parse(md: string, env: Env = {}): Token[] {
  return (engine().markdown as InstanceType<typeof MarkdownIt>).parse(md, env);
}

/** Where each line of `md` starts, and one past its end. */
function lineStarts(md: string): number[] {
  const starts = [0];
  for (let i = md.indexOf('\n'); i >= 0; i = md.indexOf('\n', i + 1)) starts.push(i + 1);
  starts.push(md.length + 1);
  return starts;
}

/**
 * Where each slide's Markdown starts and ends in `deck`, as the renderer splits it: the same
 * shape as `slideRanges` (the front matter and break lines belong to no slide), but exact, since
 * it reads Marpit's own parse. Writing help uses these; `slideRanges` is the estimate for before
 * the renderer loads.
 */
export function renderedSlideRanges(deck: string): [number, number][] {
  const tokens = parse(deck);
  const lines = lineStarts(deck);
  const at = (line: number) => Math.min(deck.length, lines[line] ?? deck.length);
  /** Each slide after the first: the line it starts on, and whether that line is a break. */
  const starts: { line: number; isBreak: boolean }[] = [];
  let first = true;
  tokens.forEach((t, i) => {
    if (t.type !== 'marpit_slide_open' || !t.map) return;
    if (first) {
      first = false;
      return;
    }
    const line = t.map[0];
    // A slide a heading starts (headingDivider) opens on that heading; one a rule starts opens on the rule.
    let heading: Token | undefined;
    for (let n = i + 1; n < tokens.length && !heading; n++) {
      const type = tokens[n]?.type;
      if (type === 'heading_open' || type === 'marpit_slide_close') heading = tokens[n];
    }
    starts.push({ line, isBreak: !(heading?.type === 'heading_open' && heading.map?.[0] === line) });
  });
  const ranges: [number, number][] = [];
  // The first slide starts after the front matter, where the renderer ends it.
  const front = tokens.find((t) => t.type === 'front_matter')?.map;
  let start = front ? at(front[1]) : 0;
  for (const { line, isBreak } of starts) {
    const lineAt = at(line);
    ranges.push([start, Math.max(start, lineAt - 1)]);
    start = isBreak ? at(line + 1) : lineAt;
  }
  ranges.push([start, deck.length]);
  return ranges;
}

/**
 * Where the paragraph or heading the cursor at `offset` is in ends, as the renderer reads it: the
 * end of its last line, so new lines after it leave it whole (a setext heading keeps its underline,
 * a paragraph its later lines). Undefined when the cursor isn't in one.
 */
export function blockEndAt(deck: string, offset: number): number | undefined {
  const lines = lineStarts(deck);
  let line = 0;
  while ((lines[line + 1] ?? Infinity) <= offset) line++;
  let end: number | undefined;
  for (const t of parse(deck)) {
    if ((t.type !== 'paragraph_open' && t.type !== 'heading_open') || !t.map) continue;
    // The innermost block on the line comes last.
    if (t.map[0] <= line && line < t.map[1]) end = Math.min(deck.length, (lines[t.map[1]] ?? deck.length + 1) - 1);
  }
  return end;
}

/**
 * Where each code block (fenced or indented) is in `deck`, as the renderer reads it: from the
 * start of its first line to the end of its last, and whether a fence there closes it. A fence is
 * closed when its lines are its opener, its content and one more, the closer: that holds in a
 * quote or list too, where the lines carry the container's markers.
 */
export function codeRegions(deck: string): { from: number; to: number; closed: boolean; text: number }[] {
  const lines = lineStarts(deck);
  const at = (line: number) => Math.min(deck.length, lines[line] ?? deck.length);
  const regions: { from: number; to: number; closed: boolean; text: number }[] = [];
  /** How many quotes and lists the current token is in. */
  let containers = 0;
  for (const t of parse(deck)) {
    if (/^(?:blockquote|bullet_list|ordered_list)_open$/.test(t.type)) containers++;
    if (/^(?:blockquote|bullet_list|ordered_list)_close$/.test(t.type)) containers--;
    if ((t.type !== 'fence' && t.type !== 'code_block') || !t.map) continue;
    const [first, end] = t.map;
    // Each content line ends in a line break, except a last one at the end of the deck.
    const breaks = (t.content.match(/\n/g) ?? []).length;
    const contentLines = t.content === '' || t.content.endsWith('\n') ? breaks : breaks + 1;
    const closed = t.type === 'fence' && end - first === contentLines + 2;
    // The end of its last line, before that line's break.
    let to = Math.max(at(first), Math.min(deck.length, (lines[end] ?? deck.length + 1) - 1));
    // Where its text ends, before spaces after a closing fence.
    const text = at(first) + deck.slice(at(first), to).trimEnd().length;
    // An open fence runs to the end of the deck when nothing but blank lines follows it, unless it
    // is in a quote or list, which a blank line ends.
    if (t.type === 'fence' && !closed && containers === 0 && !/\S/.test(deck.slice(to))) to = deck.length;
    regions.push({ from: at(first), to, closed, text });
  }
  return regions;
}

/**
 * Whether writing help would edit code for a cursor or selection from `start` to `end`: a cursor
 * anywhere on a code block's lines (new bullets go after its line), short of the end of a closing
 * fence, or a selection that reaches into a code block without taking all of it.
 */
export function touchesRenderedCode(deck: string, start: number, end = start): boolean {
  return codeRegions(deck).some(({ from, to, closed, text }) => {
    if (start === end) return from <= start && (closed ? start < to : start <= to);
    const overlaps = start < to + (closed ? 0 : 1) && end > from;
    return overlaps && !(start <= from && end >= text);
  });
}

/** A token as the reader sees it: everything but where it is in the source. */
function signature(t: Token): string {
  // Inline children with their attributes, so a link that now points elsewhere counts.
  const children = (t.children ?? []).map((c) => [c.type, c.tag, c.attrs, c.content]);
  return JSON.stringify([t.type, t.tag, t.hidden, t.attrs, t.info, t.content, children]);
}

/** Where the token opened at `i` closes: the next token back at its nesting level. */
function closing(tokens: Token[], i: number): number {
  let depth = 0;
  for (let n = i; n < tokens.length; n++) {
    depth += tokens[n]?.nesting ?? 0;
    if (depth === 0) return n;
  }
  return tokens.length - 1;
}

/** The list items of `tokens` that sit in a list at the top: each item's tokens, as signatures. */
function topItems(tokens: Token[]): string[][] {
  const items: string[][] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t?.type !== 'list_item_open') continue;
    const end = closing(tokens, i);
    items.push(tokens.slice(i, end + 1).map(signature));
    i = end;
  }
  return items;
}

/**
 * Whether `after` is `before` with only the bullets in `insert` added: every token of the deck as
 * the renderer reads it (slides and their directives, lists and their numbering, paragraphs,
 * headings and code) is unchanged and in order, and what's new is whole list items, the same ones
 * `insert` makes by itself, perhaps in a list of their own.
 */
export function onlyAddsBullets(
  before: string,
  after: string,
  insert: string,
  /** The line of an empty bullet in `before` that the new bullets replace. */
  replaces?: number,
): boolean {
  const wanted = bulletItems(insert);
  return wanted !== null && addsOnly(parse(before), after, wanted, replaces);
}

/**
 * The list items `insert` makes on its own, as signatures, or null if it isn't only bullets: one
 * list and nothing else (no heading, rule or directive), no link references (which could change
 * where links point) and no empty bullet at any depth.
 */
function bulletItems(insert: string): string[][] | null {
  const env: Env = {};
  const fresh = parse(insert, env);
  if (Object.keys(env.references ?? {}).length) return null;
  const slides = fresh.filter((t) => t.type === 'marpit_slide_open');
  const slide = slides[0];
  if (slides.length !== 1 || !slide) return null;
  const list = fresh.filter((t) => t.level === slide.level + 1);
  if (list.length !== 2 || !/^(?:bullet|ordered)_list_open$/.test(list[0]?.type ?? '')) return null;
  if (fresh.some((t, i) => t.type === 'list_item_open' && fresh[i + 1]?.type === 'list_item_close')) return null;
  const wanted = topItems(fresh.slice(fresh.indexOf(list[0] as Token) + 1, fresh.indexOf(list[1] as Token)));
  return wanted.length ? wanted : null;
}

/** Whether `after` is the deck parsed as `old` with only the items `wanted` added (see onlyAddsBullets). */
function addsOnly(old: Token[], after: string, wanted: string[][], replaces?: number): boolean {
  const empty = old.findIndex((t, i) => t.type === 'list_item_open' && t.map?.[0] === replaces && old[i + 1]?.type === 'list_item_close');
  if (replaces !== undefined && empty < 0) return false;
  // The empty bullet comes out, and the new items must fill its place (`slot`) in its list, which
  // keeps its spacing.
  const was = (empty < 0 ? old : [...old.slice(0, empty), ...old.slice(empty + 2)]).map(signature);
  const slot = empty < 0 ? -1 : empty;
  const now = parse(after);
  const added: string[][] = [];
  let filled = 0;
  let n = 0;
  for (let i = 0; i < now.length; i++) {
    const t = now[i] as Token;
    const inSlot = n === slot && filled < wanted.length && t.type === 'list_item_open';
    if (!inSlot && signature(t) === was[n]) {
      n++;
      continue;
    }
    // Skip what was added: a whole item, or a whole list of them.
    const end = closing(now, i);
    if (t.type === 'list_item_open') added.push(now.slice(i, end + 1).map(signature));
    else if (/^(?:bullet|ordered)_list_open$/.test(t.type)) added.push(...topItems(now.slice(i + 1, end)));
    else return false;
    if (inSlot) filled++;
    i = end;
  }
  if (slot >= 0 && filled !== wanted.length) return false;
  // Items match apart from their list's tightness, which the list they joined decides.
  const loose = (item: string[]) => item.map((x) => x.replace(/^\["paragraph_(open|close)","p",(?:true|false)/, '["paragraph_$1","p",_'));
  return n === was.length && JSON.stringify(added.map(loose)) === JSON.stringify(wanted.map(loose));
}

/**
 * Where to put new bullets for a cursor at `at` on the slide ending at `slideEnd`, and what to put
 * there: after the paragraph or heading the cursor is in (or on its blank line), else at the end
 * of the slide, in a list that ends it or after it; the first place that leaves everything else on the slide as it was. Null if none.
 */
export function placeBullets(deck: string, at: number, slideEnd: number, insert: string): { from: number; to: number; text: string } | null {
  const first = bulletsAt(deck, at, slideEnd, blockEndAt(deck, at));
  const lineStart = deck.lastIndexOf('\n', at - 1) + 1;
  const lineEnd = deck.indexOf('\n', at);
  const blank = !/\S/.test(deck.slice(lineStart, lineEnd < 0 ? deck.length : lineEnd));
  const contentEnd = deck.slice(0, slideEnd).trimEnd().length;
  const candidates = [
    { from: first.from, to: first.to, text: first.newLine ? `\n${insert}` : insert },
    // A blank line stays, so the bullets don't run into what follows it.
    ...(blank ? [{ from: lineStart, to: lineStart, text: `${insert}\n` }] : []),
    // At the end of the slide: in a list that ends it, or after the last block.
    { from: contentEnd, to: contentEnd, text: `\n${insert}` },
    { from: contentEnd, to: contentEnd, text: `\n\n${insert}` },
  ];
  // The suggestion and the deck are read once; each place then needs only its own result read.
  const wanted = bulletItems(insert);
  if (!wanted) return null;
  const old = parse(deck);
  // A place that replaces an empty bullet puts the new bullets where it was.
  const lineOf = (at: number) => (deck.slice(0, at).match(/\n/g) ?? []).length;
  return (
    candidates.find((c) => addsOnly(old, deck.slice(0, c.from) + c.text + deck.slice(c.to), wanted, c.from < c.to ? lineOf(c.from) : undefined)) ??
    null
  );
}

export interface RenderedDeck {
  html: string;
  css: string;
  /** Speaker notes for each slide: the comments that aren't directives. */
  notes: string[];
}

export function renderDeck(markdown: string): RenderedDeck {
  const { html, css, comments } = engine().render(markdown);
  return { html, css, notes: comments.map((c) => c.join('\n\n')) };
}

/** Layout of a deck in the app: slides stacked, or one at a time when presenting. */
const HOST_CSS = `
:host { display: block; }
.marpit { display: flex; flex-direction: column; gap: 16px; }
.marpit > svg { display: block; width: 100%; height: auto; border-radius: 6px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25); }
:host(.present) { height: 100%; }
:host(.present) .marpit { height: 100%; }
/* The slide fills the space above the controls; its viewBox keeps the shape, letterboxed. */
:host(.present) .marpit > svg { width: 100%; height: 100%; border-radius: 0; box-shadow: none; }
`;

function sheet(css: string): CSSStyleSheet | null {
  try {
    const s = new CSSStyleSheet();
    s.replaceSync(css);
    return s;
  } catch {
    return null;
  }
}

/** Fallback for browsers without constructable stylesheets: rules added one by one (also allowed by CSP). */
function styleByRules(root: ShadowRoot, css: string): void {
  const el = document.createElement('style');
  root.prepend(el);
  const target = el.sheet;
  if (!target) return;
  const probe = document.implementation.createHTMLDocument('');
  const parsed = probe.createElement('style');
  parsed.textContent = css;
  probe.head.append(parsed);
  for (const rule of parsed.sheet?.cssRules ?? []) {
    try {
      target.insertRule(rule.cssText, target.cssRules.length);
    } catch {
      // A rule this browser can't parse is skipped.
    }
  }
}

/** Draw a rendered deck into `host`. Returns the slides' SVG elements, in order. */
export function mountDeck(host: HTMLElement, deck: RenderedDeck): SVGSVGElement[] {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const css = `${HOST_CSS}\n${deck.css}`;
  const s = 'adoptedStyleSheets' in root ? sheet(css) : null;
  // The HTML comes from Marpit with raw HTML turned off, so it holds no scripts or handlers.
  // Marpit puts some directives (colors, backgrounds, pagination) in style attributes, which the
  // page's policy won't apply from HTML; they're moved over through the CSSOM, which it allows.
  const parsed = new DOMParser().parseFromString(`<body>${deck.html}</body>`, 'text/html');
  const styled: [Element, string][] = [];
  for (const el of parsed.body.querySelectorAll('[style]')) {
    styled.push([el, el.getAttribute('style') ?? '']);
    el.removeAttribute('style');
  }
  root.replaceChildren(...[...parsed.body.childNodes].map((n) => document.importNode(n, true)));
  // importNode copies, so find each element again by its position among the styled ones.
  const marks = styled.map(([el]) => path(parsed.body, el));
  marks.forEach((p, i) => {
    const el = follow(root, p);
    if (el instanceof HTMLElement || el instanceof SVGElement) el.style.cssText = styled[i]?.[1] ?? '';
  });
  if (s) root.adoptedStyleSheets = [s];
  else styleByRules(root, css);
  return [...root.querySelectorAll<SVGSVGElement>('.marpit > svg')];
}

/** Child indexes from `root` down to `el`. */
function path(root: Node, el: Node): number[] {
  const out: number[] = [];
  for (let n: Node | null = el; n && n !== root; n = n.parentNode) {
    const parent: Node | null = n.parentNode;
    if (!parent) break;
    out.unshift([...parent.childNodes].indexOf(n as ChildNode));
  }
  return out;
}

function follow(root: Node, p: number[]): Node | null {
  let n: Node | null = root;
  for (const i of p) n = n?.childNodes[i] ?? null;
  return n;
}

/** Links in a deck open in a new tab, and only web links. */
export function guardLinks(host: HTMLElement): () => void {
  const click = (e: Event) => {
    const a = e.composedPath().find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement);
    if (!a) return;
    e.preventDefault();
    if (/^https?:/i.test(a.getAttribute('href') ?? '')) window.open(a.href, '_blank', 'noopener,noreferrer');
  };
  host.addEventListener('click', click);
  return () => host.removeEventListener('click', click);
}

/** A standalone web page of the deck: one slide per screen, one per page when printed. */
export function deckPage(title: string, deck: RenderedDeck, escape: (s: string) => string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'">
<meta name="generator" content="EdgeChat (Marp Markdown)">
<title>${escape(title)}</title>
<style>
html, body { margin: 0; background: #2b2b2b; }
.marpit { display: flex; flex-direction: column; align-items: center; gap: 24px; padding: 24px 0; }
.marpit > svg { display: block; width: min(96vw, calc(96vh * 16 / 9)); height: auto; box-shadow: 0 2px 12px rgba(0,0,0,0.5); }
@page { size: 1280px 720px; margin: 0; }
@media print {
  html, body { background: #fff; }
  .marpit { display: block; padding: 0; }
  .marpit > svg { width: 100%; height: 100vh; box-shadow: none; break-after: page; }
}
${deck.css}
</style>
</head>
<body>
${deck.html}
</body>
</html>
`;
}

/** Print the deck, one slide per page; "Save as PDF" in the print dialog makes the PDF. */
export function printDeck(title: string, deck: RenderedDeck): void {
  document.querySelector('.print-doc')?.remove();
  const host = document.createElement('div');
  host.className = 'print-doc print-deck';
  document.body.append(host);
  mountDeck(host, deck);
  const page = sheet(`@page { size: 1280px 720px; margin: 0; }
    @media print { body.printing .print-deck { display: block; } }`);
  const pageSheets = page ? [page] : [];
  const extra = host.shadowRoot && sheet('@media print { .marpit { display: block; } .marpit > svg { width: 100%; height: 100vh; box-shadow: none; border-radius: 0; break-after: page; } }');
  if (host.shadowRoot && extra) host.shadowRoot.adoptedStyleSheets = [...host.shadowRoot.adoptedStyleSheets, extra];
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, ...pageSheets];
  document.body.classList.add('printing');
  const before = document.title;
  document.title = title;
  const done = () => {
    window.removeEventListener('afterprint', done);
    document.body.classList.remove('printing');
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => !pageSheets.includes(s));
    document.title = before;
    host.remove();
  };
  window.addEventListener('afterprint', done);
  window.print();
}
