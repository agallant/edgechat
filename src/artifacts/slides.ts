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
 * It follows Marpit for decks written the usual way, but it is an estimate: it doesn't follow
 * code fences opened behind quote or list markers, for one. The slide screens prefer the
 * renderer's count once it has loaded, and writing help uses the renderer's slides
 * (`renderedSlideRanges`).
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
  const { front, body } = splitFrontMatter(deck);
  const divides = headingDivider(front, body);
  const ranges: [number, number][] = [];
  let start = front.length;
  let fence = '';
  let comment = false;
  /** The line before was paragraph text that a `---` would underline. */
  let prevText = false;
  /**
   * The deck shows something before this line, and before the line before it. As in Marpit, a
   * heading divides wherever anything (a break included) comes before it, even an empty slide.
   */
  let content = false;
  let contentBeforePrev = false;
  let prevStart = front.length;
  /**
   * Where the content of each open list item starts (its column), innermost last. A rule
   * indented to an item's content belongs to the item, so it divides no slide (Marpit only
   * divides at top-level rules).
   */
  const items: number[] = [];
  let prevBlank = true;
  /** How many blockquotes the previous text line was in: an underline must be in as many. */
  let prevQuotes = 0;
  /** A break before a heading: the slide ends at `at`, before the heading's first line. */
  const divide = (at: number) => {
    ranges.push([start, Math.max(start, at - 1)]);
    start = at;
  };
  let at = front.length;
  while (at <= deck.length) {
    const nl = deck.indexOf('\n', at);
    const end = nl < 0 ? deck.length : nl;
    const line = deck.slice(at, end).replace(/\r$/, '');
    const lineStart = at;
    at = end + 1;
    const hadContent = content;
    if (comment) {
      if (line.includes('-->')) comment = false;
      prevText = false;
    } else {
      const f = fenceAt(line);
      if (fence) {
        const mark = f?.[1];
        if (f && mark && mark[0] === fence[0] && mark.length >= fence.length && !/\S/.test(line.slice(f[0].length))) fence = '';
        prevText = false;
      } else if (f?.[1]) {
        fence = f[1];
        prevText = false;
        content = true;
      } else {
        const open = line.lastIndexOf('<!--');
        if (open >= 0 && !line.includes('-->', open + 4)) {
          comment = true;
          prevText = false;
        } else {
          const blank = !/\S/.test(line);
          const indent = (/^[ \t]*/.exec(line)?.[0] ?? '').replace(/\t/g, '    ').length;
          const ruleShape = /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line);
          // A list item, empty ones too (but a lone `-` under text underlines it).
          const item =
            ruleShape || (prevText && /^\s*-+\s*$/.test(line)) ? null : /^([ \t]*)([-*+]|\d{1,9}[.)])(?:([ \t]+)\S|[ \t]*$)/.exec(line);
          // Leaving an item: a line less indented than its content, after a gap or when it is a
          // block that can't continue a paragraph (a rule, heading or new item).
          // A heading underline (setext) can't be less indented than the item its text is in: under
          // a lazy continuation line, `---` is a rule.
          const underlineFits = !items.length || indent >= (items.at(-1) ?? 0);
          if (!blank) {
            const breaksOut = prevBlank || ruleShape || item !== null || /^\s*(?:#{1,6}(?:\s|$)|>)/.test(line);
            while (items.length && indent < (items.at(-1) ?? 0) && breaksOut) items.pop();
          }
          const nested = items.length > 0;
          const rule = !nested && indent <= 3 && ruleShape;
          // The line's content inside the list item it's in and behind any blockquote or list
          // markers on it: Marpit's headingDivider divides at headings there too. Indented four
          // columns past where it could start, it is code.
          const expanded = line.replace(/^[ \t]*/, (ws) => ws.replace(/\t/g, '    '));
          let inner = ruleShape ? line : expanded.slice(Math.min(indent, items.at(-1) ?? 0));
          let quotes = 0;
          let markers = 0;
          for (let m; !ruleShape && (m = /^[ \t]{0,3}(?:(>)[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]{1,4}(?=\S))/.exec(inner)); ) {
            if (m[1]) quotes++;
            else markers++;
            inner = inner.slice(m[0].length);
          }
          const underline: string | undefined =
            prevText && underlineFits && !markers && quotes === prevQuotes ? /^[ \t]{0,3}(=+|-+)[ \t]*$/.exec(inner)?.[1] : undefined;
          const atx = ruleShape ? undefined : /^[ \t]{0,3}(#{1,6})(?:[ \t]|$)/.exec(inner)?.[1];
          if (item) {
            const gap = (item[3] ?? ' ').replace(/\t/g, '    ').length;
            items.push(indent + (item[2] ?? '-').length + (gap > 4 ? 1 : gap));
          }
          if (rule && !(underline && underline[0] === '-')) {
            // The slide ends before the break line and its line ending.
            ranges.push([start, Math.max(start, lineStart - 1)]);
            start = Math.min(deck.length, end + 1);
          } else if (underline && divides(underline[0] === '=' ? 1 : 2) && contentBeforePrev) {
            divide(prevStart);
            content = true;
          } else if (atx && divides(atx.length) && hadContent) {
            divide(lineStart);
          }
          if (/\S/.test(line) && !line.trimStart().startsWith('<!--')) content = true;
          prevBlank = blank;
          // A rule behind a quote marker ("> ---") isn't text either, so a rule under it is no underline.
          prevText =
            !ruleShape &&
            !underline &&
            !atx &&
            /\S/.test(inner) &&
            !/^(?:[ \t]{4}|[ \t]{0,3}<!--)/.test(inner) &&
            !/^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(inner);
          prevQuotes = quotes;
        }
      }
    }
    contentBeforePrev = hadContent;
    prevStart = lineStart;
    if (nl < 0) break;
  }
  ranges.push([start, deck.length]);
  return ranges;
}

/**
 * A code fence's marker on `line`, if it has one. A backtick fence's info string can't hold a
 * backtick, so such a line is text (CommonMark).
 */
function fenceAt(line: string): RegExpExecArray | null {
  const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  return f && f[1]?.[0] === '`' && line.slice(f[0].length).includes('`') ? null : f;
}

/**
 * The text of each closed HTML comment in `md` outside fenced code, where Marp reads directives,
 * found in one pass: an unclosed one ends the search.
 */
function comments(md: string): string[] {
  const found: string[] = [];
  let fence = '';
  let open: string[] | null = null;
  for (const line of md.split('\n')) {
    let rest = line;
    if (open) {
      const close = rest.indexOf('-->');
      if (close < 0) {
        open.push(rest);
        continue;
      }
      open.push(rest.slice(0, close));
      found.push(open.join('\n'));
      open = null;
      rest = rest.slice(close + 3);
    } else {
      const f = fenceAt(rest);
      const mark = f?.[1];
      if (fence) {
        if (mark && mark[0] === fence[0] && mark.length >= fence.length && !/\S/.test(rest.slice(f[0].length))) fence = '';
        continue;
      }
      if (mark) {
        fence = mark;
        continue;
      }
    }
    for (let at = rest.indexOf('<!--'); at >= 0; at = rest.indexOf('<!--')) {
      const close = rest.indexOf('-->', at + 4);
      if (close < 0) {
        open = [rest.slice(at + 4)];
        break;
      }
      found.push(rest.slice(at + 4, close));
      rest = rest.slice(close + 3);
    }
  }
  return found;
}

/**
 * Which heading levels start a new slide, from Marp's `headingDivider` directive in the front
 * matter or a comment: a number means that level and above, a list means those levels.
 */
function headingDivider(front: string, body: string): (level: number) => boolean {
  const found = [
    /^headingDivider:[ \t]*([^\n#]*)/m.exec(front)?.[1],
    ...comments(body).map((c) => /(?:^|\s)headingDivider:[ \t]*([^\n]*?)\s*$/m.exec(c)?.[1]),
  ].filter((v): v is string => v !== undefined);
  const value = found.at(-1)?.trim();
  if (!value) return () => false;
  const list = /^\[([\d\s,]*)\]$/.exec(value);
  if (list) {
    const levels = new Set((list[1] ?? '').split(',').map((n) => Number(n.trim())));
    return (level) => levels.has(level);
  }
  const n = Number(value);
  return Number.isInteger(n) ? (level) => level <= n : () => false;
}

/** Which slide `offset` (a cursor position in `deck`) is on. */
export function slideIndexAt(deck: string, offset: number, ranges = slideRanges(deck)): number {
  // The last slide starting at or before it: a cursor on a break line is still on the slide above.
  let i = 0;
  ranges.forEach(([from], n) => {
    if (from <= offset) i = n;
  });
  return i;
}

/**
 * Where new bullet points go for a cursor at `at`: in place of an empty line or empty bullet
 * (`- `) it is on, else on a new line after its line. A heading's underline (setext) stays right
 * under its text, so after a heading's text they go after the underline, if it's still on the
 * slide, which ends at `slideEnd`.
 */
export function bulletsAt(
  text: string,
  at: number,
  slideEnd = text.length,
  /** Where the renderer ends the block the cursor is in, when it has loaded; it then decides. */
  blockEnd?: number,
): { from: number; to: number; newLine: boolean } {
  const lineEnd = (i: number) => {
    const end = text.indexOf('\n', i);
    return end < 0 ? text.length : end;
  };
  const start = text.lastIndexOf('\n', at - 1) + 1;
  let end = lineEnd(at);
  const line = text.slice(start, end);
  if (/^\s*(?:[-*+]\s*)?$/.test(line)) return { from: start, to: end, newLine: false };
  if (blockEnd !== undefined && blockEnd >= end && blockEnd <= slideEnd) return { from: blockEnd, to: blockEnd, newLine: true };
  // In a blockquote, the underline must be in the same quote as its text ("> Title\n> ---").
  const quoteOf = (l: string) => /^(?:[ \t]{0,3}>[ \t]?)*/.exec(l)?.[0] ?? '';
  const quote = quoteOf(line);
  const inner = line.slice(quote.length);
  if (end < slideEnd && !/^\s{0,3}(?:#{1,6}(?:\s|$)|[-*+]\s|\d{1,9}[.)]\s|`{3}|~{3})/.test(inner) && !/^\s{4}/.test(inner) && /\S/.test(inner)) {
    const next = lineEnd(end + 1);
    const under = text.slice(end + 1, next);
    const underQuote = quoteOf(under);
    // Only an underline that is part of this slide; a break after it starts the next slide.
    const same = underQuote.replace(/\s/g, '') === quote.replace(/\s/g, '');
    if (next <= slideEnd && same && /^\s{0,3}(?:=+|-+)\s*$/.test(under.slice(underQuote.length))) end = next;
  }
  return { from: end, to: end, newLine: true };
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
