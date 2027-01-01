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

  it('reads front matter values as YAML does', () => {
    expect(markdownImport('x.md', '---\ntitle: Plan # metadata comment\n---\nBody').title).toBe('Plan');
    expect(markdownImport('x.md', '---\ntitle: >-\n  My\n  plan\nauthor: me\n---\nBody').title).toBe('My plan');
    expect(markdownImport('x.md', "---\ntitle: 'C# tips' # quoted\n---\nBody").title).toBe('C# tips');
    const deck = '---\nmarp: true # enable slides\n---\n\n# Deck';
    expect(markdownImport('d.md', deck)).toEqual({ kind: 'slides', title: 'Deck', content: deck });
    expect(markdownImport('d.md', '---\nmarp: false\n---\n# Doc').kind).toBe('doc');
    const quotedKey = '---\nmarp: true\n"theme": default\n\'title\': Quoted\n---\n# Deck';
    expect(markdownImport('d.md', quotedKey)).toEqual({ kind: 'slides', title: 'Quoted', content: quotedKey });
    expect(markdownImport('x.md', "---\ntitle: 'Bob''s plan'\n---\n").title).toBe("Bob's plan");
    expect(markdownImport('x.md', "---\ntitle: 'It''s a plan'\n---\n").title).toBe("It's a plan");
    expect(markdownImport('x.md', '---\ntitle: "Say \\"hi\\" \\\\ bye"\n---\n').title).toBe('Say "hi" \\ bye');
    expect(markdownImport('x.md', '---\ntitle: "unclosed\n---\n# Heading').title).toBe('"unclosed');
  });

  it('keeps a file that opens with a rule rather than front matter whole', () => {
    const text = '---\n# Important\nKeep this paragraph.\n\n---\n\n# Next\nMore.';
    expect(markdownImport('notes.md', text)).toEqual({ kind: 'doc', title: 'Important', content: text });
    for (const kept of ['---\n- Important task\n- Another task\n---\n# Next', '---\n    code sample\n---\n# Next', '---\n# just a comment?\n---\n# Next']) {
      expect(markdownImport('notes.md', kept).content).toBe(kept);
    }
    const listed = '---\ntags:\n  - a\n- b\n---\n# Body';
    expect(markdownImport('notes.md', listed).content).toBe('# Body');
  });

  it('closes a code block only on a fence with nothing after it', () => {
    expect(markdownImport('x.md', '```\n```js\n# Hidden\n```\n# Visible\n').title).toBe('Visible');
    expect(markdownImport('x.md', '````\n```\n# Hidden\n````\n# Visible\n').title).toBe('Visible');
  });

  it('keeps what belongs to a heading: a # after a letter, and underscores inside words', () => {
    expect(markdownImport('x.md', '# C#').title).toBe('C#');
    expect(markdownImport('x.md', '# Closed ##').title).toBe('Closed');
    expect(markdownImport('x.md', '# snake_case_name').title).toBe('snake_case_name');
    expect(markdownImport('x.md', '# snake__case__name').title).toBe('snake__case__name');
    expect(markdownImport('x.md', '# **bold_name** and __strong__').title).toBe('bold_name and strong');
    expect(markdownImport('x.md', '# _Really_ __big__ `code` *now*').title).toBe('Really big code now');
    expect(markdownImport('x.md', '#nospace\n# Real').title).toBe('Real');
    expect(markdownImport('x.md', '# [Report](https://example.test/' + 'a'.repeat(1200) + ')').title).toBe('Report');
    expect(markdownImport('x.md', '# [Report](https://example.test/' + 'a'.repeat(9000) + ')').title).toBe('Report');
  });

  it('reads a heading with a long run of spaces quickly', () => {
    const started = performance.now();
    expect(markdownImport('x.md', '# a' + ' '.repeat(50_000) + 'b').title.startsWith('a')).toBe(true);
    expect(markdownImport('x.md', '---\ntitle: a' + ' '.repeat(50_000) + 'b\n---\n').title.startsWith('a')).toBe(true);
    expect(markdownImport('x.md', '# ' + '['.repeat(200_000)).title.startsWith('[')).toBe(true);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('refuses more than a document holds', () => {
    expect(() => markdownImport('big.md', 'x'.repeat(MAX_CONTENT + 1))).toThrow(/too large/);
  });
});
