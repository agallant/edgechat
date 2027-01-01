import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { docxImport, docxToMarkdown, escapeMarkdown, IMAGE_BUDGET, readCapped } from '../src/artifacts/docx-import';
import { docxFiles } from '../src/artifacts/docx';
import { MAX_CONTENT } from '../src/artifacts/store';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="r"';
const doc = (body: string) => `<w:document ${W}><w:body>${body}</w:body></w:document>`;
const p = (inner: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`;
const r = (text: string, rPr = '') => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const md = (body: string, extra: Partial<Parameters<typeof docxToMarkdown>[0]> = {}) => docxToMarkdown({ document: doc(body), ...extra }).markdown;

const STYLES = `<w:styles ${W}>
  <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="MyHead"><w:name w:val="My Head"/><w:basedOn w:val="Heading2"/></w:style>
  <w:style w:type="paragraph" w:styleId="Outline"><w:name w:val="Outline"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:rPr><w:i/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Src"><w:name w:val="Source Code"/></w:style>
  <w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Loop1"><w:name w:val="Loop1"/><w:basedOn w:val="Loop2"/></w:style>
  <w:style w:type="paragraph" w:styleId="Loop2"><w:name w:val="Loop2"/><w:basedOn w:val="Loop1"/></w:style>
  <w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
  <w:style w:type="character" w:styleId="Mono"><w:name w:val="Mono"/><w:rPr><w:rFonts w:ascii="Consolas"/></w:rPr></w:style>
</w:styles>`;

const NUMBERING = `<w:numbering ${W}>
  <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
  <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
  <w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

const li = (text: string, numId: number, ilvl = 0) => p(r(text), `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`);

describe('opening a Word file', () => {
  it('escapes text so Markdown shows it as written, underscores inside words left alone', () => {
    expect(escapeMarkdown('a *b* [c] <d> `e` ~f~ \\ snake_case _x_')).toBe('a \\*b\\* \\[c\\] \\<d\\> \\`e\\` \\~f\\~ \\\\ snake_case \\_x\\_');
    // Text that would read as a character reference stays as written; a lone & needs nothing.
    expect(escapeMarkdown('&copy; &#169; &x27; Q&A & more')).toBe('\\&copy; \\&#169; \\&x27; Q&A & more');
  });

  it('reads bold, italic, struck and code runs, directly or from character styles', () => {
    const out = md(
      p(
        r('plain ') +
          r('bold', '<w:b/>') +
          r(' ') +
          r('not bold', '<w:b w:val="0"/>') +
          r(' ') +
          r('it', '<w:i/>') +
          r(' ') +
          r('gone', '<w:strike/>') +
          r(' ') +
          r('strong', '<w:rStyle w:val="Strong"/>') +
          r(' ') +
          r('x = `1`', '<w:rFonts w:ascii="Courier New"/>') +
          r(' ') +
          r('mono', '<w:rStyle w:val="Mono"/>'),
      ),
      { styles: STYLES },
    );
    expect(out).toBe('plain **bold** not bold *it* ~~gone~~ **strong** `` x = `1` `` `mono`\n');
  });

  it('joins neighbouring runs and keeps marks off their edge spaces', () => {
    expect(md(p(r('Hel', '<w:b/>') + r('lo ', '<w:b/>') + r('world')))).toBe('**Hello** world\n');
  });

  it('reads headings from styles, their bases, outline levels and Title, without the style’s own bold', () => {
    const out = md(
      p(r('A'), '<w:pStyle w:val="Heading2"/>') +
        p(r('B'), '<w:pStyle w:val="MyHead"/>') +
        p(r('C'), '<w:pStyle w:val="Outline"/>') +
        p(r('D'), '<w:outlineLvl w:val="0"/>') +
        p(r('E'), '<w:pStyle w:val="Loop1"/>'),
      { styles: STYLES },
    );
    expect(out).toBe('## A\n\n## B\n\n### C\n\n# D\n\nE\n');
  });

  it('reads bulleted and numbered lists with nesting, start numbers and restarts', () => {
    const out = md(li('a', 1) + li('one', 1, 1) + li('two', 1, 1) + li('b', 1) + li('five', 2) + li('six', 2) + li('x', 3) + p(r('between')) + p(r('styled'), '<w:pStyle w:val="ListBullet"/>'), {
      styles: STYLES,
      numbering: NUMBERING,
    });
    expect(out).toBe('- a\n  1. one\n  2. two\n- b\n\n5. five\n6. six\n\n1. x\n\nbetween\n\n- styled\n');
  });

  it('turns boxes at an item’s start back into tasks', () => {
    expect(md(li('\u2611 done', 1) + li('\u2610 todo', 1), { numbering: NUMBERING })).toBe('- [x] done\n- [ ] todo\n');
  });

  it('keeps text that would read as Markdown syntax at a line start as text', () => {
    expect(md(p(r('# not a heading')) + p(r('- not a list')) + p(r('12. not numbered')) + p(r('---')))).toBe(
      '\\# not a heading\n\n\\- not a list\n\n\\12. not numbered\n\n\\---\n',
    );
  });

  it('reads quotes, code paragraphs as one block, rules and line breaks', () => {
    const out = md(
      p(r('wise'), '<w:pStyle w:val="Quote"/>') +
        p(r('a = 1'), '<w:pStyle w:val="Src"/>') +
        p(r('```'), '<w:pStyle w:val="Src"/>') +
        p(r('mono para', '<w:rFonts w:ascii="Menlo"/>')) +
        p('', '<w:pBdr><w:bottom w:val="single"/></w:pBdr>') +
        p(`${r('line 1')}<w:r><w:br/></w:r>${r('line 2')}<w:r><w:br w:type="page"/></w:r>`) +
        p(''),
      { styles: STYLES },
    );
    expect(out).toBe('> wise\n\n````\na = 1\n```\nmono para\n````\n\n---\n\nline 1\\\nline 2\n');
  });

  it('links web and mail addresses from relationships and fields, and nothing else', () => {
    const rels = `<Relationships xmlns="x"><Relationship Id="rId1" Target="https://a.test/x y" TargetMode="External"/><Relationship Id="rId2" Target="javascript:alert(1)" TargetMode="External"/><Relationship Id="rId3" Target="mailto:me@x.test" TargetMode="External"/></Relationships>`;
    const out = md(
      p(
        `<w:hyperlink r:id="rId1">${r('site')}</w:hyperlink> <w:hyperlink r:id="rId2">${r('bad')}</w:hyperlink> <w:hyperlink r:id="rId3">${r('mail')}</w:hyperlink> ` +
          `<w:hyperlink w:anchor="top">${r('anchor')}</w:hyperlink>`,
      ) +
        p(`<w:fldSimple w:instr=' HYPERLINK "https://f.test" '>${r('simple')}</w:fldSimple>`) +
        p(
          `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://c.test" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${r('complex')}<w:r><w:fldChar w:fldCharType="end"/></w:r>${r(' after')}`,
        ) +
        p(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${r('3')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`),
      { rels },
    );
    expect(out).toBe('[site](https://a.test/x%20y)badmail](mailto:me@x.test)anchor\n\n[simple](https://f.test)\n\n[complex](https://c.test) after\n\n3\n'.replace('badmail]', 'bad[mail]'));
  });

  it('keeps tracked insertions and leaves deletions out', () => {
    expect(md(p(`${r('keep ')}<w:ins>${r('added')}</w:ins><w:del><w:r><w:delText>removed</w:delText></w:r></w:del>`))).toBe('keep added\n');
  });

  it('reads tables, with merged cells, pipes escaped and a bold header unbolded', () => {
    const tc = (inner: string, tcPr = '') => `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${inner}</w:tc>`;
    const out = md(
      `<w:tbl><w:tr>${tc(p(r('Name', '<w:b/>')))}${tc(p(r('Cost', '<w:b/>')))}${tc(p(r('Note')))}</w:tr>` +
        `<w:tr>${tc(p(r('a | b')) + p(r('second')), '<w:vMerge w:val="restart"/>')}${tc(p(r('wide')), '<w:gridSpan w:val="2"/>')}</w:tr>` +
        `<w:tr>${tc(p(r('hidden')), '<w:vMerge/>')}${tc(p(r('1')))}${tc('')}</w:tr></w:tbl>`,
    );
    expect(out).toBe('| Name | Cost | Note |\n| --- | --- | --- |\n| a \\| b second | wide |   |\n|   | 1 |   |\n');
  });

  it('keeps backslashes, pipes, code and links whole in a table cell', async () => {
    const MarkdownIt = (await import('markdown-it')).default;
    const tc = (inner: string) => `<w:tc>${inner}</w:tc>`;
    const rels = `<Relationships xmlns="x"><Relationship Id="l1" Target="https://a.test/x|y" TargetMode="External"/></Relationships>`;
    const mono = '<w:rFonts w:ascii="Consolas"/>';
    const out = md(
      `<w:tbl><w:tr>${tc(p(r('H')))}${tc(p(r('I')))}${tc(p(r('J')))}</w:tr>` +
        `<w:tr>${tc(p(r('a\\|b \\')))}${tc(p(r('x | y', mono)))}${tc(p(`<w:hyperlink r:id="l1">${r('go')}</w:hyperlink>`))}</w:tr></w:tbl>`,
      { rels },
    );
    const html = new MarkdownIt().render(out);
    const cells = [...html.matchAll(/<td>(.*?)<\/td>/g)].map((m) => m[1]);
    expect(cells).toEqual(['a\\|b \\', '<code>x | y</code>', '<a href="https://a.test/x%7Cy">go</a>']);
  });

  it('embeds PNG, JPEG and GIF pictures within a budget, and describes the rest', () => {
    const rels = `<Relationships xmlns="x"><Relationship Id="i1" Target="media/a.png"/><Relationship Id="i2" Target="/word/media/b.emf"/><Relationship Id="i3" Target="../word/media/c.gif"/><Relationship Id="i4" Target="media/big.jpg"/></Relationships>`;
    const pic = (id: string, descr: string) =>
      `<w:r><w:drawing><wp:inline xmlns:wp="wp"><wp:docPr id="1" name="x" descr="${descr}"/><a:graphic xmlns:a="a"><a:graphicData><pic:pic xmlns:pic="p"><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    const media = new Map<string, Uint8Array>([
      ['word/media/a.png', Uint8Array.from([1, 2, 3])],
      ['word/media/c.gif', Uint8Array.from([4])],
      ['word/media/big.jpg', new Uint8Array(IMAGE_BUDGET)],
    ]);
    const out = docxToMarkdown({ document: doc(p(pic('i1', 'A *dot*') + pic('i2', 'vector') + pic('i3', '') + pic('i4', 'huge') + pic('i1', 'again'))), rels, media });
    expect(out.markdown).toBe('![A \\*dot\\*](data:image/png;base64,AQID)[vector]![](data:image/gif;base64,BA==)[huge]![again](data:image/png;base64,AQID)\n');
    expect(out.droppedImages).toBe(2);
  });

  it('round-trips what the Word export writes', async () => {
    const source = [
      '# Plan',
      '',
      'Some **bold**, *italic*, ~~gone~~, `code` and a [link](https://example.com/a).',
      '',
      '- one',
      '  - nested',
      '  - [x] done',
      '- two',
      '',
      '3. three',
      '4. four',
      '',
      '> quoted',
      '',
      '```',
      'let x = 1;',
      '```',
      '',
      '---',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
    ].join('\n');
    const zip = new JSZip();
    for (const [name, data] of Object.entries(docxFiles('Round trip', source))) zip.file(name, data);
    const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array' }));
    expect(got.title).toBe('Round trip');
    expect(got.content).toBe(source);
  });

  it('takes the title from the file’s properties, else the first heading, else the file name', async () => {
    const build = async (files: Record<string, string>) => {
      const zip = new JSZip();
      for (const [n, d] of Object.entries(files)) zip.file(n, d);
      return zip.generateAsync({ type: 'uint8array' });
    };
    const core = '<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:title>  From   props </dc:title></cp:coreProperties>';
    expect((await docxImport('f.docx', await build({ 'word/document.xml': doc(p(r('x'))), 'docProps/core.xml': core }))).title).toBe('From props');
    const headed = doc(p(r('Heading text'), '<w:outlineLvl w:val="0"/>'));
    expect((await docxImport('f.docx', await build({ 'word/document.xml': headed }))).title).toBe('Heading text');
    expect((await docxImport('My notes.docx', await build({ 'word/document.xml': doc(p(r('x'))) }))).title).toBe('My notes');
  });

  it('refuses what isn’t a Word document, or is too large', async () => {
    await expect(docxImport('x.docx', new TextEncoder().encode('not a zip'))).rejects.toThrow(/isn’t a Word document/);
    const zip = new JSZip();
    zip.file('other.xml', '<a/>');
    await expect(docxImport('x.docx', await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow(/isn’t a Word document/);
    const big = new JSZip();
    big.file('word/document.xml', doc(p(r('x'.repeat(MAX_CONTENT + 10)))));
    await expect(docxImport('x.docx', await big.generateAsync({ type: 'uint8array' }))).rejects.toThrow(/too large/);
  });

  it('leaves pictures out when they would make the document too large', async () => {
    const zip = new JSZip();
    const rels = `<Relationships xmlns="x"><Relationship Id="i1" Target="media/a.png"/></Relationships>`;
    const pic = `<w:r><w:drawing><wp:docPr xmlns:wp="wp" descr="pic"/><a:blip xmlns:a="a" r:embed="i1"/></w:drawing></w:r>`;
    zip.file('word/document.xml', doc(p(r('x'.repeat(MAX_CONTENT - 1000)) + pic)));
    zip.file('word/_rels/document.xml.rels', rels);
    zip.file('word/media/a.png', new Uint8Array(10_000));
    const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array' }));
    expect(got.content.endsWith('[pic]\n')).toBe(true);
    expect(got.droppedImages).toBe(1);
  });

  it('stops unpacking a part once it passes its limit', async () => {
    const zip = await JSZip.loadAsync(await new JSZip().file('a.xml', 'x'.repeat(200_000)).generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    const f = zip.file('a.xml')!;
    expect(await readCapped(f, 100_000)).toBeNull();
    expect((await readCapped(f, 200_000))?.length).toBe(200_000);
  });

  it('leaves out a picture past the budget without unpacking it', async () => {
    const zip = new JSZip();
    const rels = `<Relationships xmlns="x"><Relationship Id="i1" Target="media/a.png"/></Relationships>`;
    const pic = `<w:r><w:drawing><wp:docPr xmlns:wp="wp" descr="huge"/><a:blip xmlns:a="a" r:embed="i1"/></w:drawing></w:r>`;
    zip.file('word/document.xml', doc(p(r('x') + pic)));
    zip.file('word/_rels/document.xml.rels', rels);
    zip.file('word/media/a.png', new Uint8Array(IMAGE_BUDGET + 1));
    const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(got.content).toBe('x[huge]\n');
    expect(got.droppedImages).toBe(1);
  });
});
