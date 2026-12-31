/**
 * Exports for artifacts: file names, a standalone HTML page around a document's HTML, and the
 * link and image addresses that page may keep. Pure, so they're tested without a browser.
 */

/** Text as a file name's words: "Q3 plan: draft 2" → "q3-plan-draft-2", at most `max` characters. */
function slug(text: string, max: number): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

/**
 * "Q3 plan: draft 2" → "q3-plan-draft-2.md". Never empty, never a path. A `part` (a sheet's
 * name) is added after the title and kept whole, up to 30 characters: the title is cut instead.
 */
export function fileName(title: string, ext: string, part?: string): string {
  const tail = part === undefined ? '' : slug(part, 30);
  const base = slug(title, tail ? 60 - tail.length - 1 : 60) || 'document';
  return `${tail ? `${base}-${tail}` : base}.${ext}`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

/** Links an exported page keeps: web, mail and in-page. Anything else (javascript:, data:) is dropped. */
export function safeHref(href: string): boolean {
  return /^(?:https?:|mailto:|#)/i.test(href.trim());
}

/** Images an exported page keeps: web addresses and embedded raster images (no SVG, which can hold scripts). */
export function safeImageSrc(src: string): boolean {
  return /^(?:https?:|data:image\/(?:png|jpe?g|gif|webp);)/i.test(src.trim());
}

const STYLE = `
  :root { color-scheme: light dark; }
  body { max-width: 46rem; margin: 2rem auto; padding: 0 1.25rem; font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1a1a1a; background: #fff; }
  @media (prefers-color-scheme: dark) { body { color: #e8e8e8; background: #161616; } a { color: #8ab4ff; } }
  h1, h2, h3, h4 { line-height: 1.25; margin: 1.6em 0 0.5em; }
  pre { padding: 0.75rem 1rem; overflow-x: auto; border-radius: 8px; background: rgba(127,127,127,0.12); }
  code { font: 0.9em ui-monospace, SFMono-Regular, Menlo, monospace; }
  blockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid rgba(127,127,127,0.4); color: inherit; opacity: 0.85; }
  table { border-collapse: collapse; } th, td { border: 1px solid rgba(127,127,127,0.4); padding: 0.35em 0.6em; }
  img { max-width: 100%; }
  @media print { body { margin: 0; max-width: none; } a { color: inherit; } }
`;

/**
 * A standalone page for a document's HTML. Its own Content-Security-Policy stops scripts, so the
 * file is safe to open anywhere even if the HTML somehow held one.
 */
export function htmlPage(title: string, bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'">
<meta name="generator" content="EdgeChat">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${bodyHtml}
</body>
</html>
`;
}

/** Save `text` as a file on the device. */
export function downloadText(name: string, text: string, type: string): void {
  downloadBlob(name, new Blob([text], { type }));
}

/** Save a file on the device. */
export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Print the document on its own; "Save as PDF" in the print dialog makes the PDF. */
export function printHtml(title: string, bodyHtml: string): void {
  document.querySelector('.print-doc')?.remove();
  const div = document.createElement('div');
  div.className = 'print-doc md';
  div.innerHTML = bodyHtml;
  document.body.append(div);
  document.body.classList.add('printing');
  const before = document.title;
  document.title = title;
  const done = () => {
    window.removeEventListener('afterprint', done);
    document.body.classList.remove('printing');
    document.title = before;
    div.remove();
  };
  window.addEventListener('afterprint', done);
  window.print();
}
