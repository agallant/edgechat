/**
 * A small XML reader for Office files: elements, attributes and text, in one linear pass. Office
 * parts are machine-written and well formed, so this skips what they don't use (DTDs, entities
 * beyond the standard and numeric ones) rather than handling it, and never throws: whatever it
 * can't read becomes text or is left out. Names keep their prefix (`w:p`), as the files write them.
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

export type XmlNode = XmlElement | string;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Entity and character references in text replaced by what they stand for. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (m, ref: string) => {
    if (ref[0] !== '#') return ENTITIES[ref] ?? m;
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}

const SPACE = /\s/;

/**
 * A start tag's attributes, in one pass: a name, `=`, and a quoted value. Anything else (a name
 * with no value, an unquoted value) is stepped over, so a long malformed tag can't stall it.
 */
function readAttrs(s: string, attrs: Record<string, string>): void {
  let i = 0;
  const n = s.length;
  while (i < n) {
    while (i < n && (SPACE.test(s[i]!) || s[i] === '/')) i++;
    const start = i;
    while (i < n && !SPACE.test(s[i]!) && s[i] !== '=' && s[i] !== '/') i++;
    const name = s.slice(start, i);
    while (i < n && SPACE.test(s[i]!)) i++;
    if (s[i] !== '=') {
      if (i === start) i++;
      continue;
    }
    i++;
    while (i < n && SPACE.test(s[i]!)) i++;
    const q = s[i];
    if (q !== '"' && q !== "'") continue;
    const close = s.indexOf(q, i + 1);
    const end = close < 0 ? n : close;
    if (name) attrs[name] = decodeEntities(s.slice(i + 1, end));
    i = end + 1;
  }
}

/** The document's root element, or null when there's none. */
export function parseXml(xml: string): XmlElement | null {
  const root: XmlElement = { name: '#root', attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  // How many of each name are open, so a stray end tag is skipped without scanning the stack
  // (otherwise many of them after many open elements would take quadratic time).
  const open = new Map<string, number>();
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    const end = lt < 0 ? n : lt;
    if (end > i) {
      const text = xml.slice(i, end);
      if (stack.length > 1) stack[stack.length - 1]!.children.push(decodeEntities(text));
    }
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) {
      const close = xml.indexOf('-->', lt + 4);
      i = close < 0 ? n : close + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const close = xml.indexOf(']]>', lt + 9);
      const stop = close < 0 ? n : close;
      if (stack.length > 1) stack[stack.length - 1]!.children.push(xml.slice(lt + 9, stop));
      i = close < 0 ? n : close + 3;
    } else if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
      const close = xml.indexOf('>', lt + 2);
      i = close < 0 ? n : close + 1;
    } else if (xml[lt + 1] === '/') {
      const close = xml.indexOf('>', lt + 2);
      const name = xml.slice(lt + 2, close < 0 ? n : close).trim();
      // Close up to the matching element; a stray end tag is ignored. Each element is popped once.
      if (open.get(name)) {
        for (;;) {
          const top = stack.pop()!;
          open.set(top.name, open.get(top.name)! - 1);
          if (top.name === name) break;
        }
      }
      i = close < 0 ? n : close + 1;
    } else {
      // A start tag: find its end outside quoted attribute values.
      let j = lt + 1;
      let quote = '';
      while (j < n) {
        const c = xml[j]!;
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
        j++;
      }
      const inner = xml.slice(lt + 1, j);
      const selfClosing = inner.endsWith('/');
      const body = selfClosing ? inner.slice(0, -1) : inner;
      const space = body.search(/\s/);
      const name = space < 0 ? body : body.slice(0, space);
      const attrs: Record<string, string> = {};
      if (space >= 0) readAttrs(body.slice(space), attrs);
      const el: XmlElement = { name, attrs, children: [] };
      if (name) {
        stack[stack.length - 1]!.children.push(el);
        if (!selfClosing) {
          stack.push(el);
          open.set(name, (open.get(name) ?? 0) + 1);
        }
      }
      i = j + 1;
    }
  }
  return (root.children.find((c) => typeof c !== 'string') as XmlElement | undefined) ?? null;
}

/** A name without its prefix: `w:p` → `p`. */
export const local = (name: string): string => name.slice(name.indexOf(':') + 1);

/** The element children of `el`, optionally only those with a local name. */
export function kids(el: XmlElement | null | undefined, name?: string): XmlElement[] {
  if (!el) return [];
  return el.children.filter((c): c is XmlElement => typeof c !== 'string' && (!name || local(c.name) === name));
}

/** The first element child with a local name. */
export const kid = (el: XmlElement | null | undefined, name: string): XmlElement | undefined => kids(el, name)[0];

/** An attribute by its local name, whatever its prefix. */
export function attr(el: XmlElement | null | undefined, name: string): string | undefined {
  if (!el) return undefined;
  for (const [k, v] of Object.entries(el.attrs)) if (local(k) === name) return v;
  return undefined;
}

/** Every descendant element with a local name, in document order. */
export function descendants(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack: XmlElement[] = kids(el).reverse();
  while (stack.length) {
    const e = stack.pop()!;
    if (local(e.name) === name) out.push(e);
    const children = kids(e);
    for (let k = children.length - 1; k >= 0; k--) stack.push(children[k]!);
  }
  return out;
}
