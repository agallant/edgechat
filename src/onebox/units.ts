/**
 * Unit conversion for questions like "5 km in miles", "72f to c" or "how many ounces in a pound".
 * Every unit is defined by a factor to its category's base unit (temperature has offsets).
 */
import { escapeRegExp } from './regex';

interface Unit {
  category: string;
  /** Multiply by this to get the base unit. */
  factor: number;
  /** Display name (plural). */
  name: string;
  /** Temperatures: value in base (kelvin) = (v + offset) * factor. */
  offset?: number;
}

const U: Record<string, Unit> = {};

function def(category: string, factor: number, name: string, aliases: string[], offset?: number): void {
  const unit: Unit = { category, factor, name, offset };
  for (const a of aliases) U[a] = unit;
}

// Length (metres)
def('length', 1e-3, 'millimetres', ['mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres']);
def('length', 1e-2, 'centimetres', ['cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres']);
def('length', 1, 'metres', ['m', 'meter', 'meters', 'metre', 'metres']);
def('length', 1000, 'kilometres', ['km', 'kms', 'kilometer', 'kilometers', 'kilometre', 'kilometres']);
def('length', 0.0254, 'inches', ['in', 'inch', 'inches', '"']);
def('length', 0.3048, 'feet', ['ft', 'foot', 'feet', "'"]);
def('length', 0.9144, 'yards', ['yd', 'yds', 'yard', 'yards']);
def('length', 1609.344, 'miles', ['mi', 'mile', 'miles']);
def('length', 1852, 'nautical miles', ['nmi', 'nautical mile', 'nautical miles']);
// Mass (grams)
def('mass', 1e-3, 'milligrams', ['mg', 'milligram', 'milligrams']);
def('mass', 1, 'grams', ['g', 'gram', 'grams', 'gr']);
def('mass', 1000, 'kilograms', ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms']);
def('mass', 1e6, 'tonnes', ['t', 'tonne', 'tonnes', 'metric ton', 'metric tons']);
def('mass', 28.349523125, 'ounces', ['oz', 'ounce', 'ounces']);
def('mass', 453.59237, 'pounds', ['lb', 'lbs', 'pound', 'pounds']);
def('mass', 6350.29318, 'stone', ['st', 'stone', 'stones']);
// Volume (litres)
def('volume', 1e-3, 'millilitres', ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres']);
def('volume', 1, 'litres', ['l', 'liter', 'liters', 'litre', 'litres']);
def('volume', 0.00492892159375, 'teaspoons', ['tsp', 'teaspoon', 'teaspoons']);
def('volume', 0.01478676478125, 'tablespoons', ['tbsp', 'tablespoon', 'tablespoons']);
def('volume', 0.0295735295625, 'fluid ounces', ['fl oz', 'floz', 'fluid ounce', 'fluid ounces']);
def('volume', 0.2365882365, 'cups', ['cup', 'cups']);
def('volume', 0.473176473, 'pints', ['pt', 'pint', 'pints']);
def('volume', 0.946352946, 'quarts', ['qt', 'quart', 'quarts']);
def('volume', 3.785411784, 'gallons', ['gal', 'gallon', 'gallons']);
// Temperature (kelvin)
def('temperature', 1, 'kelvin', ['k', 'kelvin', 'kelvins']);
def('temperature', 1, '°C', ['c', '°c', 'celsius', 'centigrade', 'degrees c', 'degrees celsius'], 273.15);
def('temperature', 5 / 9, '°F', ['f', '°f', 'fahrenheit', 'degrees f', 'degrees fahrenheit'], 459.67);
// Speed (m/s)
def('speed', 1, 'metres per second', ['m/s', 'mps', 'meters per second', 'metres per second']);
def('speed', 1000 / 3600, 'km/h', ['km/h', 'kmh', 'kph', 'kmph', 'kilometers per hour', 'kilometres per hour']);
def('speed', 1609.344 / 3600, 'mph', ['mph', 'miles per hour']);
def('speed', 1852 / 3600, 'knots', ['kn', 'kt', 'knot', 'knots']);
// Area (m²)
def('area', 1, 'square metres', ['m2', 'm²', 'sq m', 'square meter', 'square meters', 'square metre', 'square metres']);
def('area', 0.09290304, 'square feet', ['ft2', 'ft²', 'sq ft', 'square foot', 'square feet']);
def('area', 1e6, 'square kilometres', ['km2', 'km²', 'sq km', 'square kilometer', 'square kilometers', 'square kilometre', 'square kilometres']);
def('area', 2589988.110336, 'square miles', ['mi2', 'mi²', 'sq mi', 'square mile', 'square miles']);
def('area', 4046.8564224, 'acres', ['ac', 'acre', 'acres']);
def('area', 10000, 'hectares', ['ha', 'hectare', 'hectares']);
// Data (bytes)
def('data', 1, 'bytes', ['b', 'byte', 'bytes']);
def('data', 1e3, 'kilobytes', ['kb', 'kilobyte', 'kilobytes']);
def('data', 1e6, 'megabytes', ['mb', 'megabyte', 'megabytes']);
def('data', 1e9, 'gigabytes', ['gb', 'gigabyte', 'gigabytes']);
def('data', 1e12, 'terabytes', ['tb', 'terabyte', 'terabytes']);
def('data', 1024, 'kibibytes', ['kib', 'kibibyte', 'kibibytes']);
def('data', 1024 ** 2, 'mebibytes', ['mib', 'mebibyte', 'mebibytes']);
def('data', 1024 ** 3, 'gibibytes', ['gib', 'gibibyte', 'gibibytes']);
// Time (seconds)
def('time', 1e-3, 'milliseconds', ['ms', 'millisecond', 'milliseconds']);
def('time', 1, 'seconds', ['s', 'sec', 'secs', 'second', 'seconds']);
def('time', 60, 'minutes', ['min', 'mins', 'minute', 'minutes']);
def('time', 3600, 'hours', ['h', 'hr', 'hrs', 'hour', 'hours']);
def('time', 86400, 'days', ['d', 'day', 'days']);
def('time', 604800, 'weeks', ['wk', 'wks', 'week', 'weeks']);
def('time', 31557600, 'years', ['yr', 'yrs', 'year', 'years']);

const UNIT_NAMES = Object.keys(U)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|');

const NUM = '(-?\\d[\\d,]*(?:\\.\\d+)?|-?\\.\\d+)';
const FROM_TO = new RegExp(
  `^(?:(?:convert|what(?:'s| is)|how (?:much|many) is)\\s+)?${NUM}\\s*(?:degrees\\s+)?(${UNIT_NAMES})\\s+(?:to|in|into|as|=|in to)\\s+(?:degrees\\s+)?(${UNIT_NAMES})$`,
  'i',
);
const HOW_MANY = new RegExp(
  `^how many\\s+(${UNIT_NAMES})\\s+(?:are\\s+)?(?:in|per)\\s+(?:an?|one|${NUM})?\\s*(${UNIT_NAMES})$`,
  'i',
);

export interface Conversion {
  value: number;
  from: string;
  to: string;
  result: number;
  fromName: string;
  toName: string;
}

function lookup(name: string): Unit | undefined {
  const key = name.toLowerCase().replace(/\s+/g, ' ');
  return U[key];
}

export function convert(value: number, from: string, to: string): number | null {
  const a = lookup(from);
  const b = lookup(to);
  if (!a || !b || a.category !== b.category) return null;
  const base = (value + (a.offset ?? 0)) * a.factor;
  return base / b.factor - (b.offset ?? 0);
}

export function detectConversion(message: string): Conversion | null {
  const text = message.trim().replace(/[?.!]+$/, '').trim();
  let value: number;
  let from: string;
  let to: string;
  const m = FROM_TO.exec(text);
  if (m) {
    value = Number(m[1]?.replace(/,/g, ''));
    from = m[2] ?? '';
    to = m[3] ?? '';
  } else {
    const h = HOW_MANY.exec(text);
    if (!h) return null;
    to = h[1] ?? '';
    value = h[2] ? Number(h[2].replace(/,/g, '')) : 1;
    from = h[3] ?? '';
  }
  const a = lookup(from);
  const b = lookup(to);
  if (!a || !b || a === b) return null;
  const result = convert(value, from, to);
  if (result === null || !Number.isFinite(value)) return null;
  return { value, from, to, result, fromName: a.name, toName: b.name };
}
