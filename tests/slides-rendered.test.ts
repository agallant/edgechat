import { describe, expect, it } from 'vitest';
import { slideRanges } from '../src/artifacts/slides';
import { engine, inRenderedCode, renderedSlideRanges } from '../src/ui/artifacts/marp';

const hd = '---\nmarp: true\nheadingDivider: 2\n---\n\n';
// Lists, rules, quotes, code and heading dividers that a Markdown estimate can get wrong.
const decks = [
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
      expect(renderedSlideRanges(deck).length, deck).toBe(sections);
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

  it('knows when the cursor is in code', () => {
    const deck = '# A\n\n```js\nconst a = 1;\n```\n\n- after\n\ntext\n\n    indented code\n';
    expect(inRenderedCode(deck, deck.indexOf('const') + 3)).toBe(true);
    expect(inRenderedCode(deck, deck.indexOf('- after') + 7)).toBe(false);
    expect(inRenderedCode(deck, deck.indexOf('```\n\n') + 3)).toBe(false);
    expect(inRenderedCode(deck, deck.indexOf('indented') + 3)).toBe(true);
    expect(inRenderedCode('# A\n\n```\nopen', 12)).toBe(true);
    // Comment openers in inline code or in code, and fences in speaker notes, are read as Marpit reads them.
    const inline = '# A\n\nUse `<!--` here\n\n```\ncode\n';
    expect(inRenderedCode(inline, inline.length - 1)).toBe(true);
    const literal = '# A\n\n```\n<!--\n```\n\n- after';
    expect(inRenderedCode(literal, literal.length)).toBe(false);
    const noted = '# A\n\n<!--\n```\nexample\n-->\n\n- Existing bullet';
    expect(inRenderedCode(noted, noted.length)).toBe(false);
  });
});
