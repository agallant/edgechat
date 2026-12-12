import { describe, expect, it } from 'vitest';
import {
  answerNumbers,
  checkIban,
  detectNumbers,
  fromRoman,
  gcd,
  isbnValid,
  lcm,
  luhnValid,
  numberToWords,
  primeFactors,
  toRoman,
} from '../src/onebox/numbers';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

const answer = (q: string) => {
  const intent = detectNumbers(q);
  if (!intent) throw new Error(`not detected: ${q}`);
  return answerNumbers(intent);
};

describe('number bases', () => {
  it.each([
    ['255 in hex', 'FF'],
    ['what is 255 in binary?', '11111111'],
    ['0xff to decimal', '255'],
    ['0b1010 in octal', '12'],
    ['1010 binary to decimal', '10'],
    ['ff from hex to binary', '11111111'],
    ['convert 777 octal to hex', '1FF'],
    ['18446744073709551615 in hex', 'FFFFFFFFFFFFFFFF'],
  ])('%s → %s', (q, want) => {
    expect(answer(q).card?.headline).toBe(want);
  });

  it('shows the other bases too', () => {
    const rows = answer('255 in hex').card?.rows;
    expect(rows).toEqual([
      { label: 'Binary', value: '11111111' },
      { label: 'Octal', value: '377' },
    ]);
  });

  it('rejects digits the base does not have, and non-questions', () => {
    expect(detectNumbers('1020 binary to decimal')).toBeNull();
    expect(detectNumbers('0xff in binary')).not.toBeNull();
    expect(detectNumbers('0b12 in hex')).toBeNull();
    expect(detectNumbers('0x10 octal to hex')).toBeNull();
    expect(detectNumbers('10 in decimal')).toBeNull();
    expect(detectNumbers('I live in hex')).toBeNull();
  });
});

describe('Roman numerals', () => {
  it('converts both ways', () => {
    expect(toRoman(1994)).toBe('MCMXCIV');
    expect(toRoman(3999)).toBe('MMMCMXCIX');
    expect(fromRoman('MCMXCIV')).toBe(1994);
    expect(fromRoman('XLII')).toBe(42);
    for (let n = 1; n < 4000; n++) expect(fromRoman(toRoman(n))).toBe(n);
  });

  it('detects the questions', () => {
    expect(answer('1994 in roman numerals').card?.headline).toBe('MCMXCIV');
    expect(answer('what is the roman numeral for 49?').card?.headline).toBe('XLIX');
    expect(answer('MCMXCIV in numbers').card?.headline).toBe('1,994');
    expect(answer('what is the roman numeral XLII').card?.headline).toBe('42');
    expect(detectNumbers('5000 in roman numerals')).toBeNull();
    expect(detectNumbers('IIII in numbers')).toBeNull();
    expect(detectNumbers('mix in numbers')).toBeNull();
    expect(answer('roman numeral mix').card?.headline).toBe('1,009');
  });
});

describe('numbers in words', () => {
  it.each([
    [0n, 'zero'],
    [7n, 'seven'],
    [42n, 'forty-two'],
    [100n, 'one hundred'],
    [1234n, 'one thousand two hundred thirty-four'],
    [1_000_001n, 'one million one'],
    [-15n, 'minus fifteen'],
    [10n ** 21n - 1n, 'nine hundred ninety-nine quintillion nine hundred ninety-nine quadrillion nine hundred ninety-nine trillion nine hundred ninety-nine billion nine hundred ninety-nine million nine hundred ninety-nine thousand nine hundred ninety-nine'],
  ])('%s', (n, want) => {
    expect(numberToWords(n)).toBe(want);
  });

  it('detects the questions', () => {
    expect(answer('1,234 in words').card?.headline).toBe('one thousand two hundred thirty-four');
    expect(answer('how do you write 90 in words?').card?.headline).toBe('ninety');
    expect(answer('spell out 12').card?.headline).toBe('twelve');
    expect(answer('write out 12').card?.headline).toBe('twelve');
    expect(answer('write 12 in words').card?.headline).toBe('twelve');
    expect(detectNumbers(`${10n ** 21n} in words`)).toBeNull();
  });
});

describe('prime factors', () => {
  it('factors', () => {
    expect(primeFactors(360)).toEqual([2, 2, 2, 3, 3, 5]);
    expect(primeFactors(97)).toEqual([97]);
    expect(primeFactors(1)).toEqual([]);
    expect(primeFactors(600851475143)).toEqual([71, 839, 1471, 6857]);
    expect(primeFactors(99999999999973)).toEqual([99999999999973]);
  });

  it('answers', () => {
    expect(answer('prime factors of 360').card?.headline).toBe('2³ × 3² × 5');
    expect(answer('factorize 1,001').markdown).toBe('1,001 = **7 × 11 × 13**');
    expect(answer('is 97 prime?').card?.headline).toBe('Yes');
    expect(answer('is 91 a prime number').card?.sub).toBe('91 = 7 × 13');
    expect(answer('is 1 prime').card?.headline).toBe('No');
    expect(answer('factor 13').markdown).toBe('13 is prime.');
    expect(detectNumbers('is 100000000000001 prime')).toBeNull();
    expect(detectNumbers('is it prime time')).toBeNull();
  });
});

describe('GCD and LCM', () => {
  it('computes', () => {
    expect(gcd(12n, 18n)).toBe(6n);
    expect(lcm(4n, 6n)).toBe(12n);
  });

  it('answers', () => {
    expect(answer('gcd of 12 and 18').card?.headline).toBe('6');
    expect(answer('what is the greatest common divisor of 48, 180 and 600?').card?.headline).toBe('12');
    expect(answer('lcm(4, 6, 8)').card?.headline).toBe('24');
    expect(answer('least common multiple of 21 and 6').card?.headline).toBe('42');
    // Beyond floating-point precision: exact all the same.
    expect(answer('lcm of 123456789012 and 987654321098').card?.headline).toBe('60,966,315,568,292,943,087,588');
    expect(detectNumbers('gcd of 12')).toBeNull();
    expect(detectNumbers('gcd of 0 and 5')).toBeNull();
  });
});

describe('check digits', () => {
  it('Luhn', () => {
    expect(luhnValid('79927398713')).toBe(true);
    expect(luhnValid('79927398710')).toBe(false);
    expect(answer('is 4111 1111 1111 1111 a valid card number?').card?.headline).toBe('Valid');
    expect(answer('luhn check 4111-1111-1111-1112').card?.headline).toBe('Not valid');
  });

  it('ISBN', () => {
    expect(isbnValid('9780306406157')).toBe(true);
    expect(isbnValid('9780306406158')).toBe(false);
    expect(isbnValid('080442957X')).toBe(true);
    expect(isbnValid('0X0442957X')).toBe(false);
    // A valid EAN-13 checksum, but not in the 978/979 ranges books use.
    expect(isbnValid('4006381333931')).toBe(false);
    expect(answer('check isbn 4006381333931').card?.sub).toBe('ISBN-13s start with 978 or 979');
    expect(answer('check isbn 9780306406158').card?.sub).toBe('the ISBN-13 check digit doesn’t match');
    expect(answer('is 978-0-306-40615-7 a valid ISBN').card?.headline).toBe('Valid');
    expect(answer('check isbn 0-8044-2957-X').card?.sub).toBe('a well-formed ISBN-10');
    expect(detectNumbers('is 12345 a valid isbn')).toBeNull();
  });

  it('IBAN', () => {
    expect(checkIban('GB82WEST12345698765432')).toEqual({ valid: true, country: 'GB' });
    expect(checkIban('DE89370400440532013000')).toEqual({ valid: true, country: 'DE' });
    expect(checkIban('GB82WEST12345698765433')).toMatchObject({ valid: false });
    expect(checkIban('GB82WEST1234569876543')).toMatchObject({ valid: false, reason: expect.stringContaining('22') });
    expect(checkIban('ZZ82WEST12345698765432')).toMatchObject({ valid: false });
    // Oman, a newer entry in the registry (its own example).
    expect(checkIban('OM810180000001299123456')).toEqual({ valid: true, country: 'OM' });
    const a = answer('is GB82 WEST 1234 5698 7654 32 a valid IBAN?');
    expect(a.card?.headline).toBe('Valid');
    expect(a.card?.lead).toBe('GB82 WEST 1234 5698 7654 32');
    // Only the length and check digits are tested, and the answer says so.
    expect(a.card?.sub).toBe('right length and check digits for a GB IBAN');
  });
});

describe('routing', () => {
  it('sends number questions to the number tools, and leaves the rest alone', () => {
    const r = (q: string) => route(q, DEFAULT_TOOLS)?.tool ?? null;
    expect(r('255 in hex')).toBe('numbers');
    expect(r('is 97 prime')).toBe('numbers');
    expect(r('gcd of 12 and 18')).toBe('numbers');
    expect(r('2+2')).toBe('calculator');
    expect(r('5 miles in km')).toBe('units');
    expect(r('what are prime numbers')).not.toBe('numbers');
    expect(route('255 in hex', { ...DEFAULT_TOOLS, offline: false })).toBeNull();
  });
});
