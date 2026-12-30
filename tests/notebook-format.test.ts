import { describe, expect, it } from 'vitest';
import { MAX_CONTENT } from '../src/artifacts/store';
import { isStale, parseNotebook, savedCharts, serializeNotebook, tableHtml, tableNote, toIpynb, toMarimo, type Notebook } from '../src/notebook/format';

const nb: Notebook = {
  cells: [
    { id: 'a', code: 'import math\ntotal = price * math.pi\ntotal', result: { stdout: 'hi\n', output: { text: '7.85' }, error: null } },
    { id: 'b', code: 'price = 2.5\n_tmp = 1' },
    { id: 'c', code: '' },
    { id: 'd', code: '1/0', result: { stdout: '', output: null, error: 'Traceback (most recent call last):\n  File "<cell>", line 1\nZeroDivisionError: division by zero\n' } },
  ],
};

describe('notebook format', () => {
  it('round-trips, and turns damaged or empty content into a fresh notebook', () => {
    expect(parseNotebook(serializeNotebook(nb))).toEqual(nb);
    expect(parseNotebook('').cells).toHaveLength(1);
    expect(parseNotebook('{"cells": 5}').cells).toHaveLength(1);
    const odd = parseNotebook(JSON.stringify({ cells: [{ id: 'x', code: 'a' }, { id: 'x', code: 'dup' }, { code: 'no id' }, { id: 'y', code: 'b', result: { stdout: 5, output: { text: 'ok' } } }] }));
    expect(odd.cells.map((c) => c.id)).toEqual(['x', 'y']);
    expect(odd.cells[1]!.result).toEqual({ stdout: '', output: { text: 'ok' }, error: null });
  });

  it('exports a marimo app: names read as arguments, names defined returned, private ones neither', () => {
    const names = new Map([
      ['a', { defs: ['math', 'total'], refs: ['price', 'print'] }],
      ['b', { defs: ['_tmp', 'price'], refs: [] }],
      ['c', { defs: [], refs: [] }],
      ['d', { defs: [], refs: [] }],
    ]);
    const py = toMarimo(nb, names);
    expect(py).toContain('@app.cell\ndef _(price):\n    import math\n    total = price * math.pi\n    total\n    return (math, total)\n');
    expect(py).toContain('def _():\n    price = 2.5\n    _tmp = 1\n    return (price,)\n');
    expect(py).toContain('def _():\n    pass\n    return\n');
    expect(py.startsWith('# /// script\n# dependencies = [\n#     "marimo",\n# ]\n# ///\n\nimport marimo\n')).toBe(true);
    expect(py.trimEnd().endsWith('app.run()')).toBe(true);
  });

  it('heads a marimo export with the packages it imports and its Python, for uv run', () => {
    const py = toMarimo(nb, new Map(), { packages: ['numpy', 'marimo', 'scikit-learn'], python: '3.13.2' });
    expect(py.startsWith('# /// script\n# requires-python = ">=3.13"\n# dependencies = [\n#     "marimo",\n#     "numpy",\n#     "scikit-learn",\n# ]\n# ///\n')).toBe(true);
  });

  it('marks an output whose cell was edited after it ran, and keeps that across a save', () => {
    const result = { stdout: '', output: { text: '2' }, error: null };
    const ran = { id: 'a', code: 'x = 1\nx + 1', result, ran: 'x = 1\nx + 1' };
    expect(isStale(ran)).toBe(false);
    const edited = { ...ran, code: 'x = 2\nx + 1' };
    expect(isStale(edited)).toBe(true);
    expect(isStale(parseNotebook(serializeNotebook({ cells: [edited] })).cells[0]!)).toBe(true);
    // No output, or one saved before outputs recorded their code: nothing to mark.
    expect(isStale({ id: 'b', code: 'y', ran: 'x' })).toBe(false);
    expect(isStale({ id: 'c', code: 'y', result })).toBe(false);
    expect(parseNotebook(JSON.stringify({ cells: [{ id: 'd', code: 'y', ran: 'x' }] })).cells[0]).toEqual({ id: 'd', code: 'y' });
  });

  it('saves charts only while the whole notebook fits, so code and text always save', () => {
    const chart = (n: number) => `iVBORw0KGgoA${'A'.repeat(n - 12)}`;
    const big = chart(1_400_000);
    const charts: Notebook = {
      cells: ['a', 'b', 'c', 'd'].map((id) => ({ id, code: id, result: { stdout: '', output: { text: id, png: big }, error: null } })),
    };
    expect([...savedCharts(charts)]).toEqual(['a', 'b', 'c']);
    const saved = serializeNotebook(charts);
    expect(saved.length).toBeLessThanOrEqual(MAX_CONTENT);
    expect(parseNotebook(saved).cells.map((c) => c.result?.output)).toEqual([
      { text: 'a', png: big },
      { text: 'b', png: big },
      { text: 'c', png: big },
      { text: 'd' },
    ]);
    // The notebook in memory keeps every chart.
    expect(charts.cells[3]!.result!.output!.png).toBe(big);
    // Text output counts too: two charts and 111 cells of 20,000 characters don't all fit.
    const text: Notebook = {
      cells: [
        ...['p', 'q'].map((id) => ({ id, code: id, result: { stdout: '', output: { text: id, png: big }, error: null } })),
        ...Array.from({ length: 111 }, (_, i) => ({ id: `t${i}`, code: 'x', result: { stdout: 'y'.repeat(20_000), output: null, error: null } })),
      ],
    };
    expect([...savedCharts(text)]).toEqual(['p']);
    expect(serializeNotebook(text).length).toBeLessThanOrEqual(MAX_CONTENT);
    // The count is exact: a chart that just fits is kept.
    const one: Notebook = { cells: [{ id: 'z', code: 'z', result: { stdout: '', output: { text: 'z', png: chart(400) }, error: null } }] };
    const exact = serializeNotebook(one).length;
    expect([...savedCharts(one, exact)]).toEqual(['z']);
    expect([...savedCharts(one, exact - 1)]).toEqual([]);
    // Saving and rendering the same state measure it once; a new state is measured again.
    expect(savedCharts(charts)).toBe(savedCharts(charts));
    expect(savedCharts({ cells: [...charts.cells] })).not.toBe(savedCharts(charts));
    // A notebook without charts saves as it is.
    const plain: Notebook = { cells: [{ id: 'x', code: 'x', result: { stdout: 'y', output: { text: 'y' }, error: null } }] };
    expect(savedCharts(plain).size).toBe(0);
    expect(serializeNotebook(plain)).toBe(JSON.stringify(plain));
  });

  it('exports Jupyter cells with their outputs', () => {
    const j = JSON.parse(toIpynb(nb, '3.14.2'));
    expect(j.nbformat).toBe(4);
    expect(j.metadata.language_info.version).toBe('3.14.2');
    expect(j.cells[0].source).toEqual(['import math\n', 'total = price * math.pi\n', 'total']);
    expect(j.cells[0].outputs.map((o: { output_type: string }) => o.output_type)).toEqual(['stream', 'execute_result']);
    expect(j.cells[1].execution_count).toBeNull();
    expect(j.cells[3].outputs[0]).toMatchObject({ output_type: 'error', ename: 'ZeroDivisionError', evalue: 'division by zero' });
  });

  it('keeps a chart and a table with their cell, checked, and exports them', () => {
    const table = { columns: ['', 'name'], rows: [['0', '<b>Ann</b>']], moreRows: 120, moreColumns: 1 };
    const rich: Notebook = {
      cells: [
        { id: 'p', code: 'fig', result: { stdout: '', output: { text: '<Figure>', png: 'iVBORw0KGgo=' }, error: null } },
        { id: 't', code: 'df', result: { stdout: '', output: { text: 'df', table }, error: null } },
      ],
    };
    expect(parseNotebook(serializeNotebook(rich))).toEqual(rich);
    // A PNG that isn't base64, or a table that doesn't add up, is left out; the text stays.
    const bad = parseNotebook(
      JSON.stringify({
        cells: [
          { id: 'a', code: 'x', result: { output: { text: 'x', png: '"><script>' } } },
          { id: 'b', code: 'y', result: { output: { text: 'y', table: { columns: ['a'], rows: [['1', '2']] } } } },
          { id: 'c', code: 'z', result: { output: { text: 'z', png: 'iVBORw0KGgoAAAA' } } },
          { id: 'd', code: 'w', result: { output: { text: 'w', png: 'iVBORw0KGgoA' } } },
          { id: 'e', code: 'v', result: { output: { text: 'v', png: 'AAAA' } } },
        ],
      }),
    );
    // A PNG has whole groups of four (or its padding) and starts with the PNG signature.
    expect(bad.cells.map((c) => c.result?.output)).toEqual([{ text: 'x' }, { text: 'y' }, { text: 'z' }, { text: 'w', png: 'iVBORw0KGgoA' }, { text: 'v' }]);
    // Every cell escaped, and what's left out said.
    expect(tableHtml(table)).toContain('<td>&#60;b&#62;Ann&#60;/b&#62;</td>');
    expect(tableNote(table)).toBe('120 more rows and 1 more column not shown');
    expect(tableNote({ ...table, moreRows: 0, moreColumns: 0 })).toBe('');
    // Cell lengths count code points, as the runtime does: an emoji is one, and a cut cell ends in "…".
    const emoji = { columns: ['', '😀'.repeat(101)], rows: [['0', `${'😀' + 'x'.repeat(199)}…`]], moreRows: 0, moreColumns: 0 };
    const withEmoji: Notebook = { cells: [{ id: 'e', code: 'df', result: { stdout: '', output: { text: 'df', table: emoji }, error: null } }] };
    expect(parseNotebook(serializeNotebook(withEmoji))).toEqual(withEmoji);
    const j = JSON.parse(toIpynb(rich));
    expect(j.cells[0].outputs[0].data['image/png']).toBe('iVBORw0KGgo=');
    expect(j.cells[1].outputs[0].data['text/html'].join('')).toBe(tableHtml(table));
  });
});

describe('importing a Jupyter notebook', () => {
  it('takes code cells as they are and Markdown as comments', async () => {
    const { fromIpynb } = await import('../src/notebook/format');
    const nb = fromIpynb(
      JSON.stringify({
        cells: [
          { cell_type: 'markdown', source: ['# Title\n', '\n', 'Some text'] },
          { cell_type: 'code', source: 'x = 1\nx\n', outputs: [{ output_type: 'stream' }] },
          { cell_type: 'raw', source: 'ignored' },
          { cell_type: 'markdown', source: '   ' },
        ],
      }),
    );
    expect(nb.cells.map((c) => c.code)).toEqual(['# # Title\n#\n# Some text', 'x = 1\nx']);
    expect(nb.cells[1]).not.toHaveProperty('result');
    expect(() => fromIpynb('not json')).toThrow(/Jupyter/);
    expect(() => fromIpynb('{"nope": 1}')).toThrow(/Jupyter/);
  });
});
