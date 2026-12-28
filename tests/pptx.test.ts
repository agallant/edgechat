import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { deckOutline, pptParagraph, toPptx } from '../src/artifacts/pptx';

const deck = `---
marp: true
paginate: true
---

<!-- _class: lead -->

# Quarterly review

Team **Atlas**

---

## Results

- Revenue up \`12%\`
  - Mostly *subscriptions*
- Churn down

1. Ship it
2. Measure

<!-- Mention the churn number first. -->

---

Setext title
------------

\`\`\`py
print("---")
---
\`\`\`
`;

describe('PowerPoint export', () => {
  it('splits slides as the app shows them, past code and underlined headings', () => {
    expect(deckOutline(deck)).toHaveLength(3);
  });

  it('outlines each slide: title, bullets with levels, text, code, and notes without directives', () => {
    const [a, b, c] = deckOutline(deck);
    expect(a).toEqual({ title: 'Quarterly review', lead: true, blocks: [{ kind: 'text', text: 'Team Atlas', level: 0 }], notes: '' });
    expect(b!.title).toBe('Results');
    expect(b!.lead).toBe(false);
    expect(b!.blocks).toEqual([
      { kind: 'bullet', text: 'Revenue up 12%', level: 0, ordered: false },
      { kind: 'bullet', text: 'Mostly subscriptions', level: 1, ordered: false },
      { kind: 'bullet', text: 'Churn down', level: 0, ordered: false },
      { kind: 'bullet', text: 'Ship it', level: 0, ordered: true, number: 1 },
      { kind: 'bullet', text: 'Measure', level: 0, ordered: true, number: 2 },
    ]);
    expect(b!.notes).toBe('Mention the churn number first.');
    expect(c!.title).toBe('Setext title');
    expect(c!.blocks).toEqual([{ kind: 'code', text: 'print("---")\n---' }]);
  });

  it('breaks slides where the app does: heading dividers, but not a rule inside a list item', () => {
    const divided = deckOutline('---\nmarp: true\nheadingDivider: 2\n---\n\n# Deck\n\n## One\n\n- a\n\n## Two\n\n- b\n');
    expect(divided.map((s) => s.title)).toEqual(['Deck', 'One', 'Two']);
    expect(deckOutline('# A\n\n- item\n  ***\n\n# B\n')).toHaveLength(1);
    // Not a fence (a backtick in its info string), so the break after it counts.
    expect(deckOutline('# A\n\n```a`b\n\n---\n\n# B\n')).toHaveLength(2);
  });

  it('reads directives as the app does: any YAML form, and lead only as a whole class', () => {
    const [a, b, c, d] = deckOutline(
      '<!-- _class: "lead invert" -->\n\n# A\n\n---\n\n<!--\n_class: lead\n-->\n\n# B\n\n---\n\n<!-- _class: not-lead -->\n\n# C\n\n---\n\n<!-- title: Remember the date -->\n\n# D\n',
    );
    expect([a!.lead, b!.lead, c!.lead]).toEqual([true, true, false]);
    expect([a!.notes, b!.notes, c!.notes]).toEqual(['', '', '']);
    // Not a directive the app knows, so the app shows it as a note.
    expect(d!.notes).toBe('title: Remember the date');
  });

  it('leaves comments inside code alone', () => {
    const [s] = deckOutline('# A\n\n```html\n<!-- hello -->\n```\n\n- after\n');
    expect(s!.notes).toBe('');
    expect(s!.blocks).toEqual([
      { kind: 'code', text: '<!-- hello -->' },
      { kind: 'bullet', text: 'after', level: 0, ordered: false },
    ]);
  });

  it('keeps a numbered list’s start, and a continuation inside its item', () => {
    const [s] = deckOutline('# A\n\n3. First\n\n   more about it\n\n4. Second\n');
    expect(s!.blocks).toEqual([
      { kind: 'bullet', text: 'First', level: 0, ordered: true, number: 3 },
      { kind: 'text', text: 'more about it', level: 1 },
      { kind: 'bullet', text: 'Second', level: 0, ordered: true, number: 4 },
    ]);
  });

  it('keeps table text', () => {
    const [s] = deckOutline('# A\n\n| Name | Count |\n| --- | --- |\n| Alpha | 42 |\n');
    expect(s!.blocks).toEqual([
      { kind: 'text', text: 'Name | Count', level: 0 },
      { kind: 'text', text: 'Alpha | 42', level: 0 },
    ]);
  });

  it('numbers each item, whatever it starts with, from 0 too', () => {
    const [s] = deckOutline('# A\n\n0. zero\n1. ### Heading\n2. ```\n   code\n   ```\n\n   after the code\n3. Last\n');
    expect(s!.blocks).toEqual([
      { kind: 'bullet', text: 'zero', level: 0, ordered: true, number: 0 },
      { kind: 'bullet', text: 'Heading', level: 0, ordered: true, number: 1 },
      { kind: 'code', text: 'code' },
      { kind: 'text', text: 'after the code', level: 1 },
      { kind: 'bullet', text: 'Last', level: 0, ordered: true, number: 3 },
    ]);
  });

  it('keeps hard line breaks, and the deck’s header and footer', () => {
    const [s] = deckOutline('---\nheader: Atlas team\nfooter: Q3 2026\n---\n\n# A\n\nline one\\\nline two\n');
    expect(s!.blocks).toEqual([
      { kind: 'text', text: 'Atlas team', level: 0 },
      { kind: 'text', text: 'line one\nline two', level: 0 },
      { kind: 'text', text: 'Q3 2026', level: 0 },
    ]);
  });

  it('writes numbers out and indents continuations under their item', () => {
    expect(pptParagraph({ kind: 'bullet', text: 'zero', level: 0, ordered: true, number: 0 })).toMatchObject({ text: '0. zero', indentLevel: 0 });
    const more = pptParagraph({ kind: 'text', text: 'more', level: 2 });
    expect(more.indentLevel).toBe(1);
    expect(more.bullet).toBeTruthy();
  });

  it('puts the written numbers and an indent for continuations into the file', async () => {
    const blob = await toPptx('Lists', '# A\n\n0. zero\n\n   more about zero\n\n1. one\n');
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
    expect(xml).toContain('0. zero');
    expect(xml).toContain('1. one');
    expect(xml).not.toContain('buAutoNum');
    // A list that starts at 3 shows 3 and 4 in the file, not PowerPoint's own count from 1.
    const later = await JSZip.loadAsync(await (await toPptx('Later', '# B\n\n3. three\n4. four\n')).arrayBuffer());
    const xml3 = await later.file('ppt/slides/slide1.xml')!.async('string');
    expect(xml3).toContain('3. three');
    expect(xml3).toContain('4. four');
    expect(xml3).not.toContain('buAutoNum');
    // The continuation has a left margin, as its item's text does, rather than starting at the edge.
    const para = xml.split('<a:p>').find((p) => p.includes('more about zero'))!;
    expect(para).toMatch(/marL="[1-9]\d*"/);
  });

  it('reads a quoted directive key and a flow map as Marpit does', () => {
    const slides = deckOutline('<!-- "_class": lead -->\n\n# A\n\n---\n\n<!-- { _class: lead, paginate: true } -->\n\n# B\n');
    expect(slides.map((s) => [s.title, s.lead, s.notes])).toEqual([
      ['A', true, ''],
      ['B', true, ''],
    ]);
  });

  it('writes a .pptx (a zip)', async () => {
    const blob = await toPptx('Quarterly review', deck);
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    expect(String.fromCharCode(...head)).toBe('PK');
    expect(blob.size).toBeGreaterThan(10_000);
  });
});
