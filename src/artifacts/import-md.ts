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

/** A front matter's value for `key` (one line, quotes taken off), or ''. */
function frontValue(front: string, key: string): string {
  const m = new RegExp(`^${key}[ \\t]*:[ \\t]*(.*)$`, 'im').exec(front);
  return (m?.[1] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

/** The text of the first `# Heading` outside code blocks, with simple inline marks taken off. */
function firstHeading(body: string): string {
  let fence = '';
  for (const line of body.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (f) {
      if (!fence) fence = f[0]!.repeat(f.length);
      else if (line.trim().startsWith(fence)) fence = '';
      continue;
    }
    if (fence) continue;
    const h = /^ {0,3}#\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    if (h) return h.replace(/[*_`]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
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
  const { front, body } = splitFrontMatter(text);
  const named = fileName.replace(/\.[^.]+$/, '').trim();
  const marp = /^marp[ \t]*:[ \t]*true[ \t]*$/im.test(front);
  const title = (frontValue(front, 'title') || firstHeading(body) || named || (marp ? 'Imported slides' : 'Imported document')).slice(0, 200);
  return marp ? { kind: 'slides', title, content: text } : { kind: 'doc', title, content: body.replace(/^\n+/, '') };
}
