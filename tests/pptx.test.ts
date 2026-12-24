import { describe, expect, it } from 'vitest';
import { deckOutline, toPptx } from '../src/artifacts/pptx';
import { splitSlides } from '../src/artifacts/slides';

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
  it('splits slides as the slide count does, past code and underlined headings', () => {
    expect(splitSlides(deck)).toHaveLength(3);
  });

  it('outlines each slide: title, bullets with levels, text, code, and notes without directives', () => {
    const [a, b, c] = deckOutline(deck);
    expect(a).toEqual({ title: 'Quarterly review', lead: true, blocks: [{ kind: 'text', text: 'Team Atlas' }], notes: '' });
    expect(b!.title).toBe('Results');
    expect(b!.lead).toBe(false);
    expect(b!.blocks).toEqual([
      { kind: 'bullet', text: 'Revenue up 12%', level: 0, ordered: false },
      { kind: 'bullet', text: 'Mostly subscriptions', level: 1, ordered: false },
      { kind: 'bullet', text: 'Churn down', level: 0, ordered: false },
      { kind: 'bullet', text: 'Ship it', level: 0, ordered: true },
      { kind: 'bullet', text: 'Measure', level: 0, ordered: true },
    ]);
    expect(b!.notes).toBe('Mention the churn number first.');
    expect(c!.title).toBe('Setext title');
    expect(c!.blocks).toEqual([{ kind: 'code', text: 'print("---")\n---' }]);
  });

  it('writes a .pptx (a zip)', async () => {
    const blob = await toPptx('Quarterly review', deck);
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    expect(String.fromCharCode(...head)).toBe('PK');
    expect(blob.size).toBeGreaterThan(10_000);
  });
});
