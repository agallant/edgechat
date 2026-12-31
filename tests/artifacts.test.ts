import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { escapeHtml, fileName, htmlPage, safeHref, safeImageSrc } from '../src/artifacts/export';
import {
  MAX_CONTENT,
  clearArtifacts,
  cleanTitle,
  deleteArtifact,
  excerpt,
  getArtifact,
  importArtifacts,
  listArtifacts,
  newDoc,
  parseArtifacts,
  saveArtifact,
  toExport,
} from '../src/artifacts/store';

beforeEach(async () => {
  await clearArtifacts();
});

describe('artifact store', () => {
  it('saves, bumps the revision and lists newest first', async () => {
    const a = newDoc('First', 'one', 1000);
    const r1 = await saveArtifact(a, 1000);
    expect(r1.kind).toBe('saved');
    if (r1.kind !== 'saved') return;
    expect(r1.artifact.rev).toBeGreaterThan(0);
    const b = newDoc('Second', 'two', 2000);
    const rb = await saveArtifact(b, 2000);
    expect((await listArtifacts()).map((x) => x.title)).toEqual(['Second', 'First']);
    const r2 = await saveArtifact({ ...r1.artifact, content: 'one more' }, 3000);
    // Revisions come from one counter for all documents, so this is after Second's.
    expect(rb.kind === 'saved' && rb.artifact.rev).toBe(r1.artifact.rev + 1);
    expect(r2.kind === 'saved' && r2.artifact.rev).toBe(r1.artifact.rev + 2);
    expect((await listArtifacts())[0]?.title).toBe('First');
    expect((await getArtifact(a.id))?.content).toBe('one more');
  });

  it('keeps both versions when another tab saved first', async () => {
    const a = newDoc('Plan', 'v0', 1000);
    const first = await saveArtifact(a, 1000);
    if (first.kind !== 'saved') throw new Error('not saved');
    // Two tabs hold rev 1. One saves (rev 2); the other then saves from its stale rev 1.
    await saveArtifact({ ...first.artifact, content: 'tab A' }, 2000);
    const stale = await saveArtifact({ ...first.artifact, content: 'tab B' }, 3000);
    expect(stale.kind).toBe('conflict');
    if (stale.kind !== 'conflict') return;
    expect(stale.copy.title).toBe('Plan (conflict copy)');
    expect(stale.copy.id).not.toBe(a.id);
    expect((await getArtifact(a.id))?.content).toBe('tab A');
    expect((await getArtifact(stale.copy.id))?.content).toBe('tab B');
  });

  it('does not bring back a document another tab deleted', async () => {
    const first = await saveArtifact(newDoc('Gone soon', 'v1'));
    if (first.kind !== 'saved') throw new Error('not saved');
    await deleteArtifact(first.artifact.id);
    const r = await saveArtifact({ ...first.artifact, content: 'late edit' });
    expect(r).toMatchObject({ kind: 'conflict', deleted: true });
    expect(await getArtifact(first.artifact.id)).toBeUndefined();
    if (r.kind === 'conflict') expect(r.copy.content).toBe('late edit');
  });

  it('keeps the whole conflict-copy suffix on a long title', async () => {
    const first = await saveArtifact(newDoc('x'.repeat(200)));
    if (first.kind !== 'saved') throw new Error('not saved');
    await saveArtifact(first.artifact);
    const r = await saveArtifact(first.artifact);
    if (r.kind !== 'conflict') throw new Error('expected a conflict');
    expect(r.copy.title.endsWith(' (conflict copy)')).toBe(true);
    expect(r.copy.title.length).toBeLessThanOrEqual(120);
  });

  it('cleans titles and refuses oversized documents', async () => {
    expect(cleanTitle('  a \n  b  ')).toBe('a b');
    expect(cleanTitle('   ')).toBe('Untitled document');
    expect(cleanTitle('x'.repeat(500))).toHaveLength(120);
    await expect(saveArtifact(newDoc('Big', 'x'.repeat(MAX_CONTENT + 1)))).rejects.toThrow(/too large/);
  });

  it('deletes', async () => {
    const a = newDoc('Gone');
    await saveArtifact(a);
    await deleteArtifact(a.id);
    expect(await getArtifact(a.id)).toBeUndefined();
  });
});

describe('artifact backup', () => {
  it('round-trips through a backup and keeps the newer copy', async () => {
    const a = newDoc('Notes', 'old', 1000);
    const saved = await saveArtifact(a, 1000);
    if (saved.kind !== 'saved') throw new Error('not saved');
    const exported = [toExport(saved.artifact)];
    expect(exported[0]).not.toHaveProperty('rev');
    const json = JSON.parse(JSON.stringify(exported)) as unknown;

    // Same or older copy in the file: nothing changes.
    expect(await importArtifacts(parseArtifacts(json))).toBe(0);
    // A newer copy replaces it, and its revision moves on so open editors see the change.
    const newer = parseArtifacts([{ ...exported[0], content: 'new', updatedAt: 5000 }]);
    expect(await importArtifacts(newer)).toBe(1);
    const now = await getArtifact(a.id);
    expect(now?.content).toBe('new');
    expect(now?.rev).not.toBe(saved.artifact.rev);
    // An unknown id is added.
    await clearArtifacts();
    expect(await importArtifacts(parseArtifacts(json))).toBe(1);
  });

  it('turns a save from a tab opened before a delete and re-import into a conflict copy', async () => {
    const first = await saveArtifact(newDoc('Plan', 'v1', 1000), 1000);
    if (first.kind !== 'saved') throw new Error('not saved');
    // A tab still has the document open at this revision.
    const stale = first.artifact;
    // Elsewhere, it's deleted and the backup brought back.
    await deleteArtifact(stale.id);
    expect(await importArtifacts(parseArtifacts([toExport({ ...stale, content: 'from backup', updatedAt: 2000 })]))).toBe(1);
    // The stale tab's save keeps the backup and saves its own text as a copy.
    const r = await saveArtifact({ ...stale, content: 'stale edit' }, 3000);
    expect(r.kind).toBe('conflict');
    expect((await getArtifact(stale.id))?.content).toBe('from backup');
  });

  it('never hands out a revision a stale tab could hold, whatever the revision', async () => {
    const first = await saveArtifact(newDoc('Plan', 'v1', 1000), 1000);
    if (first.kind !== 'saved') throw new Error('not saved');
    const second = await saveArtifact({ ...first.artifact, content: 'v2' }, 1500);
    if (second.kind !== 'saved') throw new Error('not saved');
    // A tab holds the document at its second revision; it's deleted and the backup brought back.
    const stale = second.artifact;
    await deleteArtifact(stale.id);
    await importArtifacts(parseArtifacts([toExport({ ...stale, content: 'from backup', updatedAt: 2000 })]));
    expect((await getArtifact(stale.id))?.rev).toBeGreaterThan(stale.rev);
    expect((await saveArtifact({ ...stale, content: 'stale edit' }, 3000)).kind).toBe('conflict');
    expect((await getArtifact(stale.id))?.content).toBe('from backup');
  });

  it('accepts a file without artifacts and drops malformed entries', () => {
    expect(parseArtifacts(undefined)).toEqual([]);
    expect(() => parseArtifacts({})).toThrow(/damaged/);
    const good = { id: 'x', kind: 'doc', title: '  Hi  ', content: '', createdAt: 1, updatedAt: 2 };
    const out = parseArtifacts([
      good,
      null,
      'nope',
      { ...good, id: '' },
      { ...good, kind: 'hologram' },
      { ...good, content: 5 },
      { ...good, updatedAt: Number.NaN },
      { ...good, id: 'y'.repeat(101) },
      { ...good, extra: '<script>' },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]?.title).toBe('Hi');
    expect(out[1]).not.toHaveProperty('extra');
  });
});

describe('excerpt', () => {
  it('shows the first line of text without Markdown', () => {
    expect(excerpt('# Lisbon\n\nPack')).toBe('Lisbon');
    expect(excerpt('\n\n- [x] **done** item')).toBe('done item');
    expect(excerpt('> quoted _words_')).toBe('quoted words');
    expect(excerpt('See [the site](https://example.com) ![pic](a.png)')).toBe('See the site pic');
    expect(excerpt('---\n\ntext')).toBe('text');
  });

  it('skips code blocks unless that is all there is', () => {
    expect(excerpt('```js\nlet x = 1;\n```\nAfter')).toBe('After');
    expect(excerpt('```\nprint(1)\n```')).toBe('print(1)');
    expect(excerpt('')).toBe('Empty');
    expect(excerpt('x'.repeat(300))).toHaveLength(120);
  });

  it('stays quick on a long line full of brackets', () => {
    const t = Date.now();
    expect(excerpt('['.repeat(200_000))).toBe('['.repeat(120));
    expect(Date.now() - t).toBeLessThan(500);
  });
});

describe('export helpers', () => {
  it('makes safe file names', () => {
    expect(fileName('Q3 plan: draft 2', 'md')).toBe('q3-plan-draft-2.md');
    expect(fileName('Café résumé', 'html')).toBe('cafe-resume.html');
    expect(fileName('../../etc/passwd', 'md')).toBe('etc-passwd.md');
    expect(fileName('???', 'md')).toBe('document.md');
    // A sheet's name is kept whole after a long title, which is cut instead.
    const long = 'A very long spreadsheet title that goes on and on past sixty letters';
    expect(fileName(long, 'csv', 'Plan')).not.toBe(fileName(long, 'csv', 'Costs'));
    expect(fileName(long, 'csv', 'Costs')).toMatch(/^a-very-long-.*-costs\.csv$/);
    expect(fileName(long, 'csv', 'Costs').length).toBeLessThanOrEqual(64);
    expect(fileName('Budget', 'csv', 'Q1 costs')).toBe('budget-q1-costs.csv');
    expect(fileName('???', 'csv', '!!!')).toBe('document.csv');
    expect(fileName('a'.repeat(200), 'md')).toBe(`${'a'.repeat(60)}.md`);
  });

  it('keeps only safe links and images', () => {
    for (const ok of ['https://a.b', 'http://a.b', 'mailto:x@y.z', '#top', ' HTTPS://A.B']) expect(safeHref(ok)).toBe(true);
    for (const bad of ['javascript:alert(1)', ' JavaScript:x', 'data:text/html,x', 'vbscript:x', '//evil.com', 'file:///x'])
      expect(safeHref(bad)).toBe(false);
    expect(safeImageSrc('data:image/png;base64,AAA')).toBe(true);
    expect(safeImageSrc('https://a.b/c.jpg')).toBe(true);
    expect(safeImageSrc('data:image/svg+xml;base64,AAA')).toBe(false);
    expect(safeImageSrc('javascript:x')).toBe(false);
  });

  it('wraps a document in a page that cannot run scripts', () => {
    const page = htmlPage('<b>"Hi" & bye</b>', '<p>body</p>');
    expect(page).toContain('<title>&lt;b&gt;&quot;Hi&quot; &amp; bye&lt;/b&gt;</title>');
    expect(page).toContain("default-src 'none'");
    expect(page).toContain('<p>body</p>');
    expect(escapeHtml(`<a href='x'>`)).toBe('&lt;a href=&#39;x&#39;&gt;');
  });
});
