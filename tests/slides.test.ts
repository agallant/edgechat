import { describe, expect, it } from 'vitest';
import { docToSlides, firstSentence } from '../src/artifacts/slides-from-doc';
import { countSlides, FRONT_MATTER, newSlidesContent, splitFrontMatter, stripComments } from '../src/artifacts/slides';

describe('slide decks', () => {
  it('starts a new deck with Marp front matter and two slides', () => {
    const deck = newSlidesContent('  Q3   plan ');
    expect(deck.startsWith(FRONT_MATTER)).toBe(true);
    expect(deck).toContain('# Q3 plan');
    expect(countSlides(deck)).toBe(2);
  });

  it('counts slides, ignoring rules inside code and the front matter', () => {
    expect(countSlides(`${FRONT_MATTER}\n# A\n\n---\n\n## B\n\n\`\`\`\n---\n\`\`\`\n\n---\n\nC`)).toBe(3);
    expect(countSlides('just one')).toBe(1);
    // Underlined heading, not a break; other rule styles are breaks.
    expect(countSlides('Title\n---\n\ntext')).toBe(1);
    expect(countSlides('a\n\n***\n\nb\n\n___\n\nc')).toBe(3);
    expect(countSlides('~~~\n---\n~~~')).toBe(1);
    // A rule right after a heading or a line of text is a break, except a --- under text.
    expect(countSlides('# A\n---\n## B')).toBe(2);
    expect(countSlides('a\n***\nb')).toBe(2);
    expect(countSlides('- item\n---\nb')).toBe(2);
    // Rules inside a comment are not breaks.
    expect(countSlides('<!--\n\n---\n\n-->\nx')).toBe(1);
    expect(countSlides('a <!-- note -->\n\n---\n\nb')).toBe(2);
  });

  it('splits front matter off', () => {
    expect(splitFrontMatter('---\nmarp: true\n---\n# Hi')).toEqual({ front: '---\nmarp: true\n---\n', body: '# Hi' });
    expect(splitFrontMatter('# Hi')).toEqual({ front: '', body: '# Hi' });
  });

  it('takes a first sentence, kept short', () => {
    expect(firstSentence('One thing. Another.')).toBe('One thing.');
    expect(firstSentence('No full stop')).toBe('No full stop');
    expect(firstSentence('word '.repeat(60)).length).toBeLessThanOrEqual(140);
  });
});

describe('stripComments', () => {
  it('removes comments, nested pieces and an unclosed one, and keeps the rest', () => {
    expect(stripComments('a <!-- note --> b <!-- x\ny --> c')).toBe('a  b  c');
    expect(stripComments('a <!-<!---->- _class: lead --> b')).toBe('a  b');
    expect(stripComments('a <!-- open to the end')).toBe('a ');
    expect(stripComments('no comments -- here <!- ->')).toBe('no comments -- here <!- ->');
  });

  it('peels deeply nested pieces in one pass', () => {
    const r = 30000;
    const md = '<!-'.repeat(r) + '<!---->' + '-->'.repeat(r);
    const t = performance.now();
    const out = stripComments(md);
    expect(performance.now() - t).toBeLessThan(200);
    // Each removal exposes another `<!--`, which then eats the next `-->` and one more piece.
    expect(out).toBe('<!-'.repeat(r / 2));
    expect(stripComments('<!-<!-<!---->-->-->x')).toBe('<!-x');
    // Every comment that was whole to begin with goes first, before any joined one.
    expect(stripComments('a <!-<!---->-<!-- ignored -->hidden --> b')).toBe('a  b');
  });

  it('strips many adjacent comments in one pass', () => {
    const md = 'a' + '<!---->'.repeat(100000) + 'b<!-- x -->'.repeat(3);
    const t = performance.now();
    expect(stripComments(md)).toBe('abbb');
    expect(performance.now() - t).toBeLessThan(200);
  });

  it('keeps the same order and speed past many joins', () => {
    // Each round wraps every `<!--` once more, so it only appears after that many passes.
    const wrap = (text: string, rounds: number) => {
      for (let k = 0; k < rounds; k++) text = text.replaceAll('<!--', '<!-<!---->-');
      return text;
    };
    expect(stripComments(wrap('a <!-<!---->-<!-- ignored -->hidden --> b', 6))).toBe('a  b');
    const md = 'a' + wrap('<!---->', 6).repeat(20000) + 'b';
    const t = performance.now();
    expect(stripComments(md)).toBe('ab');
    expect(performance.now() - t).toBeLessThan(500);
  });

  it('leaves no directive in a deck made from a crafted document', () => {
    const deck = docToSlides('T', '# One\n\n<!-<!---->- _class: invert -->Text.\n');
    expect(deck).not.toContain('invert');
    expect(deck).toContain('Text.');
  });
});

describe('slides from a document', () => {
  it('keeps comments inside code blocks and drops them elsewhere', () => {
    const deck = docToSlides('T', '# One\n\n```html\n<!-- example -->\n```\n\n<!-- _class: invert -->\n\nText <!-- hidden --> here.\n');
    expect(deck).toContain('```html\n<!-- example -->\n```');
    expect(deck).not.toContain('invert');
    expect(deck).not.toContain('hidden');
    expect(deck).toContain('Text here.');
  });

  const doc = `Intro sentence here. More intro.

# Getting there

Fly into Lisbon. Trains are slow.

- flights from London
  - nested detail
- trains from Madrid

### Tips

Book early.

---

## Where to stay

<!-- secret: directive -->

| Area | Price |
| --- | --- |
| Alfama | $$ |

\`\`\`sh
echo one
\`\`\`

## Empty
`;
  const deck = docToSlides('Lisbon trip', doc);
  const slides = splitFrontMatter(deck).body.split('\n---\n');

  it('makes a title slide with the intro as subtitle', () => {
    expect(slides[0]).toContain('<!-- _class: lead -->');
    expect(slides[0]).toContain('# Lisbon trip');
    expect(slides[0]).toContain('Intro sentence here.');
    expect(slides[0]).not.toContain('More intro');
  });

  it('makes a slide per section with bullets from paragraphs and top-level list items', () => {
    expect(slides[1]).toContain('## Getting there');
    expect(slides[1]).toContain('- Fly into Lisbon.');
    expect(slides[1]).toContain('- flights from London');
    expect(slides[1]).not.toContain('nested detail');
    expect(slides[1]).toContain('- **Tips**');
    expect(slides[1]).toContain('- Book early.');
  });

  it('keeps one block per slide and moves the rest to continuation slides', () => {
    expect(slides[2]).toContain('## Where to stay');
    expect(slides[2]).toContain('| Alfama | $$ |');
    expect(slides[3]).toContain('## Where to stay (cont.)');
    expect(slides[3]).toContain('echo one');
  });

  it('drops rules and comments that would change the deck, and keeps empty sections', () => {
    expect(deck).not.toContain('secret');
    expect(countSlides(deck)).toBe(5);
    expect(slides[4]).toContain('## Empty');
  });

  it('caps bullets per slide', () => {
    const many = docToSlides('T', `# S\n\n${Array.from({ length: 10 }, (_, i) => `- item ${i}`).join('\n')}`);
    expect(many.match(/^- item/gm)).toHaveLength(6);
  });

  it('gives an empty document a slide to start on', () => {
    expect(countSlides(docToSlides('T', ''))).toBe(2);
  });
});

describe('where slides are', () => {
  it('gives each slide’s range and the slide a cursor is on', async () => {
    const { slideRanges, slideIndexAt, splitSlides } = await import('../src/artifacts/slides');
    const deck = '---\nmarp: true\n---\n\n# One\n\n---\n\n## Two\n- a\n\n---\n## Three';
    const ranges = slideRanges(deck);
    expect(ranges.map(([a, b]) => deck.slice(a, b))).toEqual(['\n# One\n', '\n## Two\n- a\n', '## Three']);
    expect(splitSlides(deck)).toHaveLength(3);
    expect(slideIndexAt(deck, deck.indexOf('One'))).toBe(0);
    expect(slideIndexAt(deck, deck.indexOf('- a'))).toBe(1);
    expect(slideIndexAt(deck, deck.length)).toBe(2);
    expect(slideRanges('no breaks')).toEqual([[0, 9]]);
  });

  it('puts new bullets after the cursor’s line, after a heading’s underline, or in an empty bullet', async () => {
    const { bulletsAt } = await import('../src/artifacts/slides');
    const after = (text: string, cursor: string, insert = '- New') => {
      const { from, to, newLine } = bulletsAt(text, text.indexOf(cursor) + cursor.length);
      return text.slice(0, from) + (newLine ? `\n${insert}` : insert) + text.slice(to);
    };
    expect(after('## Results\n\ntext', '## Results')).toBe('## Results\n- New\n\ntext');
    // Setext: the underline stays under the title, so the slide isn't split.
    expect(after('Title\n---\n\ntext', 'Title')).toBe('Title\n---\n- New\n\ntext');
    expect(after('Title\n===\n', 'Title')).toBe('Title\n===\n- New\n');
    // "#Title" (no space) is paragraph text, so --- under it is still its underline.
    expect(after('#Title\n---\n\ntext', '#Title')).toBe('#Title\n---\n- New\n\ntext');
    // In a quote, the underline stays with its text; a rule outside the quote isn't its underline.
    expect(after('> Title\n> ---\n\ntext', '> Title')).toBe('> Title\n> ---\n- New\n\ntext');
    expect(after('> Title\n---\n\ntext', '> Title')).toBe('> Title\n- New\n---\n\ntext');
    // A bullet followed by a rule is not a heading: the rule stays a break after the new bullet.
    expect(after('- a\n---\n', '- a')).toBe('- a\n- New\n---\n');
    expect(after('## T\n- \n', '## T\n- ')).toBe('## T\n- New\n');
    // A break after a closing fence isn't an underline: the bullet stays on this slide.
    const fenced = '## A\n```\ncode\n```\n---\n## B\n';
    const [, end] = (await import('../src/artifacts/slides')).slideRanges(fenced)[0]!;
    const at = bulletsAt(fenced, fenced.indexOf('```\n---') + 3, end);
    expect(fenced.slice(0, at.from)).toBe('## A\n```\ncode\n```');
    // Nor past the slide's end, whatever the line.
    const deck = 'Title\n---\n## B\n';
    expect(bulletsAt(deck, 5, 5)).toEqual({ from: 5, to: 5, newLine: true });
  });

  it('keeps a rule inside a list item on its slide, as Marpit does', async () => {
    const { countSlides, slideRanges } = await import('../src/artifacts/slides');
    const deck = '# A\n\n- item\n  ***\n\n# B\n';
    expect(slideRanges(deck)).toEqual([[0, deck.length]]);
    expect(countSlides('# A\n\n- item\n\n  ***\n')).toBe(1);
    expect(countSlides('# A\n\n1. item\n   ---\n')).toBe(1);
    expect(countSlides('# A\n\n- \n  ***\n')).toBe(1);
    expect(countSlides('# A\n\n- a\n  - b\n    ***\n  ***\n')).toBe(1);
    // Less indented than the item's text, it is a top-level rule again.
    expect(countSlides('# A\n\n1. item\n  ---\n')).toBe(2);
    expect(countSlides('# A\n\n- item\n***\n')).toBe(2);
    expect(countSlides('# A\n\n- item\n\n***\n')).toBe(2);
    // Under a lazy continuation line, --- is a rule, not a heading underline.
    expect(countSlides('# A\n\n- a\nlazy\n---\n')).toBe(2);
  });

  it('starts a slide at each heading the headingDivider directive names, as Marpit does', async () => {
    const { countSlides, splitSlides } = await import('../src/artifacts/slides');
    const fm = (v: string) => `---\nmarp: true\nheadingDivider: ${v}\n---\n\n`;
    expect(splitSlides(`${fm('2')}# Deck\n\n## One\n\n- a\n\n## Two\n- b\n`)).toEqual(['\n# Deck\n', '## One\n\n- a\n', '## Two\n- b\n']);
    // After an explicit break too, leaving an empty slide between.
    expect(countSlides(`${fm('2')}# Deck\n\n---\n\n## One\n`)).toBe(3);
    // Not for a heading that only comments come before, nor one in code.
    expect(countSlides(`${fm('2')}<!-- _class: lead -->\n\n# Deck\n\n\`\`\`\n## code\n\`\`\`\n`)).toBe(1);
    expect(countSlides(`${fm('[2]')}# A\n\n## sub\n\n# B\n\n## c\n`)).toBe(3);
    expect(countSlides(`${fm('3')}## A\n### B\n#### C\n`)).toBe(2);
    // Setext headings, and the directive in a comment.
    expect(splitSlides('<!-- headingDivider: 2 -->\n\n# A\n\ntext\n\nTitle\n---\n\nmore\n')).toEqual([
      '<!-- headingDivider: 2 -->\n\n# A\n\ntext\n',
      'Title\n---\n\nmore\n',
    ]);
    expect(countSlides('# A\n\n## B\n')).toBe(1);
    // Marpit divides at headings in list items too.
    expect(countSlides(`${fm('2')}# A\n\n- item\n  ## nested\n`)).toBe(2);
    // ...and behind blockquote or list markers, and under a setext underline in a quote.
    for (const nested of ['- > ## Next', '- - ## Next', '> ## Next', '1. ## Next', '>> ## Next', '- >    ## Next', '> text\n> ---'])
      expect(countSlides(`${fm('2')}# A\n\n${nested}\n`), nested).toBe(2);
    // Indented four columns past where a heading could start, it's code.
    for (const code of ['    ## code', '- a\n      ## code', '>     ## code', '-     ## code'])
      expect(countSlides(`${fm('2')}# A\n\n${code}\n\nText\n`), code).toBe(1);
    expect(countSlides(`${fm('2')}# A\n\n- a\n     ## h\n`)).toBe(2);
    // A rule in a quote isn't text, so a second one is no underline.
    expect(countSlides(`${fm('2')}# A\n\n> ---\n> ---\n\n- Existing bullet\n`)).toBe(1);
    // A backtick fence can't have a backtick in its info string, so this line opens no code.
    expect(countSlides('# A\n\n## B\n\n```a`b\n\n<!-- headingDivider: 2 -->\n')).toBe(2);
    // A directive in a code block is only an example.
    expect(countSlides('```\n<!-- headingDivider: 2 -->\n```\n\n# A\n\n## B\n')).toBe(1);
    // Many unclosed comment openers (in code) are read in one pass.
    const many = `${fm('2')}\`\`\`\n${'<!-- x\n'.repeat(12000)}\`\`\`\n`;
    const t0 = performance.now();
    expect(countSlides(many)).toBe(1);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
