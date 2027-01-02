import { describe, expect, it } from 'vitest';
import { attr, decodeEntities, descendants, kid, kids, local, parseXml } from '../src/artifacts/xml';

describe('XML reader', () => {
  it('reads elements, attributes, text and entities', () => {
    const root = parseXml('<?xml version="1.0"?>\n<!-- c --><w:doc a="1" w:b=\'x &amp; y\'><w:p>A &lt;b&gt; &#65;&#x42; &bogus;<w:br/></w:p><w:p/></w:doc>')!;
    expect(root.name).toBe('w:doc');
    expect(root.attrs).toEqual({ a: '1', 'w:b': 'x & y' });
    expect(attr(root, 'b')).toBe('x & y');
    const [p1, p2] = kids(root, 'p');
    expect(p1!.children[0]).toBe('A <b> AB &bogus;');
    expect(kid(p1, 'br')!.children).toEqual([]);
    expect(p2!.children).toEqual([]);
    expect(local('w:p')).toBe('p');
  });

  it('keeps > inside attribute values, CDATA as text, and skips doctype and comments', () => {
    const root = parseXml('<!DOCTYPE x><r v="a>b"><![CDATA[<raw>]]><!-- <no/> --></r>')!;
    expect(root.attrs.v).toBe('a>b');
    expect(root.children).toEqual(['<raw>']);
  });

  it('copes with broken input without throwing', () => {
    expect(parseXml('')).toBeNull();
    expect(parseXml('just text')).toBeNull();
    const r = parseXml('<a><b>x</c></b><d')!;
    expect(r.name).toBe('a');
    expect(kid(r, 'b')!.children).toEqual(['x']);
    expect(decodeEntities('&#0; &#xD800; &#x1F600;')).toBe('  \u{1F600}');
  });

  it('finds descendants in document order', () => {
    const r = parseXml('<a><t>1</t><b><t>2</t><c><t>3</t></c></b><t>4</t></a>')!;
    expect(descendants(r, 't').map((t) => t.children[0])).toEqual(['1', '2', '3', '4']);
  });

  it('reads a large file in linear time', () => {
    const big = `<a>${'<p x="1">text &amp; more</p>'.repeat(100_000)}</a>`;
    const started = performance.now();
    expect(kids(parseXml(big), 'p')).toHaveLength(100_000);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('skips many stray end tags in linear time', () => {
    const n = 40_000;
    const started = performance.now();
    const root = parseXml(`<r>${'<a>'.repeat(n)}${'</b>'.repeat(n)}<t>x</t></r>`)!;
    expect(performance.now() - started).toBeLessThan(2000);
    let depth = 0;
    for (let e = kids(root, 'a')[0]; e; e = kids(e, 'a')[0]) depth++;
    expect(depth).toBe(n);
  });

  it('closes the elements inside when an outer end tag comes first', () => {
    const root = parseXml('<r><a><b>1</a><c>2</c></r>')!;
    expect(kids(root).map((e) => e.name)).toEqual(['a', 'c']);
  });

  it('reads a long malformed start tag in one pass', () => {
    const root = parseXml(`<a ${'x'.repeat(300_000)} b="1" c=2 d = 'three' e>t</a>`)!;
    expect(root.attrs).toEqual({ b: '1', d: 'three' });
    expect(root.children).toEqual(['t']);
  });
});
