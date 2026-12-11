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
 * How many slides a deck has: one more than its slide breaks. A break is a rule (`---`, `***`,
 * `___`) on a line of its own, after a blank line, outside code blocks. (A `---` right under a
 * line of text underlines a heading instead.)
 */
export function countSlides(deck: string): number {
  const { body } = splitFrontMatter(deck);
  let n = 1;
  let fence = '';
  let prevBlank = true;
  for (const line of body.split(/\r?\n/)) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const mark = f?.[1];
      if (f && mark && mark[0] === fence[0] && mark.length >= fence.length && !/\S/.test(line.slice(f[0].length))) fence = '';
    } else if (f?.[1]) {
      fence = f[1];
    } else if (prevBlank && /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      n++;
    }
    prevBlank = !line.trim();
  }
  return n;
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * `md` without HTML comments, which in Marp are speaker notes or directives. Runs until no
 * `<!--` is left, since removing one can join the pieces of another (`<!-<!---->-`); an
 * unclosed comment runs to the end, as in HTML.
 */
export function stripComments(md: string): string {
  let s = md;
  while (s.includes('<!--')) s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  return s;
}
