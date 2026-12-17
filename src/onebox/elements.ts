/**
 * The periodic table, bundled: an element's number, symbol, mass and group ("what is element 79",
 * "atomic mass of iron", "what element is Na"), and the molar mass of a chemical formula
 * ("molar mass of H2SO4", "Ca(OH)2 molar mass"). Masses are IUPAC standard atomic weights
 * (abridged, 2021); for elements with no stable isotope, the mass number of the longest-lived one.
 */
import { formatNumber } from './calc';
import type { ToolAnswer } from './types';

export interface Element {
  number: number;
  symbol: string;
  name: string;
  mass: number;
  /** True when the mass is the mass number of the longest-lived isotope. */
  unstable: boolean;
  category: string;
}

// number is the position in the list. Mass in brackets: no stable isotope.
const DATA = `H Hydrogen 1.008 n|He Helium 4.0026 g|Li Lithium 6.94 a|Be Beryllium 9.0122 e|B Boron 10.81 m|C Carbon 12.011 n|N Nitrogen 14.007 n|O Oxygen 15.999 n|F Fluorine 18.998 h|Ne Neon 20.180 g|Na Sodium 22.990 a|Mg Magnesium 24.305 e|Al Aluminium 26.982 p|Si Silicon 28.085 m|P Phosphorus 30.974 n|S Sulfur 32.06 n|Cl Chlorine 35.45 h|Ar Argon 39.95 g|K Potassium 39.098 a|Ca Calcium 40.078 e|Sc Scandium 44.956 t|Ti Titanium 47.867 t|V Vanadium 50.942 t|Cr Chromium 51.996 t|Mn Manganese 54.938 t|Fe Iron 55.845 t|Co Cobalt 58.933 t|Ni Nickel 58.693 t|Cu Copper 63.546 t|Zn Zinc 65.38 t|Ga Gallium 69.723 p|Ge Germanium 72.630 m|As Arsenic 74.922 m|Se Selenium 78.971 n|Br Bromine 79.904 h|Kr Krypton 83.798 g|Rb Rubidium 85.468 a|Sr Strontium 87.62 e|Y Yttrium 88.906 t|Zr Zirconium 91.224 t|Nb Niobium 92.906 t|Mo Molybdenum 95.95 t|Tc Technetium [97] t|Ru Ruthenium 101.07 t|Rh Rhodium 102.91 t|Pd Palladium 106.42 t|Ag Silver 107.87 t|Cd Cadmium 112.41 t|In Indium 114.82 p|Sn Tin 118.71 p|Sb Antimony 121.76 m|Te Tellurium 127.60 m|I Iodine 126.90 h|Xe Xenon 131.29 g|Cs Caesium 132.91 a|Ba Barium 137.33 e|La Lanthanum 138.91 l|Ce Cerium 140.12 l|Pr Praseodymium 140.91 l|Nd Neodymium 144.24 l|Pm Promethium [145] l|Sm Samarium 150.36 l|Eu Europium 151.96 l|Gd Gadolinium 157.25 l|Tb Terbium 158.93 l|Dy Dysprosium 162.50 l|Ho Holmium 164.93 l|Er Erbium 167.26 l|Tm Thulium 168.93 l|Yb Ytterbium 173.05 l|Lu Lutetium 174.97 l|Hf Hafnium 178.49 t|Ta Tantalum 180.95 t|W Tungsten 183.84 t|Re Rhenium 186.21 t|Os Osmium 190.23 t|Ir Iridium 192.22 t|Pt Platinum 195.08 t|Au Gold 196.97 t|Hg Mercury 200.59 t|Tl Thallium 204.38 p|Pb Lead 207.2 p|Bi Bismuth 208.98 p|Po Polonium [209] p|At Astatine [210] h|Rn Radon [222] g|Fr Francium [223] a|Ra Radium [226] e|Ac Actinium [227] c|Th Thorium 232.04 c|Pa Protactinium 231.04 c|U Uranium 238.03 c|Np Neptunium [237] c|Pu Plutonium [244] c|Am Americium [243] c|Cm Curium [247] c|Bk Berkelium [247] c|Cf Californium [251] c|Es Einsteinium [252] c|Fm Fermium [257] c|Md Mendelevium [258] c|No Nobelium [259] c|Lr Lawrencium [266] c|Rf Rutherfordium [267] t|Db Dubnium [268] t|Sg Seaborgium [269] t|Bh Bohrium [270] t|Hs Hassium [269] t|Mt Meitnerium [278] t|Ds Darmstadtium [281] t|Rg Roentgenium [282] t|Cn Copernicium [285] t|Nh Nihonium [286] p|Fl Flerovium [289] p|Mc Moscovium [290] p|Lv Livermorium [293] p|Ts Tennessine [294] h|Og Oganesson [294] g`;

const CATEGORY: Record<string, string> = {
  n: 'nonmetal',
  g: 'noble gas',
  a: 'alkali metal',
  e: 'alkaline earth metal',
  m: 'metalloid',
  h: 'halogen',
  p: 'post-transition metal',
  t: 'transition metal',
  l: 'lanthanide',
  c: 'actinide',
};

export const ELEMENTS: Element[] = DATA.split('|').map((row, i) => {
  const [symbol = '', name = '', mass = '', cat = ''] = row.split(' ');
  const unstable = mass.startsWith('[');
  return { number: i + 1, symbol, name, mass: Number(mass.replace(/[[\]]/g, '')), unstable, category: CATEGORY[cat] ?? '' };
});

const BY_SYMBOL = new Map(ELEMENTS.map((e) => [e.symbol, e]));
const BY_NAME = new Map(ELEMENTS.map((e) => [e.name.toLowerCase(), e]));
// Spellings other than IUPAC's.
BY_NAME.set('aluminum', ELEMENTS[12] as Element);
BY_NAME.set('cesium', ELEMENTS[54] as Element);
BY_NAME.set('sulphur', ELEMENTS[15] as Element);

export function findElement(text: string): Element | null {
  const t = text.trim();
  return BY_NAME.get(t.toLowerCase()) ?? BY_SYMBOL.get(t.charAt(0).toUpperCase() + t.slice(1).toLowerCase()) ?? null;
}

export type ElementIntent = { kind: 'element'; element: Element } | { kind: 'molar'; formula: string };

export function detectElement(message: string): ElementIntent | null {
  const s = message
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '')
    .replace(/^(?:(?:what(?:'s| is)|whats|tell me|show me|calculate|find|give me)\s+)+/i, '')
    .replace(/^the\s+/i, '');
  if (s.length > 100) return null;
  // Formulas are case-sensitive (Co is cobalt, CO is carbon monoxide), so match on the original.
  let m = /^(?:molar|molecular|formula) (?:mass|weight) (?:of|for)\s+(\S+(?: \d*[+-])?)$|^(\S+(?: \d*[+-])?)(?: molar| molecular| formula) (?:mass|weight)$/i.exec(s);
  if (m) {
    const formula = m[1] ?? m[2] ?? '';
    return parseFormula(formula) ? { kind: 'molar', formula } : null;
  }
  m = /^element (?:number )?(\d{1,3})$|^atomic number (\d{1,3})$/i.exec(s);
  if (m) {
    const el = ELEMENTS[Number(m[1] ?? m[2]) - 1];
    return el ? { kind: 'element', element: el } : null;
  }
  m = /^(?:atomic (?:mass|weight|number)|symbol|element symbol|chemical symbol) (?:of|for)\s+([a-z]+)$|^(?:what )?element is ([a-z]{1,2})$|^([a-z]+) (?:atomic (?:mass|weight|number)|element)$/i.exec(s);
  if (m) {
    const el = findElement(m[1] ?? m[2] ?? m[3] ?? '');
    return el ? { kind: 'element', element: el } : null;
  }
  return null;
}

/**
 * Atom counts for a formula such as "H2SO4", "Ca(OH)2", "CuSO4·5H2O" or "[Fe(CN)6]3-" (a trailing
 * charge is ignored). Null if it isn't a formula of known elements.
 */
export function parseFormula(formula: string): Map<string, number> | null {
  // A charge: "SO4^2-", "SO4 2-", "[Fe(CN)6]3-", "Na+", "Fe3+", "NH4+".
  let f = formula
    .trim()
    .replace(/\s+\d*[+-]$/, '')
    .replace(/\s/g, '')
    .replace(/\^\d*[+-]$/, '');
  // "Ca(OH)2+" could be Ca(OH)2 with a charge or CaOH with 2+: ask for "Ca(OH)2^+" rather than guess.
  if (/\)\d+[+-]$/.test(f)) return null;
  // A bracketed complex carries its charge outside: "[Fe(CN)6]3-".
  f = f.replace(/\]\d*[+-]$/, ']').replace(/\)[+-]$/, ')');
  const bare = /^(.*?)(\d*)[+-]$/.exec(f);
  if (bare) {
    const body = bare[1] ?? '';
    const digits = bare[2] ?? '';
    // One atom: "Fe3+" is iron(3+), not three iron atoms.
    if (/^[A-Z][a-z]?$/.test(body)) f = body;
    // "SO42-" could be a subscript or a charge: ask for "SO4^2-" rather than guess.
    else if (digits.length > 1) return null;
    // "NH4+", "OH-": the digit is a subscript and the charge is one.
    else f = body + digits;
  }
  if (!f || f.length > 60 || !/^[A-Za-z0-9()[\]·.*]+$/.test(f) || !/[A-Z]/.test(f)) return null;
  // Hydrates: "CuSO4·5H2O" is CuSO4 plus five H2O.
  const parts = f.split(/[·.*]/);
  const total = new Map<string, number>();
  for (const [i, part] of parts.entries()) {
    let p = part;
    let times = 1;
    if (i > 0) {
      const lead = /^(\d+)(.*)$/.exec(p);
      if (lead) {
        times = Number(lead[1]);
        p = lead[2] ?? '';
      }
    }
    // Every part needs atoms and a positive count: not "CuSO4·5", "CuSO4·", "H2O·0H2O".
    const counts = parseGroup(p);
    if (!counts || !counts.size || times < 1) return null;
    for (const [el, n] of counts) total.set(el, (total.get(el) ?? 0) + n * times);
  }
  return total.size ? total : null;
}

function parseGroup(text: string): Map<string, number> | null {
  const stack: Map<string, number>[] = [new Map()];
  const closers: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? '';
    if (ch === '(' || ch === '[') {
      stack.push(new Map());
      closers.push(ch === '(' ? ')' : ']');
      i++;
      continue;
    }
    if (ch === ')' || ch === ']') {
      if (closers.pop() !== ch) return null;
      i++;
      const n = /^\d+/.exec(text.slice(i))?.[0];
      i += n?.length ?? 0;
      const inner = stack.pop();
      const outer = stack[stack.length - 1];
      if (!inner || !outer || !inner.size || Number(n ?? 1) < 1) return null;
      for (const [el, c] of inner) outer.set(el, (outer.get(el) ?? 0) + c * Number(n ?? 1));
      continue;
    }
    const m = /^([A-Z][a-z]?)(\d*)/.exec(text.slice(i));
    if (!m || !BY_SYMBOL.has(m[1] ?? '')) return null;
    const top = stack[stack.length - 1];
    if (!top || Number(m[2] || 1) < 1) return null;
    top.set(m[1] ?? '', (top.get(m[1] ?? '') ?? 0) + Number(m[2] || 1));
    i += m[0].length;
  }
  return stack.length === 1 && closers.length === 0 ? (stack[0] ?? null) : null;
}

export function molarMass(counts: Map<string, number>): number {
  let sum = 0;
  for (const [el, n] of counts) sum += (BY_SYMBOL.get(el)?.mass ?? 0) * n;
  return sum;
}

export function answerElement(intent: ElementIntent): ToolAnswer {
  if (intent.kind === 'element') {
    const e = intent.element;
    const mass = `${formatNumber(e.mass)}${e.unstable ? ' (mass number of its longest-lived isotope)' : ''}`;
    return {
      tool: 'elements',
      markdown: `**${e.name}** (${e.symbol}) is element ${e.number}, a ${e.category}, with atomic mass ${mass}.`,
      card: {
        label: 'Periodic table',
        lead: `Element ${e.number}`,
        headline: `${e.name} (${e.symbol})`,
        sub: e.category,
        rows: [
          { label: 'Atomic number', value: String(e.number) },
          { label: 'Atomic mass', value: e.unstable ? `[${e.mass}]` : formatNumber(e.mass) },
        ],
      },
    };
  }
  const counts = parseFormula(intent.formula);
  if (!counts) return { tool: 'elements', markdown: `“${intent.formula}” isn’t a formula I can read.` };
  const mass = molarMass(counts);
  const rows = [...counts].map(([el, n]) => {
    const part = (BY_SYMBOL.get(el)?.mass ?? 0) * n;
    return { label: `${el}${n > 1 ? ` × ${n}` : ''}`, value: `${formatNumber(part, 6)} (${((part / mass) * 100).toFixed(1)}%)` };
  });
  const shown = mass.toFixed(mass < 100 ? 3 : 2);
  return {
    tool: 'elements',
    markdown: `Molar mass of ${intent.formula}: **${shown} g/mol**`,
    card: { label: 'Molar mass', lead: intent.formula, headline: `${shown} g/mol`, rows },
  };
}
