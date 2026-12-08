import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdown } from '../src/chat/markdown';

describe('parseMarkdown', () => {
  it('parses paragraphs, headings and lists', () => {
    const blocks = parseMarkdown('# Title\n\nHello\nworld\n\n- one\n- two\n\n1. first\n2. second');
    expect(blocks.map((b) => b.t)).toEqual(['h', 'p', 'list', 'list']);
    const [, p, ul, ol] = blocks;
    expect(p).toEqual({ t: 'p', c: [{ t: 'text', v: 'Hello' }, { t: 'br' }, { t: 'text', v: 'world' }] });
    expect(ul).toMatchObject({ t: 'list', ordered: false, items: [[{ v: 'one' }], [{ v: 'two' }]] });
    expect(ol).toMatchObject({ t: 'list', ordered: true, start: 1 });
  });

  it('parses fenced code, including an unterminated one while streaming', () => {
    expect(parseMarkdown('```js\nconst a = 1;\n```')).toEqual([{ t: 'code', lang: 'js', v: 'const a = 1;', open: false }]);
    expect(parseMarkdown('Here:\n```py\nprint(1)')).toEqual([
      { t: 'p', c: [{ t: 'text', v: 'Here:' }] },
      { t: 'code', lang: 'py', v: 'print(1)', open: true },
    ]);
  });

  it('parses tables', () => {
    const [table] = parseMarkdown('| a | b |\n|:--|--:|\n| 1 | 2 |');
    expect(table).toMatchObject({ t: 'table', align: ['left', 'right'], rows: [[[{ v: '1' }], [{ v: '2' }]]] });
  });

  it('separates <think> reasoning', () => {
    const blocks = parseMarkdown('<think>hmm</think>\nAnswer');
    expect(blocks[0]).toMatchObject({ t: 'think', open: false });
    expect(blocks[1]).toMatchObject({ t: 'p' });
    expect(parseMarkdown('<think>still going')[0]).toMatchObject({ t: 'think', open: true });
  });

  it('only treats a leading <think> as reasoning', () => {
    const src = 'Use `example\n<think>demo</think>\ncontinued`.';
    expect(parseMarkdown(src).some((b) => b.t === 'think')).toBe(false);
    expect(parseMarkdown('Intro\n<think>x</think>').some((b) => b.t === 'think')).toBe(false);
    expect(parseMarkdown('\n  <think>x</think>\nok')[0]).toMatchObject({ t: 'think' });
  });

  it('leaves <think> tags inside code alone', () => {
    const src = '```python\nprint("<think>demo</think>")\n```\nDone, and `<think>` inline too.';
    const blocks = parseMarkdown(src);
    expect(blocks.map((b) => b.t)).toEqual(['code', 'p']);
    expect(blocks[0]).toMatchObject({ v: 'print("<think>demo</think>")' });
  });

  it('parses quotes and rules', () => {
    expect(parseMarkdown('> quoted\n\n---').map((b) => b.t)).toEqual(['quote', 'hr']);
  });
});

describe('parseInline', () => {
  it('handles emphasis, code and links', () => {
    expect(parseInline('**bold** and *em* and `x*y` and ~~no~~')).toEqual([
      { t: 'strong', c: [{ t: 'text', v: 'bold' }] },
      { t: 'text', v: ' and ' },
      { t: 'em', c: [{ t: 'text', v: 'em' }] },
      { t: 'text', v: ' and ' },
      { t: 'code', v: 'x*y' },
      { t: 'text', v: ' and ' },
      { t: 'del', c: [{ t: 'text', v: 'no' }] },
    ]);
  });

  it('only links http(s) URLs', () => {
    expect(parseInline('[site](https://example.com)')).toEqual([
      { t: 'link', href: 'https://example.com', c: [{ t: 'text', v: 'site' }] },
    ]);
    expect(parseInline('[x](javascript:alert(1))').some((n) => n.t === 'link')).toBe(false);
    expect(parseInline('see https://example.com/a.')).toEqual([
      { t: 'text', v: 'see ' },
      { t: 'link', href: 'https://example.com/a', c: [{ t: 'text', v: 'https://example.com/a' }] },
      { t: 'text', v: '.' },
    ]);
  });

  it('leaves snake_case alone', () => {
    expect(parseInline('my_var_name')).toEqual([{ t: 'text', v: 'my_var_name' }]);
  });
});

describe('links with parentheses', () => {
  it('keeps balanced parentheses in bare URLs', () => {
    expect(parseInline('See https://en.wikipedia.org/wiki/Foo_(bar).')[1]).toMatchObject({
      t: 'link',
      href: 'https://en.wikipedia.org/wiki/Foo_(bar)',
    });
    expect(parseInline('(see https://example.com/a)')[1]).toMatchObject({ href: 'https://example.com/a' });
  });

  it('keeps balanced parentheses in link destinations', () => {
    expect(parseInline('[Foo](https://en.wikipedia.org/wiki/Foo_(bar))')[0]).toMatchObject({
      t: 'link',
      href: 'https://en.wikipedia.org/wiki/Foo_(bar)',
    });
  });
});
