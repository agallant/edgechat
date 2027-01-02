/**
 * Markdown files opened on the Artifacts screen: a Marp deck (front matter with `marp: true`)
 * becomes slides, kept as it is; any other Markdown becomes a document. Pure, so it's tested
 * without a browser.
 */
import { splitFrontMatter } from './slides';
import { MAX_CONTENT } from './store';

/** Whether a file is one this reads, by its name or type. */
export function isMarkdownFile(name: string, type = ''): boolean {
  return /\.(?:md|markdown|mdown|mkd)$/i.test(name) || type === 'text/markdown' || type === 'text/x-markdown';
}

/** A mapping key at the start of a YAML line, plain or quoted (`title:`, `"theme":`), lowercased, or undefined. */
function yamlKey(line: string): string | undefined {
  const m = /^(?:"([\w.-]+)"|'([\w.-]+)'|([\w.-]+))[ \t]*:(?:[ \t]|$)/.exec(line);
  return m ? (m[1] ?? m[2] ?? m[3])!.toLowerCase() : undefined;
}

/** A quoted YAML scalar at the start of `raw`, unescaped ('' in single quotes, \\ escapes in double), or undefined if it isn't closed. */
function quoted(raw: string): string | undefined {
  const q = raw[0];
  let out = '';
  for (let i = 1; i < raw.length; i++) {
    const c = raw[i]!;
    if (q === "'" && c === "'") {
      if (raw[i + 1] !== "'") return out;
      out += "'";
      i++;
    } else if (q === '"' && c === '"') {
      return out;
    } else if (q === '"' && c === '\\' && i + 1 < raw.length) {
      const e = raw[++i]!;
      out += e === 'n' || e === 't' ? ' ' : e;
    } else {
      out += c;
    }
  }
  return undefined;
}

/** Whether a block between `---` lines reads as YAML metadata: keys, comments, and what's under them. */
function isMetadata(front: string): boolean {
  // Lines under a key (indented, or `- ` items) count only once a key has come first.
  let key = false;
  for (const l of front.split('\n').slice(1, -1)) {
    if (!/\S/.test(l) || /^[ \t]*#/.test(l)) continue;
    if (yamlKey(l) !== undefined) key = true;
    else if (!key || !(/^[ \t]/.test(l) || /^-(?:[ \t]|$)/.test(l))) return false;
  }
  return key;
}

/**
 * A front matter's value for a top-level `key`, as YAML reads it for a plain title: quotes taken
 * off, a ` # comment` after it left out, and a block (`>` or `|`) joined into one line; or ''.
 */
function frontValue(front: string, key: string): string {
  const lines = front.split('\n');
  const at = lines.findIndex((l) => yamlKey(l) === key);
  if (at < 0) return '';
  const raw = lines[at]!.slice(lines[at]!.indexOf(':') + 1).trim();
  if (raw[0] === '"' || raw[0] === "'") {
    const value = quoted(raw);
    if (value !== undefined) return value.trim();
  }
  // A comment starts at a # after a space (or at the start), as in YAML.
  const hash = raw.startsWith('#') ? 0 : raw.search(/[ \t]#/);
  const value = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
  if (/^[>|][+-]?\d*$/.test(value)) {
    // A block scalar: the lines indented under the key, as one line for a title.
    const block: string[] = [];
    for (const l of lines.slice(at + 1)) {
      if (/\S/.test(l) && !/^[ \t]/.test(l)) break;
      if (/\S/.test(l)) block.push(l.trim());
    }
    return block.join(' ');
  }
  return value;
}

/**
 * Inline Markdown taken off a heading's text: links, code, and emphasis markers, not underscores
 * inside words. Only the first few thousand characters are read (a title keeps 200), which keeps
 * the work bounded; a link cut off there still gives its text.
 */
function plainText(h: string): string {
  const cut = h.length > 4000;
  return (cut ? h.slice(0, 4000).replace(/\[([^\]]*)\]\([^)]*$/, '$1') : h)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*(?=\S)([^*]+?)\*\*/g, '$1')
    .replace(/(^|[^\p{L}\p{N}_])__(?=\S)([^_]+?)__(?![\p{L}\p{N}_])/gu, '$1$2')
    .replace(/\*(?=\S)([^*]+?)\*/g, '$1')
    .replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_]+?)_(?![\p{L}\p{N}_])/gu, '$1$2')
    .trim();
}

/** A line's ATX heading text at level 1, or '': linear, so a long line can't stall it. */
function headingText(line: string): string {
  const open = /^ {0,3}#(?=[ \t]|$)/.exec(line);
  if (!open) return '';
  let text = line.slice(open[0].length).trim();
  // A closing run of #s is dropped only when a space comes before it ('C#' stays).
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end--;
  if (end < text.length && (end === 0 || text[end - 1] === ' ' || text[end - 1] === '\t')) text = text.slice(0, end).trim();
  return text;
}

/** The text of the first `# Heading` outside code blocks, with simple inline marks taken off. */
export function firstHeading(body: string): string {
  let fence = '';
  for (const line of body.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      // Closed by the same mark, at least as long, with nothing but spaces after it.
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && !/\S/.test(line.slice(f[0].length))) fence = '';
      continue;
    }
    if (f) {
      fence = f[1]!;
      continue;
    }
    const h = headingText(line);
    if (h) return plainText(h);
  }
  return '';
}

export interface MarkdownImport {
  kind: 'doc' | 'slides';
  title: string;
  content: string;
}

/**
 * What to make from a Markdown file: slides for a Marp deck (its file kept whole), else a
 * document (its front matter, which the editor would show as text, left out). The title is the
 * front matter's `title`, else the first `# Heading`, else the file's name. Throws when the
 * text is more than a document holds.
 */
export function markdownImport(fileName: string, raw: string): MarkdownImport {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (text.length > MAX_CONTENT) throw new Error('That file is too large to open as a document here.');
  const split = splitFrontMatter(text);
  // A file can open with a rule (`---`) that isn't front matter: then nothing is left out.
  const { front, body } = split.front && isMetadata(split.front.replace(/\n$/, '')) ? split : { front: '', body: text };
  const named = fileName.replace(/\.[^.]+$/, '').trim();
  const marp = frontValue(front, 'marp').toLowerCase() === 'true';
  const title = (frontValue(front, 'title') || firstHeading(body) || named || (marp ? 'Imported slides' : 'Imported document')).slice(0, 200);
  return marp ? { kind: 'slides', title, content: text } : { kind: 'doc', title, content: body.replace(/^\n+/, '') };
}
