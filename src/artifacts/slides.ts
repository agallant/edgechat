/**
 * Slides are Marp Markdown: front matter with `marp: true`, slides split by `---`. The same file
 * opens in Marp's own tools. Everything here is pure; rendering lives in the lazy slide chunk.
 */

export const FRONT_MATTER = '---\nmarp: true\ntheme: default\npaginate: true\n---\n';

/** A new deck: a title slide and one to fill in. */
export function newSlidesContent(title: string): string {
  return `${FRONT_MATTER}\n<!-- _class: lead -->\n\n# ${oneLine(title) || 'Title'}\n\n---\n\n## First point\n\n- \n`;
}

/** Front matter, if the deck starts with it, and the rest. */
export function splitFrontMatter(md: string): { front: string; body: string } {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(md);
  return m ? { front: m[0], body: md.slice(m[0].length) } : { front: '', body: md };
}

/**
 * How many slides a deck has, without loading the renderer: one more than its slide breaks.
 * A break is a rule (`---`, `***`, `___`) on a line of its own, outside code blocks and HTML
 * comments, unless it's a `---` right under a line of paragraph text, which underlines a heading.
 * It follows Marpit for decks written the usual way; the slide screens prefer the renderer's
 * count once it has loaded.
 */
export function countSlides(deck: string): number {
  return splitSlides(deck).length;
}

/** Each slide's Markdown, split where `countSlides` counts a break. */
export function splitSlides(deck: string): string[] {
  return slideRanges(deck).map(([from, to]) => deck.slice(from, to));
}

/**
 * Where each slide's Markdown starts and ends in `deck` (the front matter and the break lines
 * between slides belong to none).
 */
export function slideRanges(deck: string): [number, number][] {
  const { front } = splitFrontMatter(deck);
  const ranges: [number, number][] = [];
  let start = front.length;
  let fence = '';
  let comment = false;
  /** The line before was paragraph text that a `---` would underline. */
  let prevText = false;
  let at = front.length;
  while (at <= deck.length) {
    const nl = deck.indexOf('\n', at);
    const end = nl < 0 ? deck.length : nl;
    const line = deck.slice(at, end).replace(/\r$/, '');
    const lineStart = at;
    at = end + 1;
    if (comment) {
      if (line.includes('-->')) comment = false;
      prevText = false;
    } else {
      const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) {
        const mark = f?.[1];
        if (f && mark && mark[0] === fence[0] && mark.length >= fence.length && !/\S/.test(line.slice(f[0].length))) fence = '';
        prevText = false;
      } else if (f?.[1]) {
        fence = f[1];
        prevText = false;
      } else {
        const open = line.lastIndexOf('<!--');
        if (open >= 0 && !line.includes('-->', open + 4)) {
          comment = true;
          prevText = false;
        } else {
          const rule = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
          if (rule && !(prevText && /^\s{0,3}-+\s*$/.test(line))) {
            // The slide ends before the break line and its line ending.
            ranges.push([start, Math.max(start, lineStart - 1)]);
            start = Math.min(deck.length, end + 1);
          }
          prevText =
            !rule &&
            /\S/.test(line) &&
            !/^\s{0,3}(?:#{1,6}(?:\s|$)|>|[-*+]\s|\d{1,9}[.)]\s|<!--)/.test(line) &&
            !/^\s{4}/.test(line);
        }
      }
    }
    if (nl < 0) break;
  }
  ranges.push([start, deck.length]);
  return ranges;
}

/** Which slide `offset` (a cursor position in `deck`) is on. */
export function slideIndexAt(deck: string, offset: number): number {
  // The last slide starting at or before it: a cursor on a break line is still on the slide above.
  let i = 0;
  slideRanges(deck).forEach(([from], n) => {
    if (from <= offset) i = n;
  });
  return i;
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

const OPEN = '<!--';

/**
 * `md` without HTML comments, which in Marp are speaker notes or directives. Each pass removes
 * every comment, left to right, and an unclosed one runs to the end, as in HTML. Removing one
 * can join the pieces of another (`<!-<!---->-`), so passes repeat until no `<!--` is left.
 * Real text needs one pass; anything still joined after it goes to `laterPasses`.
 */
export function stripComments(md: string): string {
  const s = md.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  return s.includes(OPEN) ? laterPasses(s) : s;
}

/**
 * The same passes as `stripComments`, with the same result, in work proportional to the
 * length of `md`. The text is a linked list of its characters. After a pass, a `<!--` can only
 * sit across a place where that pass joined two pieces, so the next pass looks only there,
 * left to right. Every character a pass walks over to find a comment's end is removed with it.
 */
function laterPasses(md: string): string {
  const n = md.length;
  const END = n;
  const next = new Int32Array(n + 1);
  const prev = new Int32Array(n + 1);
  const gone = new Uint8Array(n);
  for (let i = 0; i <= n; i++) {
    next[i] = i + 1;
    prev[i] = i - 1;
  }
  let head = 0;
  const step = (i: number): number => next[i] ?? END;
  const back = (i: number): number => prev[i] ?? -1;
  // Whether `text` starts at node `i`, following the list.
  const startsAt = (i: number, text: string): boolean => {
    for (let k = 0; k < text.length; k++, i = step(i)) {
      if (i < 0 || i >= END || md[i] !== text[k]) return false;
    }
    return true;
  };

  let openers: number[] = [];
  for (let at = md.indexOf(OPEN); at >= 0; at = md.indexOf(OPEN, at + 1)) openers.push(at);
  while (openers.length) {
    const joined: number[] = [];
    for (const open of openers) {
      if (gone[open] || !startsAt(open, OPEN)) continue;
      let i = open;
      for (let k = 0; k < OPEN.length; k++) i = step(i);
      let after = END;
      for (; i < END; i = step(i)) {
        if (startsAt(i, '-->')) {
          after = step(step(step(i)));
          break;
        }
      }
      const left = back(open);
      for (let x = open; x !== after; x = step(x)) gone[x] = 1;
      if (left >= 0) next[left] = after;
      else head = after;
      prev[after] = left;
      // A new `<!--` can start up to three characters before the join.
      let from = left;
      for (let k = 0; k < 2 && back(from) >= 0; k++) from = back(from);
      for (let x = from; x >= 0; x = step(x)) {
        if (startsAt(x, OPEN)) joined.push(x);
        if (x === left) break;
      }
    }
    joined.sort((a, b) => a - b);
    openers = joined.filter((x, k) => k === 0 || x !== joined[k - 1]);
  }

  // Runs of characters that stayed next to each other come out as slices.
  const kept: string[] = [];
  for (let x = head; x < END; ) {
    let y = x;
    while (step(y) === y + 1 && y + 1 < END) y++;
    kept.push(md.slice(x, y + 1));
    x = step(y);
  }
  return kept.join('');
}
