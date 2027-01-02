import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { docxImport, docxToMarkdown, escapeMarkdown, IMAGE_BUDGET, MEDIA_LIMIT, readCapped, TooLong } from '../src/artifacts/docx-import';
import type { Link, List, Paragraph, Root, Table } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { toString } from 'mdast-util-to-string';
import { gfm } from 'micromark-extension-gfm';
import { docxFiles } from '../src/artifacts/docx';
import { MAX_CONTENT } from '../src/artifacts/store';

/** Markdown as the editor reads it: remark with GFM, as Milkdown's gfm preset sets up. */
const gfmParse = (s: string): Root => fromMarkdown(s, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });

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
    expect(out).toBe('- a\n  1. one\n  2. two\n- b\n\n5. five\n6. six\n\n1) x\n\nbetween\n\n- styled\n');
    // The editor reads the restarted list as its own, from 1.
    const lists = gfmParse(out).children.filter((n): n is List => n.type === 'list');
    expect(lists.map((l) => [l.ordered, l.start ?? null, l.children.length])).toEqual([
      [false, null, 2],
      [true, 5, 2],
      [true, 1, 1],
      [false, null, 1],
    ]);
  });

  it('turns boxes at an item’s start back into tasks', () => {
    expect(md(li('\u2611 done', 1) + li('\u2610 todo', 1), { numbering: NUMBERING })).toBe('- [x] done\n- [ ] todo\n');
  });

  it('keeps text that would read as Markdown syntax at a line start as text', async () => {
    const out = md(p(r('# not a heading')) + p(r('- not a list')) + p(r('12. not numbered')) + p(r('---')) + p(r('   # indented')) + p(r('    four spaces')));
    expect(out).toBe('\\# not a heading\n\n\\- not a list\n\n12\\. not numbered\n\n\\---\n\n\\# indented\n\nfour spaces\n');
    const MarkdownIt = (await import('markdown-it')).default;
    expect(new MarkdownIt().render(out)).toBe(
      '<p># not a heading</p>\n<p>- not a list</p>\n<p>12. not numbered</p>\n<p>---</p>\n<p># indented</p>\n<p>four spaces</p>\n',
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
      `<w:tbl><w:tr>${tc(p(r('H')))}${tc(p(r('I')))}${tc(p(r('K')))}${tc(p(r('J')))}</w:tr>` +
        `<w:tr>${tc(p(r('a\\|b \\')))}${tc(p(r('x | y', mono)))}${tc(p(r('a\\|b\\', mono)))}${tc(p(`<w:hyperlink r:id="l1">${r('go')}</w:hyperlink>`))}</w:tr></w:tbl>`,
      { rels },
    );
    const html = new MarkdownIt().render(out);
    const cells = [...html.matchAll(/<td>(.*?)<\/td>/g)].map((m) => m[1]);
    // Code with a backslash before a pipe stays whole as text: no GFM parser reads it back as code.
    expect(cells).toEqual(['a\\|b \\', '<code>x | y</code>', 'a\\|b\\', '<a href="https://a.test/x%7Cy">go</a>']);
    // The editor's parser finds the same four cells.
    const table = gfmParse(out).children[0] as Table;
    const row = table.children[1]!;
    expect(row.children.length).toBe(4);
    expect(row.children.map((c) => toString(c))).toEqual(['a\\|b \\', 'x | y', 'a\\|b\\', 'go']);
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

  it('reads alternate content: the fallback text, or a picture in the choice', () => {
    const mc = (choice: string, fallback: string) =>
      `<mc:AlternateContent xmlns:mc="mc"><mc:Choice Requires="x">${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;
    const emoji = `<w:r>${mc('<w16se:symEx xmlns:w16se="s" w16se:font="Segoe UI Emoji" w16se:char="1F600"/>', '<w:t>😀</w:t>')}</w:r>`;
    const picture = `<w:r>${mc('<w:drawing><wp:docPr xmlns:wp="wp" descr="pic"/><a:blip xmlns:a="a" r:embed="i1"/></w:drawing>', '<w:pict/>')}</w:r>`;
    const rels = `<Relationships xmlns="x"><Relationship Id="i1" Target="media/a.png"/></Relationships>`;
    const media = new Map([['word/media/a.png', Uint8Array.from([1, 2, 3])]]);
    const out = docxToMarkdown({ document: doc(p(r('Smile ') + emoji + r(' and ') + picture)), rels, media });
    expect(out.markdown).toBe('Smile 😀 and ![pic](data:image/png;base64,AQID)\n');
  });

  it('reads text boxes once, after their paragraph, in the body and in table cells', () => {
    // As Word writes a text box: a drawing choice and a VML fallback, each with the same text.
    const box = (text: string) => {
      const content = `<w:txbxContent>${p(r(text))}</w:txbxContent>`;
      return (
        `<w:r><mc:AlternateContent xmlns:mc="mc"><mc:Choice Requires="wps"><w:drawing><wp:anchor xmlns:wp="wp"><wp:docPr id="1" name="Text Box 1"/>` +
        `<a:graphic xmlns:a="a"><a:graphicData><wps:wsp xmlns:wps="wps"><wps:txbx>${content}</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>` +
        `<mc:Fallback><w:pict><v:shape xmlns:v="v"><v:textbox>${content}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`
      );
    };
    const tc = (inner: string) => `<w:tc>${inner}</w:tc>`;
    const out = docxToMarkdown({
      document: doc(p(r('Intro') + box('Boxed *text*')) + p(r('After.')) + `<w:tbl><w:tr>${tc(p(r('H')))}</w:tr><w:tr>${tc(p(r('Cell') + box('in box')))}</w:tr></w:tbl>`),
    });
    expect(out.markdown).toBe('Intro\n\nBoxed \\*text\\*\n\nAfter.\n\n| H |\n| --- |\n| Cell in box |\n');
    expect(out.droppedImages).toBe(0);
  });

  it("reads a picture inside a text box once, as the box's", () => {
    const inBox = (id: string) =>
      `<w:r><w:drawing><wp:anchor xmlns:wp="wp"><wp:docPr id="1" name="Text Box 1"/><a:graphic xmlns:a="a"><a:graphicData><wps:wsp xmlns:wps="wps"><wps:txbx><w:txbxContent>` +
      p(r('Caption ') + `<w:r><w:drawing><wp:inline xmlns:wp="wp"><wp:docPr id="2" name="p" descr="pic ${id}"/><a:blip xmlns:a="a" r:embed="${id}"/></wp:inline></w:drawing></w:r>`) +
      `</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
    const rels = `<Relationships xmlns="x"><Relationship Id="i1" Target="media/a.png"/><Relationship Id="i2" Target="media/b.emf"/></Relationships>`;
    const media = new Map([['word/media/a.png', Uint8Array.from([1, 2, 3])]]);
    const out = docxToMarkdown({ document: doc(p(r('One') + inBox('i1')) + p(r('Two') + inBox('i2'))), rels, media });
    expect(out.markdown).toBe('One\n\nCaption ![pic i1](data:image/png;base64,AQID)\n\nTwo\n\nCaption [pic i2]\n');
    expect(out.droppedImages).toBe(1);
  });

  it("writes symbol-font characters as Unicode, and marks the ones it can't match", () => {
    const sym = (font: string, char: string) => `<w:r><w:sym w:font="${font}" w:char="${char}"/></w:r>`;
    const out = docxToMarkdown({
      document: doc(
        p(r('a') + sym('Symbol', 'F0AE') + r('b ') + sym('Symbol', '0061') + sym('Symbol', 'F0A3') + r(' ') + sym('Wingdings', 'F0FC') + r(' ') + sym('Arial', '00E9')) +
          p(r('x') + sym('Wingdings', 'F021') + r('y') + sym('Webdings', 'F061') + r('z')) +
          p(r('1') + sym('Symbol', 'F02B') + r('1') + sym('Symbol', '003D') + r('2 ') + sym('Symbol', 'F07E') + sym('Symbol', 'F060')),
      ),
    });
    expect(out.markdown).toBe('a→b α≤ ✓ é\n\nx\\[symbol\\]y\\[symbol\\]z\n\n1+1=2 ∼\\[symbol\\]\n');
    expect(out.droppedSymbols).toBe(3);
  });

  it('counts the footnotes and endnotes it leaves out', () => {
    const out = docxToMarkdown({
      document: doc(p(r('Cited') + '<w:r><w:footnoteReference w:id="1"/></w:r>' + r(' twice') + '<w:r><w:endnoteReference w:id="2"/></w:r>') + p(r('plain'))),
    });
    expect(out.markdown).toBe('Cited twice\n\nplain\n');
    expect(out.droppedNotes).toBe(2);
    expect(docxToMarkdown({ document: doc(p(r('none'))) }).droppedNotes).toBe(0);
  });

  it('keeps plain equations as code and marks structured ones', () => {
    const math = (inner: string) => `<m:oMath xmlns:m="m">${inner}</m:oMath>`;
    const mr = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`;
    const fraction = `<m:f><m:num>${mr('a')}</m:num><m:den>${mr('b')}</m:den></m:f>`;
    const out = docxToMarkdown({
      document: doc(p(r('So ') + math(mr('x=2')) + r(' and ') + math(fraction) + r('.')) + p(`<m:oMathPara xmlns:m="m">${math(mr('E=mc') + `<m:sSup><m:e>${mr('c')}</m:e><m:sup>${mr('2')}</m:sup></m:sSup>`)}</m:oMathPara>`)),
    });
    expect(out.markdown).toBe('So `x=2` and \\[equation\\].\n\n\\[equation\\]\n');
    expect(out.droppedEquations).toBe(2);
  });

  it('reads deeply nested alternate content without running out of stack', () => {
    const depth = 5000;
    const open = '<mc:AlternateContent xmlns:mc="mc"><mc:Fallback>'.repeat(depth);
    const close = '</mc:Fallback></mc:AlternateContent>'.repeat(depth);
    const out = docxToMarkdown({ document: doc(p(r('Before ') + `<w:r>${open}<w:t>deep</w:t>${close}</w:r>` + r(' after.'))) });
    expect(out.markdown).toBe('Before deep after.\n');
  });

  it('refuses a document nested too deeply to follow, with a clear message', async () => {
    const depth = 50_000;
    const zip = new JSZip();
    zip.file('word/document.xml', doc(p('<w:ins>'.repeat(depth) + r('x') + '</w:ins>'.repeat(depth))));
    await expect(docxImport('deep.docx', await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('nests its content too deeply');
  });

  it('reads alternate content with very many children', () => {
    const many = '<w:t>x</w:t>'.repeat(150_000);
    const out = docxToMarkdown({ document: doc(p(`<w:r><mc:AlternateContent xmlns:mc="mc"><mc:Fallback>${many}</mc:Fallback></mc:AlternateContent></w:r>`)) });
    expect(out.markdown).toBe('x'.repeat(150_000) + '\n');
  });

  it('leaves tracked deletions out of equations', () => {
    const math = (inner: string) => `<m:oMath xmlns:m="m">${inner}</m:oMath>`;
    const mr = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`;
    const del = (inner: string) => `<w:del w:id="1" w:author="a">${inner}</w:del>`;
    const fraction = `<m:f><m:num>${mr('a')}</m:num><m:den>${mr('b')}</m:den></m:f>`;
    const out = docxToMarkdown({
      document: doc(p(r('So ') + math(del(mr('x=1')) + `<w:ins w:id="2" w:author="a">${mr('x=2')}</w:ins>`)) + p(r('and ') + math(del(fraction) + mr('y=3')))),
    });
    expect(out.markdown).toBe('So `x=2`\n\nand `y=3`\n');
    expect(out.droppedEquations).toBe(0);
  });

  it('leaves out an equation that was wholly deleted', () => {
    const out = docxToMarkdown({ document: doc(p(r('Before') + `<m:oMath xmlns:m="m"><w:del w:id="1" w:author="a"><m:r><m:t>x=1</m:t></m:r></w:del></m:oMath>` + r(' after'))
      + p(r('And') + `<m:oMath xmlns:m="m"><m:f><m:num><w:del w:id="2" w:author="a"><m:r><m:t>a</m:t></m:r></w:del></m:num><m:den><w:del w:id="3" w:author="a"><m:r><m:t>b</m:t></m:r></w:del></m:den></m:f></m:oMath>` + r(' this.'))) });
    expect(out.markdown).toBe('Before after\n\nAnd this.\n');
    expect(out.droppedEquations).toBe(0);
  });

  it('marks a live equation that has structure but no text', () => {
    const nary = `<m:oMath xmlns:m="m"><m:nary><m:naryPr><m:chr m:val="∫"/></m:naryPr><m:sub/><m:sup/><m:e/></m:nary></m:oMath>`;
    const out = docxToMarkdown({ document: doc(p(r('See ') + nary + r('.'))) });
    expect(out.markdown).toBe('See \\[equation\\].\n');
    expect(out.droppedEquations).toBe(1);
  });

  it('leaves deleted rows out of a table in a cell', () => {
    const row = (t: string, deleted = false) => `<w:tr>${deleted ? '<w:trPr><w:del w:id="1" w:author="a"/></w:trPr>' : ''}<w:tc>${p(r(t))}</w:tc></w:tr>`;
    const inner = `<w:tbl>${row('KEPT')}${row('DELETED', true)}</w:tbl>`;
    const out = docxToMarkdown({ document: doc(`<w:tbl>${row('H')}<w:tr><w:tc>${inner}</w:tc></w:tr></w:tbl>`) });
    expect(out.markdown).toBe('| H |\n| --- |\n| KEPT |\n');
  });

  it('keeps short dash and equals lines from underlining the line above', () => {
    const br = '<w:r><w:br/></w:r>';
    const out = docxToMarkdown({ document: doc(p(r('Regards') + br + r('--')) + p(r('Total') + br + r('=='))) });
    const tree = gfmParse(out.markdown);
    expect(tree.children.map((c) => c.type)).toEqual(['paragraph', 'paragraph']);
    expect(toString(tree.children[0]!)).toBe('Regards--');
    expect(toString(tree.children[1]!)).toBe('Total==');
  });

  it('keeps each field of nested complex fields apart', () => {
    const fc = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const instr = (t: string) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`;
    const page = fc('begin') + instr('PAGE') + fc('separate') + r('3') + fc('end');
    const out = md(
      // A PAGE inside an IF's instructions, then a PAGE inside a link's shown text.
      p(fc('begin') + instr('IF ') + page + instr(' = 3 "yes" "no"') + fc('separate') + r('yes') + fc('end')) +
        p(fc('begin') + instr(' HYPERLINK "https://example.test" ') + fc('separate') + r('Page ') + page + r(' end') + fc('end') + r(' after')),
    );
    expect(out).toBe('yes\n\n[Page 3 end](https://example.test) after\n');
  });

  it('keeps a link field linked when its text runs into the next paragraph', () => {
    const fc = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const instr = (t: string) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`;
    const out = md(
      p(fc('begin') + instr(' HYPERLINK "https://example.test" ') + fc('separate') + r('first')) +
        p(r('second') + fc('end') + r(' after')) +
        // Instructions that never end don't hide the paragraphs after theirs.
        p(fc('begin') + instr('PAGE')) +
        p(r('still here')),
    );
    expect(out).toBe('[first](https://example.test)\n\n[second](https://example.test) after\n\nstill here\n');
  });

  it('keeps a link field linked across the paragraphs of a table cell', () => {
    const fc = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const instr = (t: string) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`;
    const open = fc('begin') + instr(' HYPERLINK "https://example.test" ') + fc('separate');
    // A nested table's cell is a story of its own: it isn't linked, and the link goes on after it.
    const nested = `<w:tbl><w:tr><w:tc>${p(r('inner'))}</w:tc></w:tr></w:tbl>`;
    const cell = `<w:tc>${p(open + r('first'))}${nested}${p(r('second') + fc('end'))}</w:tc>`;
    const out = md(`<w:tbl><w:tr><w:tc>${p(r('H'))}</w:tc></w:tr><w:tr>${cell}</w:tr></w:tbl>`);
    expect(out).toBe('| H |\n| --- |\n| [first](https://example.test) inner [second](https://example.test) |\n');
  });

  it("stops a field's link at its end marker, even inside a run", () => {
    const fc = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const instr = (t: string) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`;
    const out = md(
      p(fc('begin') + instr(' HYPERLINK "https://example.test" ') + fc('separate') + r('first')) +
        p(`${r('second')}<w:r><w:fldChar w:fldCharType="end"/><w:t xml:space="preserve"> after</w:t></w:r>`),
    );
    expect(out).toBe('[first](https://example.test)\n\n[second](https://example.test) after\n');
  });

  it('leaves many fields open without slowing down each paragraph', () => {
    const fc = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const n = 40_000;
    const opened = p(fc('begin') + '<w:r><w:instrText>PAGE</w:instrText></w:r>' + fc('separate') + r('x'));
    const body = opened.repeat(n) + p(r('y')).repeat(n);
    const started = performance.now();
    const out = md(body);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(out).toBe('x\n\n'.repeat(n) + 'y\n\n'.repeat(n - 1) + 'y\n');
  });

  it('keeps the fragment Word stores apart from a link', () => {
    const rels = `<Relationships xmlns="x"><Relationship Id="l1" Target="https://example.test/guide" TargetMode="External"/><Relationship Id="l2" Target="https://example.test/a#kept" TargetMode="External"/></Relationships>`;
    const fc = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const out = md(
      p(`<w:hyperlink r:id="l1" w:anchor="install">${r('one')}</w:hyperlink>${r(' ')}<w:hyperlink r:id="l2" w:anchor="other">${r('two')}</w:hyperlink>`) +
        p(`<w:fldSimple w:instr=' HYPERLINK "https://example.test/s" \\l "part" '>${r('three')}</w:fldSimple>`) +
        p(`${fc('begin')}<w:r><w:instrText xml:space="preserve"> HYPERLINK "https://example.test/c" \\l "end" </w:instrText></w:r>${fc('separate')}${r('four')}${fc('end')}`),
      { rels },
    );
    expect(out).toBe(
      '[one](https://example.test/guide#install) [two](https://example.test/a#kept)\n\n[three](https://example.test/s#part)\n\n[four](https://example.test/c#end)\n',
    );
  });

  it('reads paragraphs and tables moved with tracked changes at their new place', () => {
    const out = md(`<w:moveFrom w:id="1" w:author="a">${p(r('old place'))}</w:moveFrom>${p(r('before'))}<w:moveTo w:id="2" w:author="a">${p(r('moved'))}<w:tbl><w:tr><w:tc>${p(r('T'))}</w:tc></w:tr></w:tbl></w:moveTo>`);
    expect(out).toBe('before\n\nmoved\n\n| T |\n| --- |\n');
  });

  it('drops many line breaks before text in linear time', () => {
    const br = '<w:r><w:br/></w:r>';
    const started = performance.now();
    const out = md(p(br.repeat(80_000) + r('text') + br.repeat(80_000)));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(out).toBe('text\n');
  });

  it("takes a picture's description from its own drawing, not a text box inside it", () => {
    // The box holds a text-box shape of its own, with its own description and no picture.
    const inner = `<w:r><w:drawing><wp:anchor xmlns:wp="wp"><wp:docPr descr="inner"/><wps:txbx xmlns:wps="wps"><w:txbxContent>${p(r('deep'))}</w:txbxContent></wps:txbx></wp:anchor></w:drawing></w:r>`;
    const out = docxToMarkdown({
      document: doc(p(`<w:r><w:drawing><wp:anchor xmlns:wp="wp"><a:blip xmlns:a="a" r:embed="none"/><wps:txbx xmlns:wps="wps"><w:txbxContent>${p(r('box') + inner)}</w:txbxContent></wps:txbx></wp:anchor></w:drawing></w:r>`)),
    });
    expect(out.markdown).toBe('box\n\ndeep\n');
    expect(out.droppedImages).toBe(1);
  });

  it('keeps a text box apart from a link field open around it', () => {
    const fc = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const instr = (t: string) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`;
    const box = `<w:r><w:pict><v:shape xmlns:v="v"><v:textbox><w:txbxContent>${p(r('boxed'))}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
    const out = md(p(fc('begin') + instr(' HYPERLINK "https://example.test" ') + fc('separate') + r('link') + box) + p(r('more') + fc('end')));
    expect(out).toBe('[link](https://example.test)\n\nboxed\n\n[more](https://example.test)\n');
  });

  it("leaves out an equation inside a field's instructions", () => {
    const fc = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const instr = (t: string) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`;
    const eq = (t: string) => `<m:oMath><m:r><m:t>${t}</m:t></m:r></m:oMath>`;
    const frac = '<m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>';
    const got = docxToMarkdown({ document: doc(p(fc('begin') + instr('IF ') + eq('x=3') + frac + instr(' = 3 "yes" "no"') + fc('separate') + r('yes') + fc('end') + r(' then ') + eq('y'))) });
    expect(got.markdown).toBe('yes then `y`\n');
    expect(got.droppedEquations).toBe(0);
  });

  it('leaves out table cells deleted with tracked changes', () => {
    const cell = (t: string, del = false) => `<w:tc>${del ? '<w:tcPr><w:cellDel w:id="1" w:author="a"/></w:tcPr>' : ''}${p(r(t))}</w:tc>`;
    const row = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`;
    // The middle column is deleted; a nested table in the last cell loses its deleted cell too.
    const nested = `<w:tbl>${row(cell('in'), cell('gone inside', true))}</w:tbl>`;
    const out = md(`<w:tbl>${row(cell('A'), cell('B', true), cell('C'))}${row(cell('1'), cell('2', true), `<w:tc>${nested}</w:tc>`)}</w:tbl>`);
    expect(out).toBe('| A | C |\n| --- | --- |\n| 1 | in |\n');
  });

  it('keeps a delimiter-shaped line after a break from making a table', () => {
    const br = '<w:r><w:br/></w:r>';
    const out = md(p(r('A | B') + br + r(':--- | ---:')) + p(r('x') + br + r('| --- |')));
    const tree = gfmParse(out);
    expect(tree.children.map((c) => c.type)).toEqual(['paragraph', 'paragraph']);
    expect(toString(tree.children[0]!)).toBe('A | B:--- | ---:');
    expect(toString(tree.children[1]!)).toBe('x| --- |');
    expect(tree.children[0]!.type === 'paragraph' && tree.children[0].children.some((n) => n.type === 'break')).toBe(true);
  });

  it('finds trailing spaces in linear time', () => {
    const started = performance.now();
    const out = md(p(r(`a${' '.repeat(100_000)}b`)));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(out).toBe(`a${' '.repeat(100_000)}b\n`);
  });

  it('keeps text in bidirectional wrappers', () => {
    const out = docxToMarkdown({ document: doc(p(r('A ') + `<w:dir w:val="rtl">${r('שלום')}</w:dir>` + r(' B ') + `<w:bdo w:val="rtl">${r('عالم')}</w:bdo>`)) });
    expect(out.markdown).toBe('A שלום B عالم\n');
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

  it('unpacks the picture a drawing shows when its alternate copies differ', async () => {
    const zip = new JSZip();
    const rels = `<Relationships xmlns="x"><Relationship Id="a" Target="media/a.png"/><Relationship Id="b" Target="media/b.png"/></Relationships>`;
    zip.file('word/media/a.png', Uint8Array.from([1, 2, 3]));
    zip.file('word/media/b.png', Uint8Array.from([4, 5, 6]));
    const blip = (id: string) => `<wp:inline xmlns:wp="wp"><wp:docPr id="1" name="p" descr="${id}"/><a:blip xmlns:a="a" r:embed="${id}"/></wp:inline>`;
    zip.file('word/document.xml', doc(p(`<w:r><w:drawing><mc:AlternateContent xmlns:mc="mc"><mc:Choice Requires="x">${blip('a')}</mc:Choice><mc:Fallback>${blip('b')}</mc:Fallback></mc:AlternateContent></w:drawing></w:r>`)));
    zip.file('word/_rels/document.xml.rels', rels);
    const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array' }));
    expect(got.content).toBe('![a](data:image/png;base64,AQID)\n');
    expect(got.droppedImages).toBe(0);
  });

  it('unpacks only the pictures the document uses', async () => {
    const unused = Math.ceil(MEDIA_LIMIT / IMAGE_BUDGET);
    const rel = (id: string, target: string) => `<Relationship Id="${id}" Target="${target}"/>`;
    // The one kept is quoted with apostrophes.
    const picOf = (id: string, q = '"') => `<w:r><w:drawing><wp:inline xmlns:wp="wp"><wp:docPr id="1" name="p" descr="kept"/><a:blip xmlns:a="a" r:embed=${q}${id}${q}/></wp:inline></w:drawing></w:r>`;
    const big = Array.from({ length: unused }, (_, i) => picOf(`u${i}`)).join('');
    const kept = p(picOf('used', "'"));
    const table = (row: string) => `<w:tbl><w:tr><w:tc>${p(r('H'))}</w:tc></w:tr>${row}</w:tbl>`;
    // The big pictures are referenced nowhere, or only in deleted runs, a deleted row, a deleted
    // cell or an alternate copy that isn't read.
    const bodies = [
      kept,
      p(`<w:del w:id="1" w:author="a">${big}</w:del>`) + kept,
      kept + table(`<w:tr><w:trPr><w:del w:id="2" w:author="a"/></w:trPr><w:tc>${p(big)}</w:tc></w:tr>`),
      kept + table(`<w:tr><w:tc>${p(r('B'))}</w:tc><w:tc><w:tcPr><w:cellDel w:id="3" w:author="a"/></w:tcPr>${p(big)}</w:tc></w:tr>`),
      // Alternate content: the choice with the picture is read, so its fallback's pictures aren't used.
      p(`<w:r><mc:AlternateContent xmlns:mc="mc"><mc:Choice Requires="wps">${picOf('used', "'").slice(5, -6)}</mc:Choice><mc:Fallback>${big}</mc:Fallback></mc:AlternateContent></w:r>`),
    ];
    for (const body of bodies) {
      const zip = new JSZip();
      const rels = [];
      for (let i = 0; i < unused; i++) {
        rels.push(rel(`u${i}`, `media/unused${i}.png`));
        zip.file(`word/media/unused${i}.png`, new Uint8Array(IMAGE_BUDGET));
      }
      rels.push(rel('used', 'media/small.png'));
      zip.file('word/media/small.png', Uint8Array.from([1, 2, 3]));
      zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="x">${rels.join('')}</Relationships>`);
      zip.file('word/document.xml', doc(body));
      const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array' }));
      expect(got.content.startsWith('![kept](data:image/png;base64,AQID)\n')).toBe(true);
      expect(got.droppedImages).toBe(0);
    }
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

  it('reads parts written as UTF-16, as their byte-order mark says', async () => {
    const utf16 = (text: string, bigEndian: boolean) => {
      const out = new Uint8Array(2 + text.length * 2);
      out.set(bigEndian ? [0xfe, 0xff] : [0xff, 0xfe]);
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        out[2 + i * 2 + (bigEndian ? 1 : 0)] = c & 0xff;
        out[2 + i * 2 + (bigEndian ? 0 : 1)] = c >> 8;
      }
      return out;
    };
    for (const bigEndian of [false, true]) {
      const zip = new JSZip();
      zip.file('word/document.xml', utf16(`<?xml version="1.0" encoding="UTF-16"?>${doc(p(r('Grüße')))}`, bigEndian));
      const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array' }));
      expect(got.content).toBe('Grüße\n');
    }
  });

  it('refuses what isn’t a Word document, or is too large', async () => {
    await expect(docxImport('x.docx', new TextEncoder().encode('not a zip'))).rejects.toThrow(/isn’t a Word document/);
    const zip = new JSZip();
    zip.file('other.xml', '<a/>');
    await expect(docxImport('x.docx', await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow(/isn’t a Word document/);
    const bodiless = new JSZip();
    bodiless.file('word/document.xml', `<w:document ${W}/>`);
    await expect(docxImport('x.docx', await bodiless.generateAsync({ type: 'uint8array' }))).rejects.toThrow(/isn’t a Word document/);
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
    const over = await readCapped(f, 100_000);
    expect(over.data).toBeNull();
    // What was unpacked before it stopped is counted.
    expect(over.read).toBeGreaterThan(100_000);
    expect(over.read).toBeLessThan(200_000);
    const whole = await readCapped(f, 200_000);
    expect(whole.data?.length).toBe(200_000);
    expect(whole.read).toBe(200_000);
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

  it('keeps an explicit 0 as a list’s start, from a level or an override', () => {
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="0"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="x"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="0"/></w:lvlOverride></w:num>
      <w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>`;
    expect(md(li('zero', 1) + li('one', 1) + p(r('x')) + li('again', 2) + p(r('y')) + li('unreadable', 3), { numbering })).toBe(
      '0. zero\n1. one\n\nx\n\n0. again\n\ny\n\n1. unreadable\n',
    );
  });

  it('handles very many backtick runs in code without running out of stack', () => {
    const many = '`a'.repeat(150_000);
    const out = md(p(r(many, '<w:rFonts w:ascii="Consolas"/>')));
    expect(out.length).toBeGreaterThan(many.length);
  });

  it('keeps the spaces at both ends of inline code', async () => {
    const MarkdownIt = (await import('markdown-it')).default;
    const out = md(p(r('a') + r(' x ', '<w:rFonts w:ascii="Consolas"/>') + r('b')));
    expect(new MarkdownIt().renderInline(out.trim())).toBe('a<code> x </code>b');
  });

  it('keeps parentheses and spaces inside a link’s address', async () => {
    const MarkdownIt = (await import('markdown-it')).default;
    const rels = `<Relationships xmlns="x"><Relationship Id="l1" Target="https://example.test/a)b (c)" TargetMode="External"/></Relationships>`;
    const out = md(p(`<w:hyperlink r:id="l1">${r('site')}</w:hyperlink>`), { rels });
    expect(new MarkdownIt().renderInline(out.trim())).toBe('<a href="https://example.test/a%29b%20%28c%29">site</a>');
  });

  it('leaves out table rows deleted with tracked changes', () => {
    const tc = (t: string) => `<w:tc>${p(r(t))}</w:tc>`;
    const out = md(
      `<w:tbl><w:tr><w:trPr><w:del w:id="1" w:author="a"/></w:trPr>${tc('DELETED')}</w:tr><w:tr>${tc('Head')}</w:tr><w:tr>${tc('1')}</w:tr></w:tbl>`,
    );
    expect(out).toBe('| Head |\n| --- |\n| 1 |\n');
  });

  it('keeps table rows and cells inside content controls and custom XML', () => {
    const tc = (t: string) => `<w:tc>${p(r(t))}</w:tc>`;
    const sdt = (inner: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
    const out = md(
      `<w:tbl>${sdt(`<w:tr>${tc('A')}${tc('B')}${tc('C')}</w:tr>`)}` +
        `<w:tr>${sdt(tc('1'))}<w:customXml w:element="x">${tc('2')}</w:customXml>${tc('3')}</w:tr>` +
        `<w:customXml w:element="rows">${sdt(`<w:tr>${tc('4')}${tc('5')}${tc('6')}</w:tr>`)}</w:customXml></w:tbl>`,
    );
    expect(out).toBe('| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n');
  });

  it('nests items under a list that starts below its first level', async () => {
    const MarkdownIt = (await import('markdown-it')).default;
    const out = md(li('parent', 1, 1) + li('child', 1, 2) + li('sibling', 1, 1), { numbering: NUMBERING });
    const html = new MarkdownIt().render(out).replace(/\n/g, '');
    expect(html).toBe('<ol><li>parent<ul><li>child</li></ul></li><li>sibling</li></ol>');
  });

  it('takes a heading at any level as the title', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', doc(p(r('intro')) + p(r('Level *two*'), '<w:outlineLvl w:val="1"/>')));
    expect((await docxImport('file.docx', await zip.generateAsync({ type: 'uint8array' }))).title).toBe('Level *two*');
  });

  it('unpacks only the pictures the document uses', async () => {
    const zip = new JSZip();
    const rels = `<Relationships xmlns="x"><Relationship Id="i1" Target="media/kept.png"/></Relationships>`;
    for (let k = 0; k < 5; k++) zip.file(`word/media/unused${k}.png`, new Uint8Array(IMAGE_BUDGET));
    zip.file('word/media/kept.png', new Uint8Array(100));
    zip.file('word/document.xml', doc(p(`<w:r><w:drawing><wp:docPr xmlns:wp="wp" descr="kept"/><a:blip xmlns:a="a" r:embed="i1"/></w:drawing></w:r>`)));
    zip.file('word/_rels/document.xml.rels', rels);
    const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(got.droppedImages).toBe(0);
    expect(got.content).toMatch(/^!\[kept\]\(data:image\/png;base64,/);
  });

  it('counts pictures it stopped unpacking toward the limit for them all', async () => {
    const zip = new JSZip();
    const ids = Array.from({ length: 6 }, (_, k) => k);
    const rels = `<Relationships xmlns="x">${ids.map((k) => `<Relationship Id="i${k}" Target="media/p${k}.png"/>`).join('')}<Relationship Id="s" Target="media/small.png"/></Relationships>`;
    const pic = (id: string) => `<w:r><w:drawing><wp:docPr xmlns:wp="wp" descr="${id}"/><a:blip xmlns:a="a" r:embed="${id}"/></w:drawing></w:r>`;
    for (const k of ids) zip.file(`word/media/p${k}.png`, new Uint8Array(IMAGE_BUDGET + 1));
    zip.file('word/media/small.png', new Uint8Array(100));
    zip.file('word/document.xml', doc(p(ids.map((k) => pic(`i${k}`)).join('') + pic('s'))));
    zip.file('word/_rels/document.xml.rels', rels);
    const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    // Four oversized pictures use up the allowance: the small one after them isn't unpacked.
    expect(got.droppedImages).toBe(7);
    expect(got.content).not.toContain('data:image');
  });

  it('writes other whitespace in a link’s address as UTF-8', () => {
    const rels = `<Relationships xmlns="x"><Relationship Id="l1" Target="https://example.test/a\u2003b" TargetMode="External"/></Relationships>`;
    expect(md(p(`<w:hyperlink r:id="l1">${r('site')}</w:hyperlink>`), { rels })).toBe('[site](https://example.test/a%E2%80%83b)\n');
  });

  it('keeps the spaces after a newline inside inline code', async () => {
    const MarkdownIt = (await import('markdown-it')).default;
    const out = md(p(r('x ') + r('a\n  b', '<w:rFonts w:ascii="Consolas"/>') + r(' y')));
    expect(new MarkdownIt().renderInline(out.trim())).toBe('x <code>a   b</code> y');
  });

  it('unpacks a picture the document names more than once only once', async () => {
    const zip = new JSZip();
    const big = Array.from({ length: 4 }, (_, k) => `<Relationship Id="b${k}" Target="media/big.png"/>`).join('');
    const rels = `<Relationships xmlns="x">${big}<Relationship Id="s" Target="media/small.png"/></Relationships>`;
    const pic = (id: string) => `<w:r><w:drawing><wp:docPr xmlns:wp="wp" descr="${id}"/><a:blip xmlns:a="a" r:embed="${id}"/></w:drawing></w:r>`;
    zip.file('word/media/big.png', new Uint8Array(IMAGE_BUDGET + 1));
    zip.file('word/media/small.png', new Uint8Array(100));
    zip.file('word/document.xml', doc(p(pic('b0') + pic('b1') + pic('b2') + pic('b3') + pic('s'))));
    zip.file('word/_rels/document.xml.rels', rels);
    const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(got.droppedImages).toBe(4);
    expect(got.content).toContain('![s](data:image/png;base64,');
  });

  it('starts a nested numbered list that doesn’t start at 1 after a blank line', () => {
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="5"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    </w:numbering>`;
    const out = md(li('parent', 1) + li('five', 1, 1), { numbering });
    expect(out).toBe('- parent\n\n  5. five\n');
    const top = gfmParse(out).children[0] as List;
    const nested = top.children[0]!.children.find((n) => n.type === 'list') as List | undefined;
    expect(nested?.start).toBe(5);
    expect(toString(nested!)).toBe('five');
  });

  it('keeps a heading’s closing #s as text, and C# as it is', () => {
    const out = md(p(r('Issue #'), '<w:outlineLvl w:val="0"/>') + p(r('C#'), '<w:outlineLvl w:val="0"/>'));
    expect(out).toBe('# Issue \\#\n\n# C#\n');
    expect(gfmParse(out).children.map((h) => toString(h))).toEqual(['Issue #', 'C#']);
  });

  it('keeps ampersands and backslashes in a link’s address as written', () => {
    const rels = `<Relationships xmlns="x"><Relationship Id="l1" Target="https://a.test/?q=a&amp;copy;&amp;b=1\\_c" TargetMode="External"/></Relationships>`;
    const out = md(p(`<w:hyperlink r:id="l1">${r('go')}</w:hyperlink>`), { rels });
    const para = gfmParse(out).children[0] as Paragraph;
    const link = para.children[0] as Link;
    expect(link.url).toBe('https://a.test/?q=a&copy;&b=1\\_c');
  });

  it('writes a picture used many times as its description once the content would be too long', async () => {
    const zip = new JSZip();
    const rels = `<Relationships xmlns="x"><Relationship Id="i1" Target="media/p.png"/></Relationships>`;
    const pic = `<w:r><w:drawing><wp:docPr xmlns:wp="wp" descr="pic"/><a:blip xmlns:a="a" r:embed="i1"/></w:drawing></w:r>`;
    zip.file('word/media/p.png', new Uint8Array(IMAGE_BUDGET));
    zip.file('word/document.xml', doc(p(pic.repeat(500))));
    zip.file('word/_rels/document.xml.rels', rels);
    const got = await docxImport('x.docx', await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(got.content).not.toContain('data:image');
    expect(got.content.startsWith('[pic][pic]')).toBe(true);
    expect(got.droppedImages).toBe(500);
  });

  it('turns down a sparse table that would grow past the content limit, before writing it', async () => {
    const zip = new JSZip();
    const tc = `<w:tc>${p(r('x'))}</w:tc>`;
    const n = 3000;
    const body = `<w:tbl><w:tr>${tc.repeat(n)}</w:tr>${`<w:tr>${tc}</w:tr>`.repeat(n)}</w:tbl>`;
    // The conversion stops before writing the padded table out.
    expect(() => docxToMarkdown({ document: doc(body) })).toThrow(TooLong);
    zip.file('word/document.xml', doc(body));
    const file = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    await expect(docxImport('x.docx', file)).rejects.toThrow('too large');
  });

  it('keeps the other marker on every item of a restarted list', () => {
    const out = md(li('first', 3) + li('restart-1', 2) + li('restart-2', 2), { numbering: NUMBERING });
    expect(out).toBe('1. first\n\n5) restart-1\n6) restart-2\n');
    const lists = gfmParse(out).children.filter((n): n is List => n.type === 'list');
    expect(lists.map((l) => [l.start, l.children.length])).toEqual([
      [1, 1],
      [5, 2],
    ]);
  });

  it('counts the closing newline toward the content limit', () => {
    const exact = 'x'.repeat(MAX_CONTENT);
    expect(() => docxToMarkdown({ document: doc(p(r(exact))) })).toThrow(TooLong);
    expect(docxToMarkdown({ document: doc(p(r(exact.slice(1)))) }).markdown.length).toBe(MAX_CONTENT);
  });
});
