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
  const { body } = splitFrontMatter(deck);
  let n = 1;
  let fence = '';
  let comment = false;
  /** The line before was paragraph text that a `---` would underline. */
  let prevText = false;
  for (const line of body.split(/\r?\n/)) {
    if (comment) {
      if (line.includes('-->')) comment = false;
      prevText = false;
      continue;
    }
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const mark = f?.[1];
      if (f && mark && mark[0] === fence[0] && mark.length >= fence.length && !/\S/.test(line.slice(f[0].length))) fence = '';
      prevText = false;
      continue;
    }
    if (f?.[1]) {
      fence = f[1];
      prevText = false;
      continue;
    }
    const open = line.lastIndexOf('<!--');
    if (open >= 0 && !line.includes('-->', open + 4)) {
      comment = true;
      prevText = false;
      continue;
    }
    const rule = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
    if (rule && !(prevText && /^\s{0,3}-+\s*$/.test(line))) n++;
    prevText =
      !rule &&
      /\S/.test(line) &&
      !/^\s{0,3}(?:#{1,6}(?:\s|$)|>|[-*+]\s|\d{1,9}[.)]\s|<!--)/.test(line) &&
      !/^\s{4}/.test(line);
  }
  return n;
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

const OPEN = '<!--';

/** How many whole passes `stripComments` makes before it finishes the rest in one. */
const PASSES = 4;

/**
 * `md` without HTML comments, which in Marp are speaker notes or directives. Each pass removes
 * every comment, left to right; removing one can join the pieces of another
 * (`<!-<!---->-`), which the next pass catches. An unclosed comment runs to the end, as in HTML.
 * Text crafted to keep joining past a few passes goes to `peelComments`, so the work stays
 * proportional to the length of `md`, whatever it holds.
 */
export function stripComments(md: string): string {
  let s = md;
  for (let pass = 0; pass < PASSES && s.includes(OPEN); pass++) {
    s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  }
  return s.includes(OPEN) ? peelComments(s) : s;
}

/**
 * Removes comments in a single walk: after each removal it checks whether the last few
 * characters kept and the text ahead make a new `<!--`, and removes that one at once.
 */
function peelComments(md: string): string {
  const kept: string[] = [];
  let i = 0;
  for (;;) {
    let k = 0;
    if (kept.length) {
      const end = keptEnd(kept, 3);
      for (k = 3; k > 0; k--) {
        if (end.endsWith(OPEN.slice(0, k)) && md.startsWith(OPEN.slice(k), i)) break;
      }
    }
    if (k) {
      dropEnd(kept, k);
      i += OPEN.length - k;
    } else {
      const at = md.indexOf(OPEN, i);
      if (at < 0) {
        kept.push(md.slice(i));
        break;
      }
      // Only non-empty pieces, so `keptEnd` never looks back past three of them.
      if (at > i) kept.push(md.slice(i, at));
      i = at + OPEN.length;
    }
    const close = md.indexOf('-->', i);
    if (close < 0) break;
    i = close + 3;
  }
  return kept.join('');
}

/** The last `n` characters of the kept pieces. */
function keptEnd(kept: string[], n: number): string {
  let s = '';
  for (let j = kept.length - 1; j >= 0 && s.length < n; j--) {
    s = (kept[j] ?? '').slice(-(n - s.length)) + s;
  }
  return s;
}

/** Drops the last `n` characters of the kept pieces. */
function dropEnd(kept: string[], n: number): void {
  while (n > 0 && kept.length) {
    const last = kept.pop() as string;
    if (last.length > n) {
      kept.push(last.slice(0, last.length - n));
      n = 0;
    } else n -= last.length;
  }
}
