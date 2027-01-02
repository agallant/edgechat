import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { docxBlob, docxFiles, docxParts, imageSize, xmlText } from '../src/artifacts/docx';

/** Every tag closed in order, so the XML is well formed as far as nesting goes. */
function balanced(xml: string): boolean {
  const stack: string[] = [];
  for (const m of xml.replace(/<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
    const [, close, name, self] = m;
    if (self) continue;
    if (!close) stack.push(name!);
    else if (stack.pop() !== name) return false;
  }
  return stack.length === 0;
}

const paras = (body: string) => [...body.matchAll(/<w:p>(.*?)<\/w:p>/g)].map((m) => m[1]!);
const text = (xml: string) => [...xml.matchAll(/<w:t xml:space="preserve">([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');

// A 2×3 PNG, a 4×5 GIF and a 7×6 JPEG header.
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 3, 8, 2, 0, 0, 0]);
const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 4, 0, 5, 0, 0]);
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 6, 0, 7, 3, 0, 0, 0]);
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

describe('Word export', () => {
  it('keeps text XML-safe', () => {
    expect(xmlText('a & b < c > "d"')).toBe('a &amp; b &lt; c &gt; &quot;d&quot;');
    expect(xmlText('x\u0001y\u000bz\tw\n')).toBe('xyz\tw\n');
    expect(xmlText('\uD83D\uDE00 ok \uD83D')).toBe('\uD83D\uDE00 ok ');
  });

  it('writes headings and inline formatting as Word styles and runs', () => {
    const { body } = docxParts('# Title\n\n### Small\n\nA **b** *i* ~~s~~ `c` & <x>');
    const [h1, h3, p] = paras(body);
    expect(h1).toContain('<w:pStyle w:val="Heading1"/>');
    expect(h3).toContain('<w:pStyle w:val="Heading3"/>');
    expect(p).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">b</w:t>');
    expect(p).toContain('<w:rPr><w:i/></w:rPr><w:t xml:space="preserve">i</w:t>');
    expect(p).toContain('<w:rPr><w:strike/></w:rPr><w:t xml:space="preserve">s</w:t>');
    expect(p).toContain('<w:rPr><w:rStyle w:val="CodeChar"/></w:rPr><w:t xml:space="preserve">c</w:t>');
    expect(text(p!)).toBe('A b i s c &amp; &lt;x&gt;');
    expect(balanced(body)).toBe(true);
  });

  it('links web and mail addresses once each, and drops others', () => {
    const { body, links } = docxParts('[a](https://a.test) [b](mailto:x@y.z) [a2](https://a.test) [ftp](ftp://f.test) [top](#top) [js](javascript:alert(1))');
    expect(links).toEqual(['https://a.test', 'mailto:x@y.z']);
    expect(body.match(/<w:hyperlink /g)).toHaveLength(3);
    expect(body.match(/<w:hyperlink r:id="rLink1"/g)).toHaveLength(2);
    expect(body).toContain('<w:hyperlink r:id="rLink2"');
    expect(text(body)).toContain(' ftp top [js](javascript:alert(1))');
    expect(body).toContain('<w:rStyle w:val="Hyperlink"/>');
  });

  it('numbers lists by depth, restarts each numbered list at its start, and boxes tasks', () => {
    const { body, ordered } = docxParts('- a\n  - b\n  - [x] done\n  - [ ] todo\n\n3. c\n4. d\n   1. e\n\nBetween.\n\n1. f\n');
    const ps = paras(body);
    const num = (p: string) => /<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"\/>/.exec(p)?.slice(1).map(Number);
    ps.splice(7, 1);
    expect(ps.map(num)).toEqual([
      [0, 1],
      [1, 1],
      [1, 1],
      [1, 1],
      [0, 2],
      [0, 2],
      [1, 3],
      [0, 4],
    ]);
    expect(ordered).toEqual([
      { start: 3, level: 0 },
      { start: 1, level: 1 },
      { start: 1, level: 0 },
    ]);
    expect(text(ps[2]!)).toBe('\u2611 done');
    expect(text(ps[3]!)).toBe('\u2610 todo');
  });

  it('indents an item’s later paragraphs without a second mark', () => {
    const ps = paras(docxParts('- first\n\n  more of it\n').body);
    expect(ps[0]).toContain('<w:numPr>');
    expect(ps[1]).not.toContain('<w:numPr>');
    expect(ps[1]).toContain('<w:ind w:left="720"/>');
  });

  it('writes quotes, code line by line, and rules', () => {
    const ps = paras(docxParts('> quoted\n\n```\nline 1\n  line 2\n```\n\n---\n').body);
    expect(ps[0]).toContain('<w:pStyle w:val="Quote"/>');
    expect(ps.slice(1, 3).map(text)).toEqual(['line 1', '  line 2']);
    expect(ps[1]).toContain('<w:pStyle w:val="Code"/>');
    expect(ps[3]).toContain('<w:pBdr><w:bottom');
  });

  it('writes tables with a bold header row and column alignment', () => {
    const { body } = docxParts('| Name | Cost |\n| :-- | --: |\n| [Hotel](https://h.test) | **120** |\n| Food |  |\n');
    expect(body).toContain('<w:tblStyle w:val="TableGrid"/>');
    expect(body.match(/<w:gridCol\/>/g)).toHaveLength(2);
    const rows = [...body.matchAll(/<w:tr>(.*?)<\/w:tr>/g)].map((m) => m[1]!);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('<w:tblHeader/>');
    expect(rows[0]).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Name</w:t>');
    expect(rows[0]).toContain('<w:jc w:val="right"/>');
    expect(rows[1]).toContain('<w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr>');
    expect(rows[1]).not.toContain('<w:tblHeader/>');
    expect(rows[2]!.match(/<w:tc>/g)).toHaveLength(2);
    expect(balanced(body)).toBe(true);
  });

  it('reads picture sizes from their headers', () => {
    expect(imageSize(png, 'png')).toEqual({ w: 2, h: 3 });
    expect(imageSize(gif, 'gif')).toEqual({ w: 4, h: 5 });
    expect(imageSize(jpeg, 'jpeg')).toEqual({ w: 7, h: 6 });
    expect(imageSize(png.slice(0, 10), 'png')).toBeNull();
    expect(imageSize(Uint8Array.from([0xff, 0xd8, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]), 'jpeg')).toBeNull();
  });

  it('embeds PNG, JPEG and GIF pictures, and writes others as their alt text', () => {
    const { body, images } = docxParts(
      `![dot](data:image/png;base64,${b64(png)}) ![j](data:image/jpeg;base64,${b64(jpeg)}) ![web](https://x.test/a.png) ![w](data:image/webp;base64,AAAA)`,
    );
    expect(images.map((i) => i.name)).toEqual(['image1.png', 'image2.jpg']);
    expect(body).toContain('<wp:extent cx="19050" cy="28575"/>');
    expect(body).toContain('r:embed="rImg2"');
    expect(body).toContain('descr="dot"');
    expect(text(body)).toContain('[web]');
    expect(text(body)).toContain('[w]');
  });

  it('shrinks a wide picture to the text width', () => {
    const wide = png.slice();
    wide.set([0, 0, 0x27, 0x10], 16); // 10000 px wide
    const { body } = docxParts(`![w](data:image/png;base64,${b64(wide)})`);
    expect(body).toContain('<wp:extent cx="5486400" cy="1646"/>');
  });

  it('shrinks a tall picture to fit the page height', () => {
    const tall = png.slice();
    tall.set([0, 0, 0x27, 0x10], 20); // 10000 px tall
    const { body } = docxParts(`![t](data:image/png;base64,${b64(tall)})`);
    expect(body).toContain('<wp:extent cx="1554" cy="7772400"/>');
  });

  it('exports an editor blank line as an empty paragraph', () => {
    const { body } = docxParts('a\n\n<br />\n\nb\n\n| h |\n| - |\n| <br> |\n\n`<br />` and \\<br />');
    // The blank line and the empty cell have no text; inline code and the escaped tag keep theirs.
    expect(text(body)).toBe('abh&lt;br /&gt; and &lt;br /&gt;');
    const paras = body.match(/<w:p>.*?<\/w:p>/g) ?? [];
    expect(paras.slice(0, 3).map(text)).toEqual(['a', '', 'b']);
    expect(paras[1]).toBe('<w:p></w:p>');
    expect(body).toMatch(/<w:tc>(?:(?!<\/w:tc>).)*<w:p><\/w:p><\/w:tc>/);
  });

  it('packages the parts Word needs', async () => {
    const files = docxFiles('Plan & "more"', `Hi [a](https://a.test)\n\n![p](data:image/png;base64,${b64(png)})\n\n2. x\n`, new Date(Date.UTC(2027, 0, 1)));
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/app.xml',
      'docProps/core.xml',
      'word/_rels/document.xml.rels',
      'word/document.xml',
      'word/media/image1.png',
      'word/numbering.xml',
      'word/styles.xml',
    ]);
    for (const [name, data] of Object.entries(files)) if (typeof data === 'string') expect(balanced(data), name).toBe(true);
    expect(files['docProps/core.xml']).toContain('<dc:title>Plan &amp; &quot;more&quot;</dc:title>');
    expect(files['docProps/core.xml']).toContain('2027-01-01T00:00:00Z');
    const rels = files['word/_rels/document.xml.rels'] as string;
    expect(rels).toContain('Id="rLink1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://a.test" TargetMode="External"');
    expect(rels).toContain('Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"');
    expect(files['word/numbering.xml']).toContain('<w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="2"/>');
    const blob = await docxBlob('T', '# Hi');
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(await zip.file('word/document.xml')!.async('string')).toContain('Heading1');
  });

  it('gives every item its mark, whatever the item starts with', () => {
    const marks = (markdown: string) => [...docxParts(markdown).body.matchAll(/<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"\/>/g)].map((m) => `${m[1]}:${m[2]}`);
    // A nested list first: the outer item's mark comes before it, then the next item's.
    expect(marks('1. - child\n2. next\n')).toEqual(['0:2', '1:1', '0:2']);
    // A code block first: its first line carries the mark, later lines don't.
    const codeMd = '1. ```\n   one\n   two\n   ```\n2. next\n';
    expect(marks(codeMd)).toEqual(['0:2', '0:2']);
    const code = paras(docxParts(codeMd).body);
    expect(code[0]).toContain('<w:pStyle w:val="Code"/><w:numPr>');
    expect(code[1]).toContain('<w:ind w:left="720"/>');
    // A heading first: the heading itself is numbered, with no empty numbered paragraph after.
    const head = paras(docxParts('1. # Big\n2. next\n').body);
    expect(head).toHaveLength(2);
    expect(head[0]).toContain('<w:pStyle w:val="Heading1"/><w:numPr>');
    // A table first: the mark goes on a paragraph before it, and the table lines up with the item's text.
    const tableMd = '1. | a |\n   | - |\n   | b |\n2. next\n';
    expect(marks(tableMd)).toEqual(['0:2', '0:2']);
    const tbl = docxParts(tableMd).body;
    expect(tbl.indexOf('<w:numId')).toBeLessThan(tbl.indexOf('<w:tbl>'));
    expect(tbl).toContain('<w:tblInd w:w="720" w:type="dxa"/>');
    expect(balanced(tbl)).toBe(true);
  });

  it('keeps a numbered list that starts at 0', () => {
    expect(docxParts('0. zero\n1. one\n').ordered).toEqual([{ start: 0, level: 0 }]);
    expect(docxParts('1. one\n').ordered).toEqual([{ start: 1, level: 0 }]);
  });

  it('keeps the code look for code inside a link', () => {
    const { body } = docxParts('[`code`](https://a.test)');
    expect(body).toContain('<w:rStyle w:val="Hyperlink"/><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>');
  });

  it('reads a JPEG size past fill bytes before a marker', () => {
    const filled = Uint8Array.from([0xff, 0xd8, 0xff, 0xff, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xff, 0xc0, 0, 11, 8, 0, 6, 0, 7, 3, 0, 0, 0]);
    expect(imageSize(filled, 'jpeg')).toEqual({ w: 7, h: 6 });
  });

  it('writes the Code style’s paragraph properties in the order Word requires', () => {
    const styles = docxFiles('t', 'x')['word/styles.xml'] as string;
    const code = /<w:style w:type="paragraph" w:styleId="Code">.*?<\/w:style>/.exec(styles)![0];
    expect(code).toContain('<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>');
    expect(code).toContain('<w:spacing ');
    expect(code.indexOf('<w:shd')).toBeLessThan(code.indexOf('<w:spacing'));
  });

  it('writes an empty document', () => {
    const files = docxFiles('Empty', '');
    expect(files['word/document.xml']).toContain('<w:body><w:sectPr>');
  });
});
