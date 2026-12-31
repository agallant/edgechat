import { describe, expect, it } from 'vitest';
import { slideRanges } from '../src/artifacts/slides';
import { engine, placeBullets, renderedSlideRanges, touchesRenderedCode } from '../src/ui/artifacts/marp';

const hd = '---\nmarp: true\nheadingDivider: 2\n---\n\n';
// Lists, rules, quotes, code and heading dividers that a Markdown estimate can get wrong.
const decks = [
  '# **Bold** and *em* words\n\ntext\n\n---\n\n## Next `code` title\n',
  '# A\n\n- item\n  ***\n\n# B\n',
  '# A\n\n- item\n\n  ***\n\n# B\n',
  '# A\n\n- item\n***\n\n# B\n',
  '# A\n\n- item\n\n***\n\n# B\n',
  '# A\n\n1. item\n   ---\n\n# B\n',
  '# A\n\n1. item\n  ---\n\n# B\n',
  '# A\n\n- a\n  - b\n    ***\n  ***\n\n---\n# B\n',
  '# A\n\n- a\n  - b\n\n  ***\n',
  '# A\n\n- a\nlazy\n---\n',
  '# A\n\n- a\n\ntext\n---\n',
  '# A\n\n-   wide\n    ***\n',
  '# A\n\n- a\n  text\n  ---\n',
  `${hd}# A\n\n- item\n  ## nested\n\n## B\n`,
  `${hd}# A\n\n- item\n  text\n  ---\n\n## B\n`,
  `${hd}# A\n\n- item\n## B\n`,
  `${hd}# A\n\n- item\nlazy\n---\n\n## B\n`,
  '- a\n\n    ***\n',
  '* a\n* b\n\n---\n\n# x\n',
  '# A\n\n> quote\n---\n',
  '# A\n\n```\n- a\n```\n  ***\n',
  '# A\n\ntext\n---\n\nmore\n',
  '# A\n\n- a\n  ```\n  ---\n  ```\n---\n',
  '# A\n\n10. ten\n    ***\n',
  '# A\n\n- \n  ***\n',
  `${hd}# A\n\n    ## code\n\nText\n`,
  `${hd}# Results\n\n- > ## Next\n`,
  `${hd}# Results\n\n- - ## Next\n`,
  `${hd}# A\n\n> ## q\n`,
  `${hd}# A\n\n- a\n      ## code\n`,
  `${hd}# A\n\n- a\n     ## h\n`,
  '```\n<!-- headingDivider: 2 -->\n```\n\n# A\n\n## B\n',
  `${hd}# A\n\n> - ## x\n`,
  `${hd}# A\n\n1. ## x\n`,
  `${hd}# A\n\n>> ## x\n`,
  `${hd}# A\n\n>    ## x\n`,
  `${hd}# A\n\n>     ## x\n`,
  `${hd}# A\n\n- >    ## x\n`,
  `${hd}# A\n\n- >     ## x\n`,
  `${hd}# A\n\n> quote\n## x\n`,
  `${hd}# A\n\n> quote\n> text\n> ---\n`,
  `${hd}# A\n\n-    ## x\n`,
  `${hd}# A\n\n-     ## x\n`,
];


describe('slide ranges from the renderer', () => {
  it('has one range per rendered slide, for every deck', () => {
    for (const deck of decks) {
      const sections = (engine().render(deck).html.match(/<section/g) ?? []).length;
      const ranges = renderedSlideRanges(deck);
      expect(ranges.length, deck).toBe(sections);
      // In order, inside the deck, not overlapping, and each holding its slide's headings.
      let last = 0;
      ranges.forEach(([from, to], n) => {
        expect(from, deck).toBeGreaterThanOrEqual(last);
        expect(to, deck).toBeGreaterThanOrEqual(from);
        expect(to, deck).toBeLessThanOrEqual(deck.length);
        last = to;
        const section = engine().render(deck).html.split('<section').slice(1)[n] ?? '';
        for (const [, text] of section.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/g))
          for (const word of (text ?? '').replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean)) expect(deck.slice(from, to), deck).toContain(word);
      });
    }
  });

  it('matches the estimate where the estimate is right: front matter and break lines in no slide', () => {
    const deck = `${hd}# A\n\ntext\n\n---\n\n- b\n\n## C\n`;
    expect(renderedSlideRanges(deck)).toEqual(slideRanges(deck));
    const slides = renderedSlideRanges(deck).map(([a, b]) => deck.slice(a, b));
    expect(slides).toEqual(['\n# A\n\ntext\n', '\n- b\n', '## C\n']);
  });

  it('follows the renderer where Markdown is subtle', () => {
    const quoted = `${hd}# A\n\n> ---\n> ---\n\n- Existing bullet\n`;
    expect(renderedSlideRanges(quoted)).toHaveLength(1);
    const nestedFence = `${hd}# A\n\n> \`\`\`\n> ## code\n> \`\`\`\n\n- b\n`;
    expect(renderedSlideRanges(nestedFence)).toHaveLength(1);
    const listFenceDirective = '- a\n  ```\n  <!-- headingDivider: 2 -->\n  ```\n\n# A\n\n## B\n';
    expect(renderedSlideRanges(listFenceDirective)).toHaveLength(1);
  });

  it('knows when the cursor or a selection is in code', () => {
    const code = (deck: string, at: number, end = at) => touchesRenderedCode(deck, at, end);
    const deck = '# A\n\n```js\nconst a = 1;\n```\n\n- after\n\ntext\n\n    indented code\n';
    expect(code(deck, deck.indexOf('const') + 3)).toBe(true);
    expect(code(deck, deck.indexOf('- after') + 7)).toBe(false);
    expect(code(deck, deck.indexOf('```\n\n') + 3)).toBe(false);
    expect(code(deck, deck.indexOf('```js'))).toBe(true);
    expect(code(deck, deck.indexOf('indented') + 3)).toBe(true);
    // An open fence runs to the end, with or without a last line break.
    expect(code('# A\n\n```\nopen', 12)).toBe(true);
    expect(code('# A\n\n```\ncode\n', 14)).toBe(true);
    // Text after a fence on its last line is code, so the fence is still open.
    for (const open of ['# A\n\n```\ncode\n```tail', '# A\n\n```\ncode\n    ```']) expect(code(open, open.length), open).toBe(true);
    expect(code('# A\n\n```\ncode\n```', 17)).toBe(false);
    // A fence in a quote closes with the quote's marker.
    const quoted = '# A\n\n> ```\n> code\n> ```';
    expect(code(quoted, quoted.length)).toBe(false);
    expect(code(quoted, quoted.indexOf('code'))).toBe(true);
    // A selection from text into code, but not all of it, is turned down; all of it is fine.
    const both = '# A\n\nIntro\n\n```\ncode\n```\n\n- b\n';
    expect(code(both, both.indexOf('Intro'), both.indexOf('code') + 4)).toBe(true);
    expect(code(both, both.indexOf('Intro'), both.indexOf('- b'))).toBe(false);
    expect(code(both, both.indexOf('Intro'), both.indexOf('Intro') + 5)).toBe(false);
    // Comment openers in inline code or in code, and fences in speaker notes, are read as Marpit reads them.
    const inline = '# A\n\nUse `<!--` here\n\n```\ncode\n';
    expect(code(inline, inline.length - 1)).toBe(true);
    const literal = '# A\n\n```\n<!--\n```\n\n- after';
    expect(code(literal, literal.length)).toBe(false);
    const noted = '# A\n\n<!--\n```\nexample\n-->\n\n- Existing bullet';
    expect(code(noted, noted.length)).toBe(false);
  });

  it('starts the first slide where the renderer ends the front matter', () => {
    const deck = '---\nmarp: true\n...\n\n# A\n\n---\n\n# B\n';
    const ranges = renderedSlideRanges(deck);
    expect(ranges).toHaveLength((engine().render(deck).html.match(/<section/g) ?? []).length);
    expect(ranges.map(([a, b]) => deck.slice(a, b)).join('|')).toContain('# A');
  });

  it('puts new bullets where they leave the rest of the slide as it was', () => {
    const after = (deck: string, cursor: string, insert = '- New') => {
      const at = deck.indexOf(cursor) + cursor.length;
      const place = placeBullets(deck, at, deck.length, insert);
      if (!place) return null;
      const out = deck.slice(0, place.from) + place.text + deck.slice(place.to);
      // The deck keeps its slides, and the bullet is in it.
      expect((engine().render(out).html.match(/<section/g) ?? []).length, out).toBe((engine().render(deck).html.match(/<section/g) ?? []).length);
      return out;
    };
    expect(after('Title\nmore\n---\n\nbody', 'Title')).toBe('Title\nmore\n---\n- New\n\nbody');
    expect(after('> Title\n> more\n> ---\n\nbody', '> Title')).toBe('> Title\n> more\n> ---\n- New\n\nbody');
    // Not where it would join a list and space its items out: at the end of that list.
    expect(after('# A\n\nOne line\nand another\n\n- b', 'One line')).toBe('# A\n\nOne line\nand another\n\n- b\n- New');
    expect(after('# A\n\n- b\n', '- b')).toBe('# A\n\n- b\n- New\n');
    expect(after('# A\n\n- b\n- \n', '- b\n- ')).toBe('# A\n\n- b\n- New\n');
    // On a blank line before a heading, the blank line stays so the heading does too.
    expect(after('# A\n\nTitle\nmore\n---', '# A\n')).toBe('# A\n- New\n\nTitle\nmore\n---');
    // Indented code after the paragraph stays code: the bullets go after it.
    const coded = after('Title\n\n    code', 'Title') ?? '';
    expect(coded).toBe('Title\n\n    code\n- New');
    expect(engine().render(coded).html).toContain('<pre');
    // Several bullets at once.
    expect(after('# A\n\n- b', '- b', '- c\n- d')).toBe('# A\n\n- b\n- c\n- d');
    // Bullets with more in them than text.
    expect(after('# A\n\n- Old', '- Old', '- > New')).toBe('# A\n\n- Old\n- > New');
    expect(after('# A\n\n- Old', '- Old', '- - Nested')).toBe('# A\n\n- Old\n- - Nested');
    // A new item doesn't take an old one's children, or break a numbered list in two.
    const nested = after('- Old\n  - Child', 'Old');
    expect(nested).toBe('- Old\n  - Child\n- New');
    expect(engine().render(nested ?? '').html).toMatch(/<li>Old\s*<ul>\s*<li>Child<\/li>/);
    // The bullet goes after the numbered list, which keeps its numbers.
    expect(after('1. One\n1. Two', 'One')).toBe('1. One\n1. Two\n- New');
    expect(engine().render('1. One\n1. Two\n- New').html).toMatch(/<ol>\s*<li>One<\/li>\s*<li>Two<\/li>\s*<\/ol>/);
    // An empty bullet is filled in a loose list as in a tight one.
    expect(after('# A\n\n- Old\n\n- \n', '- Old\n\n- ')).toBe('# A\n\n- Old\n\n- New\n');
    expect(after('# A\n\n- Old\n- \n', '- Old\n- ')).toBe('# A\n\n- Old\n- New\n');
    // An empty bullet above others is filled where it is.
    expect(after('# A\n\n- \n- Old\n', '# A\n\n- ')).toBe('# A\n\n- New\n- Old\n');
    expect(after('# A\n\n- \n\n- Old\n', '# A\n\n- ')).toBe('# A\n\n- New\n\n- Old\n');
    expect(after('# A\n\n- \n- Old\n', '# A\n\n- ', '- X\n- Y')).toBe('# A\n\n- X\n- Y\n- Old\n');
    // On a slide that isn't the last, the empty bullet is filled there too.
    const deck = '# A\n\n- \n- Old\n\n---\n\n# B\n';
    const place = placeBullets(deck, deck.indexOf('- \n') + 2, deck.indexOf('---'), '- New');
    expect(place && deck.slice(0, place.from) + place.text + deck.slice(place.to)).toBe('# A\n\n- New\n- Old\n\n---\n\n# B\n');
    // An empty bullet at any depth isn't a bullet.
    expect(after('# A\n\n- Old', '- Old', '- -')).toBeNull();
    // A "bullet" that redefines a link the slide uses has no place.
    expect(after('# A\n\n[label][x]\n\n[x]: https://old.example', '# A', '- [x]: https://new.example')).toBeNull();
    // A bullet that changes the slide, as a directive does, has no place.
    expect(after('# A\n\n- b', '- b', '- New <!-- header: Changed -->')).toBeNull();
  });

  it('accepts a selection of a whole code block with spaces after its fence', () => {
    const deck = '# A\n\nIntro\n\n```\ncode\n```  \n\n- b\n';
    expect(touchesRenderedCode(deck, deck.indexOf('Intro'), deck.indexOf('```  ') + 3)).toBe(false);
    expect(touchesRenderedCode(deck, deck.indexOf('Intro'), deck.indexOf('code') + 2)).toBe(true);
  });

  it('ends an open fence in a quote where the quote ends', () => {
    const deck = '# A\n\n> ```\n> code\n\n';
    expect(touchesRenderedCode(deck, deck.length)).toBe(false);
    expect(touchesRenderedCode(deck, deck.indexOf('code'))).toBe(true);
  });

  it('checks heading words through nested markup', () => {
    const deck = '# **Bold** and *em* words\n\ntext\n\n---\n\n## Next `code` title\n';
    const ranges = renderedSlideRanges(deck);
    expect(deck.slice(...(ranges[0] ?? [0, 0]))).toContain('**Bold** and *em* words');
    expect(deck.slice(...(ranges[1] ?? [0, 0]))).toContain('Next `code` title');
  });
});
