import { describe, expect, it } from 'vitest';
import { deckOutline, toPptx } from '../src/artifacts/pptx';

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
      { kind: 'bullet', text: 'Ship it', level: 0, ordered: true, startAt: 1 },
      { kind: 'bullet', text: 'Measure', level: 0, ordered: true },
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
      { kind: 'bullet', text: 'First', level: 0, ordered: true, startAt: 3 },
      { kind: 'text', text: 'more about it', level: 1 },
      { kind: 'bullet', text: 'Second', level: 0, ordered: true },
    ]);
  });

  it('keeps table text', () => {
    const [s] = deckOutline('# A\n\n| Name | Count |\n| --- | --- |\n| Alpha | 42 |\n');
    expect(s!.blocks).toEqual([
      { kind: 'text', text: 'Name | Count', level: 0 },
      { kind: 'text', text: 'Alpha | 42', level: 0 },
    ]);
  });

  it('writes a .pptx (a zip)', async () => {
    const blob = await toPptx('Quarterly review', deck);
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    expect(String.fromCharCode(...head)).toBe('PK');
    expect(blob.size).toBeGreaterThan(10_000);
  });
});
