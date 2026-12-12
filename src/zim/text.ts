/**
 * Plain text from an article's HTML, for the model to read: its paragraphs in order, without
 * markup, styles, scripts or reference marks, up to `maxChars`. Regular expressions rather than
 * a DOM parser, so it also runs in a worker (which has no DOMParser) and never runs or fetches
 * anything in the page.
 */
export function articleText(html: string, maxChars = 4000): string {
  let body = html;
  // Scripts first, so a `</style>` written inside one can't end anything early.
  for (const name of ['script', 'style', 'noscript', 'template']) body = withoutElements(body, name, ' ');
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
 * Each `<name …>…</name>` in `html`, in order, each ending at the first closing tag after it
 * opens. A forward scan that never goes back over text it has passed, so broken markup (many
 * tags never closed) costs no more than good markup. An element never closed ends the scan:
 * there is no closing tag after it for any later one either.
 */
function* elements(html: string, name: string): Generator<Span> {
  const open = new RegExp(`<${name}(?=[\\s/>])`, 'gi');
  const close = new RegExp(`</${name}\\s*>`, 'gi');
  for (let from = 0; ; ) {
    open.lastIndex = from;
    const o = open.exec(html);
    if (!o) return;
    const gt = html.indexOf('>', o.index);
    if (gt < 0) return;
    close.lastIndex = gt + 1;
    const c = close.exec(html);
    if (!c) return;
    from = c.index + c[0].length;
    yield { start: o.index, inner: gt + 1, innerEnd: c.index, end: from };
  }
}

/** `html` with each `name` element, content and all, replaced by `instead`. One left open stays, with the rest of the page. */
function withoutElements(html: string, name: string, instead: string): string {
  let out = '';
  let from = 0;
  for (const e of elements(html, name)) {
    out += html.slice(from, e.start) + instead;
    from = e.end;
  }
  return out + html.slice(from);
}

/** `html` without its tables, nested ones and all: each outermost table goes as a whole. */
function withoutTables(html: string): string {
  const tag = /<(\/?)table\b[^>]*>/gi;
  let out = '';
  let from = 0;
  let depth = 0;
  let opened = 0;
  for (const m of html.matchAll(tag)) {
    if (!m[1]) {
      if (depth++ === 0) opened = m.index;
    } else if (depth > 0 && --depth === 0) {
      out += `${html.slice(from, opened)} `;
      from = m.index + m[0].length;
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
 * `html` with every tag taken out, and any `<` with no `>` after it, so none can survive (from
 * `<scr<script>ipt>` or a tag cut off at the end): HTML text writes a real one as `&lt;`, which
 * decoding then restores. One pass, by hand rather than by a regular expression.
 */
function withoutTags(html: string): string {
  let out = '';
  let from = 0;
  for (let lt = html.indexOf('<'); lt >= 0; lt = html.indexOf('<', from)) {
    out += html.slice(from, lt);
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
