import { describe, expect, it } from 'vitest';
import { isMarkdownFile, markdownImport } from '../src/artifacts/import-md';
import { MAX_CONTENT } from '../src/artifacts/store';

describe('opening a Markdown file', () => {
  it('knows a Markdown file by its name or type', () => {
    expect(isMarkdownFile('notes.md')).toBe(true);
    expect(isMarkdownFile('Notes.MARKDOWN')).toBe(true);
    expect(isMarkdownFile('notes', 'text/markdown')).toBe(true);
    expect(isMarkdownFile('data.csv', 'text/csv')).toBe(false);
  });

  it('opens a Marp deck as slides, kept whole', () => {
    const deck = '---\nmarp: true\ntheme: gaia\n---\n\n# Plan\n\n---\n\n## Next';
    expect(markdownImport('deck.md', deck)).toEqual({ kind: 'slides', title: 'Plan', content: deck });
  });

  it('opens other Markdown as a document, without its front matter', () => {
    const r = markdownImport('trip.md', '\uFEFF---\r\ntitle: "Trip to Lisbon"\r\ntags: travel\r\n---\r\n\r\n# Day one\r\nWalk.\r\n');
    expect(r).toEqual({ kind: 'doc', title: 'Trip to Lisbon', content: '# Day one\nWalk.\n' });
  });

  it('takes the title from the first heading outside code, else the file name', () => {
    expect(markdownImport('x.md', '```\n# not this\n```\n\nText\n\n# The **real** [one](http://a.b)\n').title).toBe('The real one');
    expect(markdownImport('Weekly notes.md', 'Just text').title).toBe('Weekly notes');
    expect(markdownImport('.md', '').title).toBe('Imported document');
  });

  it('refuses more than a document holds', () => {
    expect(() => markdownImport('big.md', 'x'.repeat(MAX_CONTENT + 1))).toThrow(/too large/);
  });
});
