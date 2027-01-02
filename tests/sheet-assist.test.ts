import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkFormula, cleanFormula, explainRequest, formulaRequest, previewFormula, tableText, type SheetContext } from '../src/sheets/assist';
import { explainFormula, suggestFormula } from '../src/sheets/formula-help';
import { CellError, evaluateCells, evaluateSheet, formulaParts } from '../src/sheets/formula';
import { engine, generating } from '../src/llm/engine';
import type { ChatTurn } from '../src/llm/protocol';
import { DEFAULTS, settings } from '../src/settings';

const sales = [
  ['Item', 'Price', 'Qty', 'Total'],
  ['Pens', '2.5', '4', ''],
  ['Paper', '6', '2', ''],
  ['Ink', '12', '1', ''],
];
const ctx = (over: Partial<SheetContext> = {}): SheetContext => ({ pages: [{ name: 'Sheet1', grid: sales }], active: 0, c: 3, r: 1, ...over });
const reply = (text: string) => async () => ({ text, tokens: 5, seconds: 0, dropped: 0, interrupted: false });

afterEach(() => {
  settings.value = { ...DEFAULTS };
  engine.value = { kind: 'idle' };
  generating.value = false;
});

describe('the table a request shows', () => {
  it('names the headings and the rows nearest the cell, in order, leaving out the cell itself', () => {
    const t = tableText(sales, 3, 2, 2000);
    expect(t.split('\n')).toEqual([
      'Column headings (row 1): A = Item; B = Price; C = Qty; D = Total',
      'A2: Pens, B2: 2.5, C2: 4',
      'A3: Paper, B3: 6, C3: 2',
      'A4: Ink, B4: 12, C4: 1',
    ]);
  });

  it('keeps to its room, and has no headings when row 1 holds numbers', () => {
    expect(tableText(sales, 3, 1, 70).split('\n')).toEqual(['Column headings (row 1): A = Item; B = Price; C = Qty; D = Total']);
    expect(tableText([['1', '2'], ['3', '4']], 0, 1, 500)).toBe('A1: 1, B1: 2\nB2: 4');
  });
});

describe('formula requests', () => {
  it('asks for one formula for the cell, with the table around it', () => {
    const req = formulaRequest(ctx(), 'price times quantity', 4000)!;
    expect(req.turns[0]!.content).toMatch(/one spreadsheet formula only/);
    expect(req.turns[1]!.content).toMatch(/Write a formula for cell D2, which shouldn't read D2 itself/);
    expect(req.turns[1]!.content).toContain('B = Price');
    expect(req.turns[1]!.content).toContain('price times quantity');
  });

  it("doesn't send a description the model can't read", () => {
    expect(formulaRequest(ctx(), 'x'.repeat(3000), 1000)).toBeNull();
  });

  it('explains only a cell with a formula, and says what it shows', () => {
    expect(explainRequest(ctx(), 4000)).toBeNull();
    const grid = sales.map((row, r) => (r === 1 ? [...row.slice(0, 3), '=B2*C2'] : row));
    const req = explainRequest(ctx({ pages: [{ name: 'Sheet1', grid }] }), 4000)!;
    expect(req.turns[1]!.content).toContain('=B2*C2');
    expect(req.turns[1]!.content).toContain('It shows 10.');
  });

  it('says what the cell shows through its format: a date as a date', () => {
    const grid = [['=DATE(2027,1,31)', '=0.25']];
    const date = explainRequest({ pages: [{ name: 'Sheet1', grid }], active: 0, c: 0, r: 0 }, 4000)!;
    expect(date.turns[1]!.content).toContain('It shows 2027-01-31.');
    const share = explainRequest({ pages: [{ name: 'Sheet1', grid }], active: 0, c: 1, r: 0, format: '0%' }, 4000)!;
    expect(share.turns[1]!.content).toContain('It shows 25%.');
  });
});

describe('reading a formula out of a reply', () => {
  it.each([
    ['=B2*C2', '=B2*C2'],
    ['`=SUM(B2:B4)`', '=SUM(B2:B4)'],
    ['Formula: =ROUND(B2*C2, 2)', '=ROUND(B2*C2, 2)'],
    ['```\n=AVERAGE(B2:B4)\n```', '=AVERAGE(B2:B4)'],
    ['<think>price times qty</think>\n=B2*C2.', '=B2*C2'],
    ['SUM(B2:B4)', '=SUM(B2:B4)'],
    ['Use =SUM(B2:B4) to add them up', '=SUM(B2:B4)'],
    ['I am not sure what you mean.', ''],
    // Cut off mid-formula: kept as it is, so the check turns it down and it's asked again.
    ['=SUM(B2:B9) / COUNT(B2:B9', '=SUM(B2:B9) / COUNT(B2:B9'],
    ['=A2 * Price(', '=A2 * Price('],
    ['=SUM(B2:B9), COUNT(B2:B9', '=SUM(B2:B9), COUNT(B2:B9'],
    ['=SUM(B2:B9), count(b2:b9', '=SUM(B2:B9), count(b2:b9'],
    ['=SUM(B2:B4), which adds the prices', '=SUM(B2:B4)'],
  ])('%j → %j', (raw, formula) => {
    expect(cleanFormula(raw)).toBe(formula);
  });
});

describe('checking a written formula', () => {
  it('takes one that parses and reads real cells', () => {
    expect(checkFormula('=B2*C2', ctx())).toEqual({ ok: true, formula: '=B2*C2' });
  });

  it.each([
    ['not a formula', /wasn’t a formula/],
    ['=SUM(B2:', /doesn’t parse/],
    ['=XLOOKUP(A2, A:A, B:B)', /doesn’t parse|no XLOOKUP/],
    ['=TEXTJOIN(",", TRUE, A2:A4)', /no TEXTJOIN function/],
    ['=D2+1', /reads its own cell/],
    ['=Costs!B2', /no sheet named Costs/],
    ['=ZZZ2', /beyond the sheet/],
  ])('refuses %j', (formula, reason) => {
    const check = checkFormula(formula, ctx());
    expect(check.ok).toBe(false);
    expect(check.ok ? '' : check.reason).toMatch(reason);
  });

  it('lists the functions and cells of a formula', () => {
    expect(formulaParts('=ROUND(SUM(B2:B4)/Other!A1, 2)')).toEqual({
      functions: ['ROUND', 'SUM'],
      cells: [
        { c: 1, r: 1 },
        { c: 1, r: 3 },
        { c: 0, r: 0, s: 'Other' },
      ],
      ranges: [{ c1: 1, r1: 1, c2: 1, r2: 3 }],
    });
    expect(formulaParts('=SUM(C10:A1)')?.ranges).toEqual([{ c1: 0, r1: 0, c2: 2, r2: 9 }]);
    expect(formulaParts('=SUM(')).toBeNull();
  });
});

describe('previewing a formula on the sheet', () => {
  it('shows it in its cell and as Fill ↓ would copy it to the rows below', () => {
    expect(previewFormula('=B2*C2', ctx()).map((p) => [p.cell, p.formula, p.value])).toEqual([
      ['D2', '=B2*C2', 10],
      ['D3', '=B3*C3', 12],
      ['D4', '=B4*C4', 12],
    ]);
  });

  it('stops at a row whose cell is already filled, and reads other sheets', () => {
    const grid = sales.map((row, r) => (r === 2 ? [...row.slice(0, 3), 'kept'] : row));
    const pages = [{ name: 'Sheet1', grid }, { name: 'Rates', grid: [['2']] }];
    expect(previewFormula('=B2*Rates!$A$1', ctx({ pages })).map((p) => [p.cell, p.value])).toEqual([['D2', 5]]);
  });
});

describe('review fixes for sheet help', () => {
  const at = (c: number, r: number, pages = [{ name: 'Sheet1', grid: sales }, { name: 'Other', grid: [['1']] }]) => ctx({ pages, c, r });

  it('turns down a range that holds the cell itself, whichever way round it is written', () => {
    expect(checkFormula('=SUM(A1:C10)', at(1, 4))).toEqual({ ok: false, reason: 'the formula reads its own cell' });
    expect(checkFormula('=SUM(C10:A1)', at(1, 4))).toEqual({ ok: false, reason: 'the formula reads its own cell' });
    expect(checkFormula('=SUM(sheet1!A1:C10)', at(1, 4)).ok).toBe(false);
    expect(checkFormula('=SUM(A1:A10)', at(1, 4)).ok).toBe(true);
    expect(checkFormula('=SUM(Other!A1:C10)', at(1, 4)).ok).toBe(true);
  });

  it('previews the rows below as Fill ↓ fills them, blank rows included', () => {
    const grid = [['', '10'], ['', ''], ['', ''], ['x', '']];
    const rows = previewFormula('=B1+1', ctx({ pages: [{ name: 'Sheet1', grid }], c: 1, r: 1 }));
    expect(rows.map((p) => [p.cell, p.formula, p.value])).toEqual([
      ['B2', '=B1+1', 11],
      ['B3', '=B2+1', 12],
      ['B4', '=B3+1', 13],
    ]);
  });

  it('works out only the cells it shows, however far Fill ↓ would go', () => {
    // 1000 rows of numbers in A:AY; each of the 999 filled cells would sum all of them.
    const grid = Array.from({ length: 1000 }, () => Array.from({ length: 52 }, (_, c) => (c < 51 ? '1' : '')));
    const started = performance.now();
    const rows = previewFormula('=SUM($A$1:$AY$1000)', ctx({ pages: [{ name: 'Sheet1', grid }], c: 51, r: 0 }));
    expect(rows.map((p) => [p.cell, p.value])).toEqual([
      ['AZ1', 51000],
      ['AZ2', 51000],
      ['AZ3', 51000],
    ]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('gives what the whole sheet gives for a long chain of cells, however deep', () => {
    // A1 is 1; every later cell adds 1 to the one before it in row order: 8 × 1000 deep.
    const grid = Array.from({ length: 1000 }, (_, r) =>
      Array.from({ length: 8 }, (_, c) => (r === 0 && c === 0 ? '1' : c === 0 ? `=H${r}+1` : `=${String.fromCharCode(64 + c)}${r + 1}+1`)),
    );
    const pages = [{ name: 'Sheet1', grid }];
    expect(evaluateCells(pages, 0, [{ c: 7, r: 999 }])).toEqual([8000]);
    expect(evaluateSheet(pages, 0)[999]![7]).toBe(8000);
  });

  it('works out a long chain that reads ahead, in the sheet and in a preview', () => {
    // A1 reads B1, which reads C1, … on to H1000, which holds 1: 8000 deep the other way round.
    const L = (c: number) => String.fromCharCode(65 + c);
    const grid = Array.from({ length: 1000 }, (_, r) =>
      Array.from({ length: 8 }, (_, c) => {
        const next = r * 8 + c + 1;
        return next === 8000 ? '1' : `=${L(next % 8)}${Math.floor(next / 8) + 1}+1`;
      }),
    );
    const pages = [{ name: 'Sheet1', grid }];
    expect(evaluateSheet(pages, 0)[0]![0]).toBe(8000);
    expect(evaluateCells(pages, 0, [{ c: 0, r: 0 }])).toEqual([8000]);
  });

  it('still finds a cycle hundreds of cells long', () => {
    const grid = Array.from({ length: 500 }, (_, r) => [r === 499 ? '=A1+1' : `=A${r + 2}+1`, `=A${r + 1}`]);
    const values = evaluateSheet([{ name: 'Sheet1', grid }], 0);
    expect(values.every((row) => row[0] instanceof CellError && row[0].code === '#CYCLE!')).toBe(true);
  });

  it('marks every cell of a long cycle, so the sheet and a preview agree even through IFERROR', () => {
    const grid = Array.from({ length: 500 }, (_, r) => [r === 499 ? '=A1+1' : r === 249 ? '=IFERROR(A251,0)' : `=A${r + 2}+1`]);
    const pages = [{ name: 'Sheet1', grid }];
    const sheet = evaluateSheet(pages, 0);
    expect(sheet.every((row) => row[0] instanceof CellError && row[0].code === '#CYCLE!')).toBe(true);
    for (const r of [0, 249, 250, 499]) expect(evaluateCells(pages, 0, [{ c: 0, r }])).toEqual([sheet[r]![0]]);
  });

  it('works out a deep preview without the rest of the filled sheet', () => {
    // A chain 250 deep in AY, read by every filled cell: the three shown are all that's worked out.
    const grid = Array.from({ length: 800 }, (_, r) =>
      Array.from({ length: 52 }, (_, c) => (c === 51 ? '' : c === 50 && r >= 1 && r < 250 ? `=AY${r}+1` : '1')),
    );
    const started = performance.now();
    const rows = previewFormula('=SUM($A$1:$AX$800)+$AY$250', ctx({ pages: [{ name: 'Sheet1', grid }], c: 51, r: 0 }));
    expect(rows.map((p) => p.value)).toEqual([40250, 40250, 40250]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('works out the cell itself as Put it in leaves the sheet, without the filled rows', () => {
    const rows = previewFormula('=SUM(D3:D4)+1', ctx());
    expect(rows[0]).toEqual({ cell: 'D2', formula: '=SUM(D3:D4)+1', value: 1 });
  });
});

describe('asking the model', () => {
  const ready = () => {
    engine.value = { kind: 'ready', modelId: 'test-model', backend: 'webgpu', dtype: 'q4', contextLimit: 4096 };
  };

  it('gives back a checked formula', async () => {
    ready();
    expect(await suggestFormula(ctx(), 'price times quantity', reply('`=B2*C2`'))).toEqual({ kind: 'ok', formula: '=B2*C2' });
  });

  it('asks once more, more narrowly, when the first reply fails its check, and says why when both do', async () => {
    ready();
    const asked: ChatTurn[][] = [];
    const run = vi.fn(async (turns: ChatTurn[]) => {
      asked.push(turns);
      return { text: '=D2*2', tokens: 5, seconds: 0, dropped: 0, interrupted: false };
    });
    expect(await suggestFormula(ctx(), 'double it', run)).toEqual({ kind: 'none', reason: 'the formula reads its own cell' });
    expect(run).toHaveBeenCalledTimes(2);
    expect(asked[1]![1]!.content).toMatch(/as simple as you can/);
  });

  it('waits for the chat, and needs a model', async () => {
    expect((await suggestFormula(ctx(), 'total', reply('=1'))).kind).toBe('none');
    ready();
    generating.value = true;
    expect((await suggestFormula(ctx(), 'total', reply('=1'))).kind).toBe('busy');
  });

  it('explains a formula in a few sentences', async () => {
    ready();
    const grid = sales.map((row, r) => (r === 1 ? [...row.slice(0, 3), '=B2*C2'] : row));
    const r = await explainFormula(ctx({ pages: [{ name: 'Sheet1', grid }] }), reply('Sure! It multiplies the price in B2 by the quantity in C2. That gives the line total.'));
    expect(r).toEqual({ kind: 'ok', text: 'It multiplies the price in B2 by the quantity in C2. That gives the line total.' });
  });
});
