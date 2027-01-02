import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { cleanFormats, FORMAT_CHOICES, formatNumberAs, parseFormat, withFormat, withFormats } from '../src/sheets/numfmt';
import { createDoc, duplicate } from '../src/artifacts/artifacts';
import { getArtifact, parseArtifacts, toExport, newDoc } from '../src/artifacts/store';

describe('sheet number formats', () => {
  it('shows a number through each format offered', () => {
    const n = 1234.567;
    expect(FORMAT_CHOICES.filter((f) => !/[ymdh]/.test(f.code)).map((f) => formatNumberAs(n, f.code))).toEqual([
      null,
      '1235',
      '1,235',
      '1,234.57',
      '123457%',
      '123456.7%',
      '$1,234.57',
      '€1,234.57',
      '£1,234.57',
      '¥1,235',
    ]);
    // 31 January 2027 at 13:30 through each date format offered, which each label shows.
    const when = 46418 + 13.5 / 24;
    for (const f of FORMAT_CHOICES.filter((f) => /[ymdh]/.test(f.code))) expect(formatNumberAs(when, f.code)).toBe(f.label);
    expect(formatNumberAs(0.125, '0%')).toBe('13%');
    expect(formatNumberAs(0.1234, '0.0%')).toBe('12.3%');
  });

  it('rounds half away from zero as written, and puts the sign before the symbol', () => {
    expect(formatNumberAs(1.005, '#,##0.00')).toBe('1.01');
    expect(formatNumberAs(2.5, '0')).toBe('3');
    expect(formatNumberAs(-2.5, '0')).toBe('-3');
    expect(formatNumberAs(-1234.5, '$#,##0.00')).toBe('-$1,234.50');
    // Rounded to nothing, a negative shows no sign.
    expect(formatNumberAs(-0.001, '0.00')).toBe('0.00');
    expect(formatNumberAs(Infinity, '0')).toBeNull();
    // A finite number scaled past a double shows as it would without a format, not as ∞.
    expect(formatNumberAs(1e307, '0.00%')).toBeNull();
    expect(formatNumberAs(1e307, '#,##0.00')).toBeNull();
    // A whole number with nothing to round keeps every digit.
    expect(formatNumberAs(1234567890123456, '0')).toBe('1234567890123456');
    expect(formatNumberAs(1234567890123456, '#,##0')).toBe('1,234,567,890,123,456');
  });

  it('reads the ways Excel writes a currency symbol, and nothing it doesn’t understand', () => {
    expect(parseFormat('\\$#,##0.00')).toEqual({ prefix: '$', grouping: true, decimals: 2, percent: false });
    expect(parseFormat('[$€-407]#,##0.00')).toMatchObject({ prefix: '€' });
    expect(parseFormat('"£"#,##0')).toMatchObject({ prefix: '£', decimals: 0 });
    expect(parseFormat('yyyy-mm-dd')).toBeNull();
    expect(parseFormat('#,##0.00;[Red]-#,##0.00')).toBeNull();
    // Date codes are for the date formats: 5 is 5 January 1900.
    expect(formatNumberAs(5, 'yyyy-mm-dd')).toBe('1900-01-05');
    expect(formatNumberAs(-1, 'yyyy-mm-dd')).toBeNull();
  });

  it('keeps only valid cells and codes, and sets or clears one', () => {
    expect(cleanFormats({ b2: '0%', $C$3: '#,##0', ZZZZ1: '0', A1: 'mm/dd', A2: 5, A3: '[Red]d' })).toEqual({ B2: '0%', C3: '#,##0', A1: 'mm/dd' });
    expect(cleanFormats({ A1: 'nope' })).toBeUndefined();
    expect(cleanFormats(['0'])).toBeUndefined();
    expect(withFormat(undefined, 'A1', '0%')).toEqual({ A1: '0%' });
    expect(withFormat({ A1: '0%' }, 'A1', '')).toBeUndefined();
    // A01 is A1, so the grid finds it.
    expect(cleanFormats({ A01: '0%', $b$0002: '0' })).toEqual({ A1: '0%', B2: '0' });
    // Off the sheet isn't a cell.
    expect(cleanFormats({ BA1: '0', A1001: '0' })).toBeUndefined();
    // As many as the sheet has cells come back whole.
    const many: Record<string, string> = {};
    for (let r = 1; r <= 1000; r++) for (const c of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U']) many[`${c}${r}`] = '0';
    expect(Object.keys(cleanFormats(many)!)).toHaveLength(21_000);
    // Several cells set or cleared in one copy.
    expect(withFormats({ A1: '0%', A2: '0%', B1: '0' }, ['A1', 'A2', 'A3'], '#,##0')).toEqual({ A1: '#,##0', A2: '#,##0', A3: '#,##0', B1: '0' });
    expect(withFormats({ A2: '0%', B1: '0' }, ['A2', 'A3'], '')).toEqual({ B1: '0' });
  });

  it('goes into a backup with its sheet and comes back checked', () => {
    const sheet = { ...newDoc('Budget', 'a,1', 1, 'sheet'), formats: { B1: '$#,##0.00' } };
    const out = toExport(sheet);
    expect(out.formats).toEqual({ B1: '$#,##0.00' });
    expect(toExport(newDoc('Doc', 'x', 1, 'doc')).formats).toBeUndefined();
    const [back] = parseArtifacts([{ ...out, formats: { B1: '$#,##0.00', B2: 'bad' } }]);
    expect(back!.formats).toEqual({ B1: '$#,##0.00' });
    // A document never carries formats, whatever the file says.
    expect(parseArtifacts([{ ...toExport(newDoc('D', 'x', 1, 'doc')), formats: { A1: '0' } }])[0]!.formats).toBeUndefined();
  });

  it('stays with a sheet that is duplicated, and is never given to a document', async () => {
    const sheet = await createDoc('Budget', 'a,1', 'sheet', { formats: { B1: '0%' } });
    expect((await getArtifact(sheet.id))?.formats).toEqual({ B1: '0%' });
    const copy = await duplicate(sheet.id);
    expect((await getArtifact(copy!.id))?.formats).toEqual({ B1: '0%' });
    const doc = await createDoc('Notes', 'x', 'doc', { formats: { B1: '0%' } });
    expect((await getArtifact(doc.id))?.formats).toBeUndefined();
  });
});
