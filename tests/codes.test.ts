import { describe, expect, it, vi } from 'vitest';
import { answerCode, countryByName, currencyByName, detectCode, flag } from '../src/onebox/codes';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

describe('ISO codes', () => {
  it('finds countries and currencies by name', () => {
    expect(countryByName('Germany')).toBe('DE');
    expect(countryByName('the UK')).toBe('GB');
    expect(countryByName('Côte d’Ivoire')).toBe('CI');
    expect(countryByName('Atlantis')).toBeNull();
    expect(countryByName('Bosnia and Herzegovina')).toBe('BA');
    expect(countryByName('Myanmar')).toBe('MM');
    expect(countryByName('Saint Lucia')).toBe('LC');
    expect(countryByName('Turkey')).toBe('TR');
    expect(currencyByName('Japanese yen')).toBe('JPY');
    expect(currencyByName('euros')).toBe('EUR');
    expect(currencyByName('Swiss franc')).toBe('CHF');
    expect(currencyByName('space credits')).toBeNull();
  });

  it.each([
    ['what country is NZ', { kind: 'country', code: 'NZ', name: 'New Zealand' }],
    ['country code de', { kind: 'country', code: 'DE', name: 'Germany' }],
    ['ISO code for Japan', { kind: 'country', code: 'JP', name: 'Japan' }],
    ['two-letter code of Brazil?', { kind: 'country', code: 'BR', name: 'Brazil' }],
    ['what currency is CHF', { kind: 'currency', code: 'CHF', name: 'Swiss Franc' }],
    ['currency code for the Japanese yen', { kind: 'currency', code: 'JPY', name: 'Japanese Yen' }],
    ['ISO code for the euro', { kind: 'currency', code: 'EUR', name: 'Euro' }],
  ])('%s', (q, want) => {
    expect(detectCode(q)).toEqual(want);
  });

  it('leaves the rest alone', () => {
    expect(detectCode('country code for Japan')).toBeNull(); // the phone prefix, not in Intl
    expect(detectCode('what country is ZZ')).toBeNull();
    expect(detectCode('what country is DD')).toBeNull();
    expect(detectCode('what country is EU')).toBeNull();
    expect(detectCode('what currency is QQQ')).toBeNull();
    expect(detectCode('what country is best')).toBeNull();
  });

  it('skips user-assigned country codes and withdrawn currencies', () => {
    expect(detectCode('what country is XK')).toBeNull(); // Kosovo: user-assigned, not ISO 3166-1
    expect(detectCode('what country is QM')).toBeNull();
    expect(detectCode('what currency is HRK')).toBeNull(); // the kuna, withdrawn in 2023
    expect(detectCode('what currency is VEF')).toBeNull(); // named with a date range
    expect(detectCode('what country is NZ')?.code).toBe('NZ');
    expect(detectCode('what currency is CHF')?.code).toBe('CHF');
  });

  it('keeps currency qualifiers', async () => {
    // A qualified name never falls back to the plain currency.
    expect(currencyByName('US Dollar (Next day)')).toBeNull();
    expect(currencyByName('US dollar')).toBe('USD');
    // Where the browser lists USN, the qualified name finds it.
    vi.resetModules();
    const real = Intl.supportedValuesOf;
    const spy = vi.spyOn(Intl, 'supportedValuesOf').mockImplementation((k) => (k === 'currency' ? [...real(k), 'USN'] : real(k)));
    try {
      const fresh = await import('../src/onebox/codes');
      expect(fresh.currencyByName('US Dollar (Next day)')).toBe('USN');
      expect(fresh.currencyByName('US Dollar')).toBe('USD');
    } finally {
      spy.mockRestore();
    }
  });

  it('answers with a flag', () => {
    expect(flag('fr')).toBe('🇫🇷');
    expect(answerCode({ kind: 'country', code: 'FR', name: 'France' }).card?.headline).toBe('🇫🇷 FR');
    expect(route('what currency is JPY', DEFAULT_TOOLS)?.tool).toBe('codes');
  });
});
