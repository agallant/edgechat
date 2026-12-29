import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { deckOutline, listStep, paragraphXml, toPptx } from '../src/artifacts/pptx';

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
    expect(c!.blocks).toEqual([{ kind: 'code', text: 'print("---")\n---', level: 0 }]);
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
      { kind: 'code', text: '<!-- hello -->', level: 0 },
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
    const [s] = deckOutline('# A\n\n0. zero\n1. ### Heading\n2. ```\n   code\n   ```\n\n   after the code\n\n   ```\n   more code\n   ```\n3. Last\n   - ```\n     nested\n     ```\n');
    expect(s!.blocks).toEqual([
      { kind: 'bullet', text: 'zero', level: 0, ordered: true, number: 0 },
      { kind: 'bullet', text: 'Heading', level: 0, ordered: true, number: 1 },
      // Code that starts an item carries its number; later code in the item sits under it.
      { kind: 'code', text: 'code', level: 0, item: { ordered: true, number: 2 } },
      { kind: 'text', text: 'after the code', level: 1 },
      { kind: 'code', text: 'more code', level: 1 },
      { kind: 'bullet', text: 'Last', level: 0, ordered: true, number: 3 },
      { kind: 'code', text: 'nested', level: 1, item: { ordered: false } },
    ]);
  });

  it('keeps an image’s alt text, as text', () => {
    const [s] = deckOutline('# A\n\n![Sales by region](chart.png)\n\n![**Sales** &amp; `costs`](chart.png)\n');
    expect(s!.blocks).toEqual([
      { kind: 'text', text: 'Sales by region', level: 0 },
      { kind: 'text', text: 'Sales & costs', level: 0 },
    ]);
  });

  it('gives a table that starts a list item the item’s number', () => {
    const [s] = deckOutline('# A\n\n1. | Name | Count |\n   | --- | --- |\n   | Alpha | 42 |\n\n   after\n2. Next\n');
    expect(s!.blocks).toEqual([
      { kind: 'bullet', text: 'Name | Count', level: 0, ordered: true, number: 1 },
      { kind: 'text', text: 'Alpha | 42', level: 1 },
      { kind: 'text', text: 'after', level: 1 },
      { kind: 'bullet', text: 'Next', level: 0, ordered: true, number: 2 },
    ]);
  });

  it('widens a slide’s list indent for long numbers', () => {
    const item = (number: number) => ({ kind: 'bullet' as const, text: 'x', level: 0, ordered: true, number });
    expect(listStep([item(1), item(99)])).toBe(457200);
    expect(listStep([item(1000)])).toBeGreaterThan(457200);
    // Wide enough at 20pt for four digits and a period, with a gap: over 50pt.
    expect(listStep([item(1000)])).toBeGreaterThanOrEqual(50 * 12700);
    const step = listStep([item(1000)]);
    const margin = (xml: string) => Number(/marL="(\d+)"/.exec(xml)![1]);
    // The item and its continuation use the same, wider margin.
    expect(margin(paragraphXml(item(1000), false, step))).toBe(step);
    expect(margin(paragraphXml({ kind: 'text', text: 'more', level: 1 }, false, step))).toBe(step);
  });

  it('writes titles and notes exactly, whatever they contain, and each body in its own box', async () => {
    const deck = '# \uE000body0\uE000 plan\n\n- one\n\n<!-- note with name="EdgeChat body 1" and \uE000 kept -->\n\n---\n\n# EdgeChat body 0\n\n- two\n\n---\n\n# \uE000\n';
    const zip = await JSZip.loadAsync(await (await toPptx('T', deck)).arrayBuffer());
    const [one, two, three] = await Promise.all([1, 2, 3].map((n) => zip.file(`ppt/slides/slide${n}.xml`)!.async('string')));
    expect(one).toContain('<a:t>\uE000body0\uE000 plan</a:t>');
    expect(one).toContain('<a:t>one</a:t>');
    expect(one).not.toContain('<a:t>two</a:t>');
    expect(two).toContain('EdgeChat body 0</a:t>');
    expect(two).toContain('<a:t>two</a:t>');
    expect(two).not.toContain('<a:t>one</a:t>');
    // A title of only that character is still written.
    expect(three).toContain('<a:t>\uE000</a:t>');
    const notes = Object.keys(zip.files).filter((f) => /notesSlide\d+\.xml$/.test(f));
    const texts = await Promise.all(notes.map((f) => zip.file(f)!.async('string')));
    expect(texts.join('')).toContain('note with name=&quot;EdgeChat body 1&quot; and \uE000 kept');
  });

  it('keeps hard line breaks, and the deck’s header and footer', () => {
    const [s] = deckOutline('---\nheader: Atlas team\nfooter: Q3 2026\n---\n\n# A\n\nline one\\\nline two\n');
    expect(s!.blocks).toEqual([
      { kind: 'text', text: 'Atlas team', level: 0 },
      { kind: 'text', text: 'line one\nline two', level: 0 },
      { kind: 'text', text: 'Q3 2026', level: 0 },
    ]);
  });

  it('hangs an item’s mark in the margin, with its text, breaks and continuations lined up', () => {
    const margin = (xml: string) => Number(/marL="(\d+)"/.exec(xml)![1]);
    const zero = paragraphXml({ kind: 'bullet', text: 'zero', level: 0, ordered: true, number: 0 });
    // The number, then a tab to the item's text; the paragraph hangs it in the margin.
    expect(zero).toContain('<a:t>0.\t</a:t>');
    expect(zero).toMatch(/marL="(\d+)" indent="-\1"/);
    expect(zero).toContain(`<a:tab pos="${margin(zero)}"`);
    expect(zero).toContain('<a:buNone/>');
    // A continuation and a code block under the item start where its text does.
    expect(margin(paragraphXml({ kind: 'text', text: 'more', level: 1 }))).toBe(margin(zero));
    expect(margin(paragraphXml({ kind: 'code', text: 'x', level: 1 }))).toBe(margin(zero));
    // A nested item's text sits one level further in.
    expect(margin(paragraphXml({ kind: 'bullet', text: 'sub', level: 1, ordered: false }))).toBeGreaterThan(margin(zero));
    // A hard break stays inside the one paragraph, with the item's single bullet.
    const broken = paragraphXml({ kind: 'bullet', text: 'first\nsecond', level: 0, ordered: false });
    expect(broken.match(/<a:p>/g)).toHaveLength(1);
    expect(broken.match(/<a:buChar /g)).toHaveLength(1);
    expect(broken).toContain('<a:t>first</a:t></a:r><a:br/><a:r>');
    // Code that starts an item: its number, then the code, in code type.
    const code = paragraphXml({ kind: 'code', text: 'a & b\nc', level: 0, item: { ordered: true, number: 2 } });
    expect(code).toContain('<a:t>2.\t</a:t>');
    expect(code).toContain('<a:t>a &amp; b</a:t></a:r><a:br/>');
    expect(code).toContain('Courier New');
  });

  it('puts the written numbers and an indent for continuations into the file', async () => {
    const blob = await toPptx('Lists', '# A\n\n0. zero\n\n   more about zero\n\n1. one\n');
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
    expect(xml).toContain('<a:t>0.\t</a:t>');
    expect(xml).toContain('<a:t>zero</a:t>');
    expect(xml).toContain('<a:t>1.\t</a:t>');
    expect(xml).not.toContain('buAutoNum');
    // A list that starts at 3 shows 3 and 4 in the file, not PowerPoint's own count from 1.
    const later = await JSZip.loadAsync(await (await toPptx('Later', '# B\n\n3. three\n4. four\n')).arrayBuffer());
    const xml3 = await later.file('ppt/slides/slide1.xml')!.async('string');
    expect(xml3).toContain('<a:t>3.\t</a:t><');
    expect(xml3).toContain('<a:t>4.\t</a:t><');
    expect(xml3).not.toContain('buAutoNum');
    // The numbers hang in the margin and the continuation lines up with the item's text.
    const paras = xml.split('<a:p>');
    const margin = (text: string) => /marL="(\d+)"/.exec(paras.find((p) => p.includes(text))!)![1];
    expect(Number(margin('more about zero'))).toBeGreaterThan(0);
    expect(margin('more about zero')).toBe(margin('<a:t>0.\t</a:t>'));
    expect(xml).not.toContain('\uE000');
    // A hard break in an item stays in its paragraph.
    const broken = await JSZip.loadAsync(await (await toPptx('Breaks', '# C\n\n- first\\\n  second\n- next\n')).arrayBuffer());
    const xmlb = await broken.file('ppt/slides/slide1.xml')!.async('string');
    const item = xmlb.split('<a:p>').find((p) => p.includes('first'))!;
    expect(item).toContain('<a:br/>');
    expect(item).toContain('second');
    expect(item.match(/<a:pPr/g)).toHaveLength(1);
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
