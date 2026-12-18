import { describe, expect, it } from 'vitest';
import { answerMoney, compoundValue, detectMoney, monthlyPayment } from '../src/onebox/money';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';
import { answerList, detectList, sortItems, summarize, uniqueItems } from '../src/onebox/stats';

const list = (q: string) => {
  const i = detectList(q);
  if (!i) throw new Error(`not detected: ${q}`);
  return answerList(i);
};
const money = (q: string) => {
  const i = detectMoney(q);
  if (!i) throw new Error(`not detected: ${q}`);
  return answerMoney(i);
};

describe('statistics', () => {
  it('summarizes', () => {
    const s = summarize([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(s).toMatchObject({ count: 8, sum: 40, mean: 5, median: 4.5, modes: [4], min: 2, max: 9, range: 7, popStdev: 2 });
    expect(s.stdev).toBeCloseTo(2.13809, 5);
    expect(summarize([1, 2, 3]).modes).toEqual([]);
    expect(summarize([0.1, 0.2, 0.3]).sum).toBeCloseTo(0.6, 15);
  });

  it.each([
    ['average of 3, 5 and 10', 'Mean', '6'],
    ['what is the median of 7 1 3 9?', 'Median', '5'],
    ['mean: 1,234, 2,000', 'Mean', '1,617'],
    ['standard deviation of 2, 4, 4, 4, 5, 5, 7, 9', 'Standard deviation', '2.138089935'],
    ['sum of 1, 2, 3, 4', 'Sum', '10'],
    ['mode of 1, 2, 2, 3', 'Mode', '2'],
    ['max of -3, -1.5, -7', 'Maximum', '-1.5'],
  ])('%s', (q, name, value) => {
    const a = list(q);
    expect(a.card?.lead).toContain(name);
    expect(a.card?.headline).toBe(value);
  });

  it('gives the whole summary on request', () => {
    const a = list('stats: 1 2 3 4 100');
    expect(a.card?.headline).toBe('Mean 22');
    expect(a.card?.rows?.find((r) => r.label === 'Median')?.value).toBe('3');
  });

  it('leaves the rest alone', () => {
    expect(detectList('sum of 2 and 3')).toBeNull(); // the calculator's
    expect(detectList('what is the mean of life')).toBeNull();
    expect(detectList('average of 5')).toBeNull();
    expect(detectList('range of the Tesla Model 3')).toBeNull();
    expect(detectList('sort out my week')).toBeNull();
  });

  it('reads each number once, the same way it checks the list', () => {
    expect(detectList('mean of 10,2000')).toMatchObject({ values: [10, 2000] });
    expect(detectList('mean of 1,234, 2,000')).toMatchObject({ values: [1234, 2000] });
    expect(detectList('mean of 1,234,567 and 3')).toMatchObject({ values: [1234567, 3] });
    expect(detectList('mean of 1.5; -2 .5')).toMatchObject({ values: [1.5, -2, 0.5] });
    expect(detectList('mean of 1.2.3, 4')).toBeNull();
  });

  it('rejects a malformed list quickly', () => {
    const start = performance.now();
    expect(detectList(`mean of ${'111,'.repeat(26)}x`)).toBeNull();
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe('lists', () => {
  it('sorts and dedupes', () => {
    expect(sortItems(['pear', 'Apple', 'fig', 'item 10', 'item 9'], false, false)).toEqual(['Apple', 'fig', 'item 9', 'item 10', 'pear']);
    expect(sortItems(['10', '9', '-1', '1,000'], true, true)).toEqual(['1,000', '10', '9', '-1']);
    expect(uniqueItems(['a', 'B', 'A', ' b', 'c'])).toEqual(['a', 'B', 'c']);
  });

  it('answers', () => {
    expect(list('sort: pear, apple, fig').markdown).toBe('Sorted A to Z:\n\n```text\napple\nfig\npear\n```');
    expect(list('sort descending: 3, 10, 2').markdown).toContain('largest first');
    expect(list('sort and remove duplicates: b, a, b').markdown).toContain('a\nb\n```');
    expect(list('sort: 1,000; 9; 10').markdown).toBe('Sorted smallest first:\n\n```text\n9\n10\n1,000\n```');
    expect(list('remove duplicates: 1,000; 1,000; 9').markdown).toContain('1 duplicate; 2 left');
    expect(list('remove duplicates:\n- milk\n- eggs\n- Milk').markdown).toBe('Removed 1 duplicate; 2 left:\n\n```text\nmilk\neggs\n```');
  });
});

describe('money', () => {
  it('computes', () => {
    expect(monthlyPayment(300_000, 6.5, 360)).toBeCloseTo(1896.2, 1);
    expect(monthlyPayment(1200, 0, 12)).toBe(100);
    expect(compoundValue(10_000, 5, 10, 1)).toBeCloseTo(16288.95, 2);
    expect(compoundValue(1000, 12, 1, 12)).toBeCloseTo(1126.83, 2);
  });

  it('answers loans', () => {
    const a = money('monthly payment on a $300k mortgage at 6.5% for 30 years');
    expect(a.card?.headline).toBe('$1,896.20 / month');
    expect(a.card?.rows?.[0]).toEqual({ label: 'Payments', value: '360' });
    expect(money('€25,000 car loan at 7% apr over 60 months').card?.headline).toBe('€495.03 / month');
  });

  it('answers compound interest', () => {
    expect(money('compound interest on $10,000 at 5% for 10 years').card?.headline).toBe('$16,288.95');
    expect(money('how much will £1000 invested at 12% for 1 year compounded monthly be worth').card?.headline).toBe('£1,126.83');
    // An APY already includes compounding.
    const apy = money('compound interest on $1000 at 12% apy compounded monthly for 1 year');
    expect(apy.card?.headline).toBe('$1,120.00');
    expect(apy.card?.lead).toBe('$1,000.00 at 12% APY for 1 year');
    expect(money('compound interest on $1000 at 12% apr compounded monthly for 1 year').card?.headline).toBe('$1,126.83');
    expect(detectMoney('$1000 at 5% for 2 years')).toBeNull();
  });

  it('splits bills, rounding shares up', () => {
    expect(money('split $120 between 4 people with a 20% tip').card?.headline).toBe('$36.00 each');
    expect(money('split the bill of 100 3 ways').card?.headline).toBe('33.34 each');
    // Same wording either side of the limit: two people is a split, one isn't.
    expect(detectMoney('split $100 2 ways')).not.toBeNull();
    expect(detectMoney('split $100 1 ways')).toBeNull();
  });

  it('routes before the currency converter and calculator', () => {
    expect(route('split $120 between 4 people', DEFAULT_TOOLS)?.tool).toBe('money');
    expect(route('average of 3, 5 and 10', DEFAULT_TOOLS)?.tool).toBe('stats');
    expect(route(`mean of ${Array.from({ length: 200 }, (_, i) => i).join(', ')}`, DEFAULT_TOOLS)?.tool).toBe('stats');
    expect(route('100 usd to eur', DEFAULT_TOOLS)?.tool).toBe('currency');
  });
});
