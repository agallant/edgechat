/**
 * Plain text from an article's HTML, for the model to read: its paragraphs in order, without
 * markup, styles, scripts or reference marks, up to `maxChars`. Regular expressions rather than
 * a DOM parser, so it also runs in a worker (which has no DOMParser) and never runs or fetches
 * anything in the page.
 */
export function articleText(html: string, maxChars = 4000): string {
  // In one pass in document order, so text inside one (a `</style>` in a script, a `<script>` in
  // a CSS string) can't start or end another.
  let body = withoutElements(html, 'script|style|noscript|template', ' ');
  // Reference marks ([1], [a], [citation needed]) and their notes.
  body = withoutElements(body, 'sup', '');
  // Infoboxes, navigation boxes and other tables aren't prose.
  const prose = withoutTables(body);
  const paragraphs: string[] = [];
  let used = 0;
  for (const p of elements(prose, 'p')) {
    const text = plain(prose.slice(p.inner, p.innerEnd));
    if (text.length < 2) continue;
    paragraphs.push(text);
    used += text.length + 2;
    if (used >= maxChars) break;
  }
  // Pages that aren't made of paragraphs (some non-Wikipedia collections): all of the text.
  const text = paragraphs.length ? paragraphs.join('\n\n') : plain(withoutElements(prose, 'head', ' '));
  return clipText(text, maxChars);
}

interface Span {
  start: number;
  /** Where the element's content starts and ends. */
  inner: number;
  innerEnd: number;
  end: number;
}

/**
 * Each `<name …>…</name>` in `html`, in order, each ending at the first closing tag of its own
 * kind after it opens; `names` may list several kinds (`script|style`). HTML comments are
 * passed over whole, so a tag written inside one starts nothing. A forward scan that never
 * goes back over text it has passed, so broken markup (many tags never closed) costs no more
 * than good markup: once a kind's closing tag isn't found, no later one of that kind is
 * looked for, and its openers are passed over (left as they are) while the scan goes on.
 */
function* elements(html: string, names: string): Generator<Span> {
  const open = new RegExp(`<!--|<(${names})(?=[\\s/>])`, 'gi');
  const closers = new Map<string, RegExp>();
  /** Kinds with no closing tag left in the rest of the page. */
  const unclosed = new Set<string>();
  for (let from = 0; ; ) {
    open.lastIndex = from;
    const o = open.exec(html);
    if (!o) return;
    if (!o[1]) {
      // A comment: everything to its end is passed over; one never ended runs to the end.
      const endOfComment = html.indexOf('-->', o.index + 4);
      if (endOfComment < 0) return;
      from = endOfComment + 3;
      continue;
    }
    const gt = html.indexOf('>', o.index);
    if (gt < 0) return;
    const name = o[1].toLowerCase();
    from = gt + 1;
    if (unclosed.has(name)) continue;
    let close = closers.get(name);
    if (!close) closers.set(name, (close = new RegExp(`</${name}\\s*>`, 'gi')));
    close.lastIndex = gt + 1;
    const c = close.exec(html);
    if (!c) {
      unclosed.add(name);
      continue;
    }
    from = c.index + c[0].length;
    yield { start: o.index, inner: gt + 1, innerEnd: c.index, end: from };
  }
}

/** `html` with each `names` element, content and all, replaced by `instead`. One left open stays, with the rest of the page. */
function withoutElements(html: string, names: string, instead: string): string {
  let out = '';
  let from = 0;
  for (const e of elements(html, names)) {
    out += html.slice(from, e.start) + instead;
    from = e.end;
  }
  return out + html.slice(from);
}

/** `html` without its tables, nested ones and all: each outermost table goes as a whole. */
function withoutTables(html: string): string {
  // Each tag's end is found with one forward look, so many tags never closed with `>` cost no
  // more than one: the scan stops at the first, as nothing after it can end a tag.
  const tag = /<(\/?)table(?=[\s/>])/gi;
  let out = '';
  let from = 0;
  let depth = 0;
  let opened = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    const gt = html.indexOf('>', m.index);
    if (gt < 0) break;
    tag.lastIndex = gt + 1;
    if (!m[1]) {
      if (depth++ === 0) opened = m.index;
    } else if (depth > 0 && --depth === 0) {
      out += `${html.slice(from, opened)} `;
      from = gt + 1;
    }
  }
  // A table never closed is kept, as before: better some extra text than losing the article.
  return out + html.slice(from);
}

function plain(fragment: string): string {
  return decodeEntities(withoutTags(fragment.replace(/<br\s*\/?>/gi, ' ')))
    .replace(/\[\s*(?:\d+|[a-z]|citation needed|note \d+)\s*\]/gi, '')
    .replace(/[ \t\r\n\u00a0]+/g, ' ')
    .trim();
}

/**
 * `html` with every tag and comment taken out, and any `<` with no `>` after it, so none can survive (from
 * `<scr<script>ipt>` or a tag cut off at the end): HTML text writes a real one as `&lt;`, which
 * decoding then restores. One pass, by hand rather than by a regular expression.
 */
function withoutTags(html: string): string {
  let out = '';
  let from = 0;
  for (let lt = html.indexOf('<'); lt >= 0; lt = html.indexOf('<', from)) {
    out += html.slice(from, lt);
    if (html.startsWith('<!--', lt)) {
      // A comment goes whole, tags written inside it and all; one never ended runs to the end.
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) return out;
      from = end + 3;
      continue;
    }
    const gt = html.indexOf('>', lt + 1);
    // No `>` anywhere after: no more tags, only stray `<` to drop.
    if (gt < 0) return out + html.slice(lt + 1).split('<').join('');
    from = gt + 1;
  }
  return out + html.slice(from);
}

const NAMED = new Map<string, string>(Object.entries({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—', minus: '−', times: '×' }));

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return NAMED.get(e.toLowerCase()) ?? all;
  });
}

/** Cut at a sentence end within `max` characters where there's one past halfway, else with an ellipsis that counts. */
function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('.\n'));
  return end > max * 0.5 ? head.slice(0, end + 1) : `${text.slice(0, max - 1).trimEnd()}…`;
}
