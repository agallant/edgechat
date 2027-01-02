import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalDateFormat, dateFromText, formatDate, parseDateFormat, partsOf, serialOf, timeFromText, weekdayOf } from '../src/sheets/dates';
import { autoFormat, display, evaluateGrid } from '../src/sheets/formula';
import { padGrid, parseRef, type Grid } from '../src/sheets/grid';
import { canonicalFormat } from '../src/sheets/numfmt';
import { fromXlsx, toXlsx, unzip, valuesGrid, zip } from '../src/sheets/xlsx';

/** Each cell's shown value, for cells given as { A1: '…' }. */
function calc(cells: Record<string, string>): (ref: string) => string {
  const g: Grid = padGrid([], 12, 6);
  for (const [ref, raw] of Object.entries(cells)) {
    const p = parseRef(ref)!;
    g[p.r]![p.c] = raw;
  }
  const v = evaluateGrid(g);
  return (ref) => {
    const p = parseRef(ref)!;
    return display(v[p.r]![p.c]!);
  };
}

const one = (formula: string, cells: Record<string, string> = {}) => calc({ ...cells, F12: formula })('F12');

afterEach(() => vi.useRealTimers());

describe('dates as serial numbers', () => {
  it('counts days as Excel does, its 29 February 1900 included', () => {
    expect(serialOf(1900, 1, 1)).toBe(1);
    expect(serialOf(1900, 2, 28)).toBe(59);
    expect(serialOf(1900, 3, 1)).toBe(61);
    expect(serialOf(2027, 1, 31)).toBe(46418);
    expect(serialOf(9999, 12, 31)).toBe(2958465);
    expect(serialOf(10000, 1, 1)).toBeNull();
    // Years below 1900 are counted from 1900, and months and days roll over.
    expect(serialOf(127, 1, 31)).toBe(46418);
    expect(serialOf(2027, 13, 1)).toBe(serialOf(2028, 1, 1));
    expect(serialOf(2027, 3, 0)).toBe(serialOf(2027, 2, 28));
    expect(partsOf(60)).toMatchObject({ y: 1900, m: 2, d: 29 });
    expect(partsOf(61)).toMatchObject({ y: 1900, m: 3, d: 1 });
    expect(partsOf(46418.75)).toEqual({ y: 2027, m: 1, d: 31, secs: 64800 });
    expect(partsOf(-1)).toBeNull();
    // 31 January 2027 is a Sunday.
    expect(weekdayOf(46418)).toBe(6);
  });

  it('reads typed dates year first, and nothing that isn’t a real day', () => {
    expect(dateFromText('2027-01-31')).toEqual({ serial: 46418, time: false });
    expect(dateFromText('2027/1/31 18:00')).toEqual({ serial: 46418.75, time: true });
    expect(dateFromText('2027-02-29')).toBeNull();
    expect(dateFromText('2028-02-29')).not.toBeNull();
    expect(dateFromText('2027-01-31 24:00')).toBeNull();
    expect(dateFromText('2027-01/31')).toBeNull();
    expect(dateFromText('1/31/2027')).toBeNull();
  });

  it('shows dates and times through format codes', () => {
    const t = 46418 + (13 * 3600 + 5 * 60 + 9) / 86400;
    expect(formatDate(t, 'yyyy-mm-dd')).toBe('2027-01-31');
    expect(formatDate(t, 'dddd, mmmm d, yy')).toBe('Sunday, January 31, 27');
    expect(formatDate(t, 'ddd d mmm')).toBe('Sun 31 Jan');
    expect(formatDate(t, 'mmmmm')).toBe('J');
    expect(formatDate(t, 'h:mm:ss AM/PM')).toBe('1:05:09 PM');
    expect(formatDate(t, 'hh:mm a/p')).toBe('01:05 p');
    // m after an hour or before seconds is minutes; elsewhere it's the month.
    expect(formatDate(t, 'm/d h:m')).toBe('1/31 13:5');
    expect(formatDate(t, 'mm:ss')).toBe('05:09');
    expect(formatDate(t, '[$-409]d "de" mmmm')).toBe('31 de January');
    // Minutes round when seconds don't show.
    expect(formatDate(46418 + 86399.6 / 86400, 'yyyy-mm-dd h:mm')).toBe('2027-02-01 0:00');
    expect(formatDate(46418, '0.00')).toBeNull();
    expect(parseDateFormat('[Red]yyyy')).toBeNull();
    expect(parseDateFormat('[h]:mm')).toBeNull();
    expect(parseDateFormat('AM/PM')).toBeNull();
    expect(canonicalDateFormat('YYYY-MM-DD')).toBe('yyyy-mm-dd');
    expect(canonicalFormat('[$-409]d "de" mmmm')).toBe('d "de" mmmm');
  });
});

describe('the edges of dates', () => {
  it('keeps Excel’s 29 February 1900 as serial 60 both ways', () => {
    expect(serialOf(1900, 2, 29)).toBe(60);
    expect(serialOf(1900, 3, 0)).toBe(60);
    expect(serialOf(1900, 2, 30)).toBe(61);
    expect(dateFromText('1900-02-29')?.serial).toBe(60);
    expect(one('=EDATE(60,0)')).toBe('60');
    expect(one('=EOMONTH(40,0)')).toBe('60');
    expect(one('=DATE(1900,2,29)')).toBe('60');
  });

  it('shows the day a serial is in, and its weekday, at the precision the format shows', () => {
    const late = 46418 + 86399.6 / 86400;
    expect(formatDate(late, 'yyyy-mm-dd')).toBe('2027-01-31');
    expect(formatDate(late, 'dddd yyyy-mm-dd')).toBe('Sunday 2027-01-31');
    expect(formatDate(late, 'dddd yyyy-mm-dd h:mm:ss')).toBe('Monday 2027-02-01 0:00:00');
    expect(formatDate(late, 'dddd h:mm')).toBe('Monday 0:00');
  });

  it('counts a date minus a date as days, and a date plus days as a date', () => {
    expect(autoFormat('=DATE(2027,1,1)-DATE(2026,1,1)')).toBeUndefined();
    expect(autoFormat('=TODAY()-A1+7')).toBe('yyyy-mm-dd');
    expect(autoFormat('=TODAY()-A1-DATE(2026,1,1)')).toBeUndefined();
    expect(autoFormat('=(DATE(2027,1,1)-TODAY())*2')).toBeUndefined();
    expect(autoFormat('=DATE(2027,1,1)-7')).toBe('yyyy-mm-dd');
    expect(autoFormat('=7+DATE(2027,1,1)')).toBe('yyyy-mm-dd');
    expect(autoFormat('=7-DATE(2027,1,1)')).toBeUndefined();
  });

  it('reads times typed as hours and minutes, and gives them back from a file of values', () => {
    expect(timeFromText('14:30')).toEqual({ serial: 14.5 / 24, seconds: false });
    expect(timeFromText('9:05:30')?.seconds).toBe(true);
    expect(timeFromText('24:00')).toBeNull();
    expect(one('=A1*24', { A1: '12:00' })).toBe('12');
    expect(autoFormat('12:00:30')).toBe('h:mm:ss');
    const csv = valuesGrid([['0.5']], undefined, { A1: 'h:mm' });
    expect(csv).toEqual([['12:00:00']]);
    expect(one('=A1+0', { A1: csv[0]![0]! })).toBe('0.5');
  });

  it('writes the fields a format shows, not letters escaped in it, to a file of values', () => {
    expect(valuesGrid([['46418.5', '0.5']], undefined, { A1: 'yyyy-mm-dd \\h', B1: 'h:mm \\d' })).toEqual([['2027-01-31', '12:00:00']]);
  });

  it('gives TIME too large to count #NUM!', () => {
    expect(one('=TIME(1E+308,0,0)')).toBe('#NUM!');
  });
});

describe('date functions', () => {
  it('builds and takes apart dates', () => {
    expect(one('=DATE(2027,1,31)')).toBe('46418');
    expect(one('=DATE(2027,14,1)')).toBe(one('=DATE(2028,2,1)'));
    expect(one('=DATE(10000,1,1)')).toBe('#NUM!');
    expect(one('=YEAR(A1)&"-"&MONTH(A1)&"-"&DAY(A1)', { A1: '2027-01-31' })).toBe('2027-1-31');
    expect(one('=YEAR("2027-06-15")')).toBe('2027');
    expect(one('=DATEVALUE("2027-01-31")')).toBe('46418');
    expect(one('=DATEVALUE(5)')).toBe('#VALUE!');
    expect(one('=TIME(18,0,0)')).toBe('0.75');
    expect(one('=YEAR(-1)')).toBe('#NUM!');
    expect(one('=YEAR("soon")')).toBe('#VALUE!');
  });

  it('knows today by this device’s calendar', () => {
    vi.useFakeTimers({ now: new Date(2027, 0, 31, 18, 0, 0) });
    expect(one('=TODAY()')).toBe('46418');
    expect(one('=NOW()')).toBe('46418.75');
  });

  it('counts weekdays, months and days between dates', () => {
    const at = { A1: '2027-01-31', A2: '2027-03-15' };
    expect(one('=WEEKDAY(A1)', at)).toBe('1');
    expect(one('=WEEKDAY(A1,2)', at)).toBe('7');
    expect(one('=WEEKDAY(A1,3)', at)).toBe('6');
    expect(one('=WEEKDAY(A1,9)', at)).toBe('#NUM!');
    expect(one('=DAYS(A2,A1)', at)).toBe('43');
    expect(one('=A2-A1', at)).toBe('43');
    expect(one('=EDATE(A1,1)', at)).toBe(String(serialOf(2027, 2, 28)));
    expect(one('=EDATE(A1,-13)', at)).toBe(String(serialOf(2025, 12, 31)));
    expect(one('=EOMONTH(A1,1)', at)).toBe(String(serialOf(2027, 2, 28)));
    expect(one('=EOMONTH("2028-01-10",1)')).toBe(String(serialOf(2028, 2, 29)));
  });

  it('works out DATEDIF in each unit', () => {
    const d = (a: string, b: string, u: string) => one(`=DATEDIF("${a}","${b}","${u}")`);
    expect(d('2020-05-20', '2027-01-10', 'Y')).toBe('6');
    expect(d('2020-05-20', '2027-01-10', 'M')).toBe('79');
    expect(d('2020-05-20', '2027-01-10', 'YM')).toBe('7');
    expect(d('2020-05-20', '2027-01-10', 'MD')).toBe('21');
    expect(d('2020-05-20', '2027-01-10', 'YD')).toBe('235');
    expect(d('2027-01-01', '2027-01-31', 'D')).toBe('30');
    expect(d('2027-01-31', '2027-03-01', 'M')).toBe('1');
    expect(d('2024-02-29', '2025-02-28', 'Y')).toBe('0');
    expect(d('2024-02-29', '2025-03-01', 'Y')).toBe('1');
    expect(d('2027-02-01', '2027-01-01', 'D')).toBe('#NUM!');
    expect(d('2027-01-01', '2027-02-01', 'W')).toBe('#NUM!');
  });

  it('counts working days and steps over weekends and holidays', () => {
    const cells = { A1: '2027-01-01', A2: '2027-01-31', B1: '2027-01-18', B2: '2027-01-23', B3: '' };
    // January 2027 has 21 weekdays; the 18th is a Monday, the 23rd a Saturday.
    expect(one('=NETWORKDAYS(A1,A2)', cells)).toBe('21');
    expect(one('=NETWORKDAYS(A1,A2,B1:B3)', cells)).toBe('20');
    expect(one('=NETWORKDAYS(A2,A1)', cells)).toBe('-21');
    expect(one('=NETWORKDAYS(A2,A2)', cells)).toBe('0');
    expect(one('=NETWORKDAYS("2027-01-04","2037-01-04")')).toBe('2610');
    // Friday 1 January, 5 working days on: Friday 8th; back 1 from Monday 4th: Friday 1st.
    expect(one('=WORKDAY(A1,5)', cells)).toBe(String(serialOf(2027, 1, 8)));
    expect(one('=WORKDAY("2027-01-04",-1)')).toBe(String(serialOf(2027, 1, 1)));
    expect(one('=WORKDAY("2027-01-15",1,B1)', cells)).toBe(String(serialOf(2027, 1, 19)));
    // 2027 has 261 weekdays, the 1st one of them.
    expect(one('=WORKDAY(A1,260)', cells)).toBe(String(serialOf(2027, 12, 31)));
    expect(one('=WORKDAY(A1,261)', cells)).toBe(String(serialOf(2028, 1, 3)));
    expect(one('=WORKDAY(A1,-261)', cells)).toBe(String(serialOf(2026, 1, 1)));
    expect(one('=WORKDAY(A1,99999999)', cells)).toBe('#NUM!');
  });

  it('shows date results and typed dates as dates when the cell has no format', () => {
    expect(autoFormat('2027-01-31')).toBe('yyyy-mm-dd');
    expect(autoFormat('2027-01-31 08:15')).toBe('yyyy-mm-dd h:mm');
    expect(autoFormat('=TODAY()')).toBe('yyyy-mm-dd');
    expect(autoFormat('=edate(A1,3)')).toBe('yyyy-mm-dd');
    expect(autoFormat('=DATE(2027,1,1)+7-1')).toBe('yyyy-mm-dd');
    expect(autoFormat('=NOW()')).toBe('yyyy-mm-dd h:mm');
    expect(autoFormat('=DATE(2027,1,1)*2')).toBeUndefined();
    expect(autoFormat('=YEAR(A1)')).toBeUndefined();
    expect(autoFormat('=DAYS(A2,A1)')).toBeUndefined();
    expect(autoFormat('=DATE(')).toBeUndefined();
    expect(autoFormat('2027')).toBeUndefined();
    expect(autoFormat('Jan 31')).toBeUndefined();
  });

  it('writes dates year first in files of values (CSV), other numbers as they are', () => {
    const grid = [['2027-01-31', '=A1+1', '2027-01-31 18:00', '46418', '=YEAR(A1)', '46418.5']];
    expect(valuesGrid(grid, undefined, { D1: 'd mmm yyyy', F1: 'h:mm AM/PM' })).toEqual([['2027-01-31', '46419', '2027-01-31 18:00:00', '2027-01-31', '2027', '12:00:00']]);
  });

  it('writes dates into Excel files as dates', async () => {
    const back = await fromXlsx(toXlsx([['2027-01-31', '=EDATE(A1,1)', '=YEAR(A1)']]), { rows: 10, cols: 10 });
    expect(back.grid).toEqual([['46418', '=EDATE(A1,1)', '=YEAR(A1)']]);
    expect(back.formats).toEqual({ A1: 'yyyy-mm-dd', B1: 'yyyy-mm-dd' });
  });
});

describe('lookups', () => {
  const table = { A1: 'apple', A2: 'Banana', A3: 'cherry', A4: '10', A5: '20', B1: '1.5', B2: '0.5', B3: '4', B4: 'ten', B5: 'twenty', D1: 'x', E1: 'y', F1: 'z' };

  it('finds with XLOOKUP, exactly, approximately, with wildcards, from either end', () => {
    expect(one('=XLOOKUP("banana",A1:A5,B1:B5)', table)).toBe('0.5');
    expect(one('=XLOOKUP("kiwi",A1:A5,B1:B5)', table)).toBe('#N/A');
    expect(one('=XLOOKUP("kiwi",A1:A5,B1:B5,"none")', table)).toBe('none');
    expect(one('=XLOOKUP(15,A1:A5,B1:B5,,-1)', table)).toBe('ten');
    expect(one('=XLOOKUP(15,A1:A5,B1:B5,,1)', table)).toBe('twenty');
    expect(one('=XLOOKUP(25,A1:A5,B1:B5,"-",1)', table)).toBe('-');
    expect(one('=XLOOKUP("ch*",A1:A5,B1:B5,,2)', table)).toBe('4');
    expect(one('=XLOOKUP("ch*",A1:A5,B1:B5)', table)).toBe('#N/A');
    expect(one('=XLOOKUP("?",D1:F1,D1:F1,,2,-1)', table)).toBe('z');
    // Across a row, returning from another row.
    expect(one('=XLOOKUP("y",D1:F1,A1:C1)', table)).toBe('1.5');
    expect(one('=XLOOKUP("apple",A1:A5,B1:B4)', table)).toBe('#VALUE!');
    expect(one('=XLOOKUP("apple",A1:B5,B1:C5)', table)).toBe('#VALUE!');
    expect(one('=XLOOKUP("apple",A1:A5,B1:B5,,5)', table)).toBe('#VALUE!');
  });

  it('finds positions with MATCH and cells with INDEX', () => {
    const sorted = { A1: '1', A2: '3', A3: '5', A4: '7', B1: '9', B2: '6', B3: '2' };
    expect(one('=MATCH(5,A1:A4,0)', sorted)).toBe('3');
    expect(one('=MATCH(4,A1:A4)', sorted)).toBe('2');
    expect(one('=MATCH(0,A1:A4)', sorted)).toBe('#N/A');
    expect(one('=MATCH(9,A1:A4,1)', sorted)).toBe('4');
    expect(one('=MATCH(5,B1:B3,-1)', sorted)).toBe('2');
    expect(one('=MATCH("b*",A1:A5,0)', table)).toBe('2');
    expect(one('=INDEX(A1:B5,2,2)', table)).toBe('0.5');
    expect(one('=INDEX(A1:A5,3)', table)).toBe('cherry');
    expect(one('=INDEX(D1:F1,3)', table)).toBe('z');
    expect(one('=INDEX(A1:B5,6,1)', table)).toBe('#REF!');
    expect(one('=INDEX(A1:B5,MATCH("cherry",A1:A5,0),2)', table)).toBe('4');
    expect(one('=INDEX(A1,1,1)', table)).toBe('apple');
  });

  it('passes on an error in place of a range, and finds a blank cell for a value left out', () => {
    expect(one('=XLOOKUP(1,#REF!,B1,"none")', table)).toBe('#REF!');
    expect(one('=XLOOKUP(1,A1,#REF!,"none")', table)).toBe('#REF!');
    expect(one('=MATCH(1,#REF!,0)', table)).toBe('#REF!');
    expect(one('=XLOOKUP("kiwi",A1:A5,B1:B5,"none")', table)).toBe('none');
    expect(one('=XLOOKUP(,A1:A3,B1:B3)', { A1: 'one', A3: 'three', B1: 'x', B2: 'blank', B3: 'z' })).toBe('blank');
  });

  it('finds TRUE and FALSE in a sorted list', () => {
    expect(one('=MATCH(TRUE,A1:A2)', { A1: 'FALSE', A2: 'TRUE' })).toBe('2');
    expect(one('=MATCH(FALSE,A1:A2)', { A1: 'FALSE', A2: 'TRUE' })).toBe('1');
  });

  it('takes a result IF leaves out as 0', () => {
    expect(one('=IF(TRUE,,5)')).toBe('0');
    expect(one('=IF(FALSE,5,)')).toBe('0');
    expect(one('=COUNT(IF(TRUE,,5))')).toBe('1');
    expect(one('=IF(FALSE,5)')).toBe('FALSE');
  });

  it('names nested newer functions in Excel files, and keeps a sheet that starts like a prefix', async () => {
    const grid = [['=CONCAT(CONCAT("a","b"),"c")', '=XLOOKUP(1,A2:A3,XLOOKUP(2,B2:B3,C2:C3))']];
    const bytes = toXlsx(grid);
    const sheet = new TextDecoder().decode((await unzip(bytes)).get('xl/worksheets/sheet1.xml'));
    expect(sheet).toContain('<f>_xlfn.CONCAT(_xlfn.CONCAT(&quot;a&quot;,&quot;b&quot;),&quot;c&quot;)</f>');
    expect(sheet).toContain('<f>_xlfn.XLOOKUP(1,A2:A3,_xlfn.XLOOKUP(2,B2:B3,C2:C3))</f>');
    expect((await fromXlsx(bytes, { rows: 10, cols: 10 })).grid[0]).toEqual(grid[0]);
    const enc = new TextEncoder();
    const book = zip(
      Object.entries({
        'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><f>_xlfn.Data!A1+_xlfn.DAYS(1,2)</f></c></row></sheetData></worksheet>',
      }).map(([name, s]) => ({ name, data: enc.encode(s) })),
    );
    expect((await fromXlsx(book, { rows: 10, cols: 10 })).grid[0]).toEqual(['=_xlfn.Data!A1+DAYS(1,2)']);
  });

  it('moves dates from a workbook that counts from 1904 onto the 1900 count, times alone as they are', async () => {
    const enc = new TextEncoder();
    const bookOf = (pr: string) =>
      zip(
        Object.entries({
          'xl/workbook.xml': `<workbook>${pr}<sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          'xl/_rels/workbook.xml.rels':
            '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://x/relationships/styles" Target="styles.xml"/></Relationships>',
          'xl/styles.xml':
            '<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="h:mm"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>',
          'xl/worksheets/sheet1.xml':
            '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>44956</v></c><c r="B1" s="2"><v>0.5</v></c><c r="C1"><v>44956</v></c><c r="D1" s="1"><f>A1+1</f><v>44957</v></c></row></sheetData></worksheet>',
        }).map(([name, s]) => ({ name, data: enc.encode(s) })),
      );
    expect((await fromXlsx(bookOf('<workbookPr date1904="1"/>'), { rows: 10, cols: 10 })).grid[0]).toEqual(['46418', '0.5', '44956', '=A1+1']);
    expect((await fromXlsx(bookOf('<workbookPr date1904="false"/>'), { rows: 10, cols: 10 })).grid[0]).toEqual(['44956', '0.5', '44956', '=A1+1']);
  });

  it('names newer functions in Excel files the way Excel needs, and reads them back plain', async () => {
    const grid = [['=XLOOKUP(1,A2:A3,B2:B3)', '=concat("DAYS(x)";B1)', `='XLOOKUP(s'!A1+DAYS(A2,A3)`, '=MYXLOOKUP(1)']];
    const bytes = toXlsx(grid);
    const sheet = new TextDecoder().decode((await unzip(bytes)).get('xl/worksheets/sheet1.xml'));
    expect(sheet).toContain('<f>_xlfn.XLOOKUP(1,A2:A3,B2:B3)</f>');
    expect(sheet).toContain('<f>_xlfn.CONCAT(&quot;DAYS(x)&quot;,B1)</f>');
    expect(sheet).toContain(`<f>'XLOOKUP(s'!A1+_xlfn.DAYS(A2,A3)</f>`);
    expect(sheet).toContain('<f>MYXLOOKUP(1)</f>');
    const back = await fromXlsx(bytes, { rows: 10, cols: 10 });
    expect(back.grid[0]).toEqual(['=XLOOKUP(1,A2:A3,B2:B3)', '=CONCAT("DAYS(x)",B1)', `='XLOOKUP(s'!A1+DAYS(A2,A3)`, '=MYXLOOKUP(1)']);
  });
});
