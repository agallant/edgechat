/**
 * Split a note into passages small enough to embed well and to quote in a prompt. Passages
 * follow paragraph and sentence boundaries, and each one repeats the previous passage's last
 * sentence (when short) so a fact that straddles a boundary is still found.
 */
// Small passages keep each embedding about one or two facts, which makes matches much sharper.
export const CHUNK_CHARS = 400;

export function chunkText(text: string, size = CHUNK_CHARS): string[] {
  const sentences = splitSentences(text, size);
  const chunks: string[] = [];
  let current: string[] = [];
  let length = 0;
  for (const s of sentences) {
    if (length && length + s.length + 1 > size) {
      chunks.push(current.join(' '));
      const carry = current.at(-1) ?? '';
      // Repeat a short last sentence, but only when it still fits beside the next one.
      current = carry.length <= size / 4 && carry.length + 1 + s.length <= size ? [carry] : [];
      length = current.join(' ').length;
    }
    current.push(s);
    length += s.length + (length ? 1 : 0);
  }
  if (current.length) chunks.push(current.join(' '));
  return chunks;
}

/** Sentences (or pieces of overlong ones), with paragraph breaks treated as sentence ends. */
function splitSentences(text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    const flat = para.replace(/\s+/g, ' ').trim();
    if (!flat) continue;
    // A period between digits ("3.5", "1.2.3") is part of a number, not a sentence end.
    const parts = flat.match(/(?:\d\.(?=\d)|[^.!?])+(?:[.!?]+["')\]]*|$)\s*/g) ?? [flat];
    for (const raw of parts) {
      let s = raw.trim();
      while (s.length > max) {
        const cut = s.lastIndexOf(' ', max);
        const at = cut > max / 2 ? cut : max;
        out.push(s.slice(0, at).trim());
        s = s.slice(at).trim();
      }
      if (s) out.push(s);
    }
  }
  return out;
}
