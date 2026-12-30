import { describe, expect, it } from 'vitest';
import { canSuggest, checkCode, cleanCode, cleanExplanation, codeRequest, EXPLAIN_RULES, explainRequest, mergeWithCell, roughDefs } from '../src/notebook/assist';
import { renderSystemPrompt, DEFAULT_SYSTEM_PROMPT } from '../src/chat/system-prompt';

describe('notebook help', () => {
  it('asks for the cell with the names other cells define, newest cells first when cut', () => {
    const req = codeRequest({ cell: '# squares of 1..10', defined: ['n', 'data'], others: ['n = 10', 'data = [1, 2]'] }, 4000)!;
    expect(req.turns[0]!.content).toMatch(/Python code only/);
    const ask = req.turns[1]!.content;
    expect(ask).toMatch(/don't assign, import or define any of them again: n, data/);
    expect(ask).toMatch(/n = 10\n\ndata = \[1, 2\]/);
    expect(ask).toMatch(/# squares of 1\.\.10/);
    const tight = codeRequest({ cell: '# x', defined: [], others: ['a = 1'.repeat(200), 'b = 2'] }, 300)!;
    expect(tight.turns[1]!.content).toMatch(/b = 2/);
    expect(tight.turns[1]!.content).not.toMatch(/a = 1a = 1/);
    expect(canSuggest('  ')).toBe(false);
    // The whole cell or nothing: the reply replaces all of it.
    const long = `# total\n${'x = 1\n'.repeat(200)}`;
    expect(codeRequest({ cell: long, defined: [], others: [] }, 600)).toBeNull();
    const fits = codeRequest({ cell: long, defined: [], others: ['a = 1'.repeat(400)] }, 3000)!;
    expect(fits.turns[1]!.content).toContain(long.trim());
    expect(fits.turns[1]!.content).not.toContain('a = 1');
  });

  it('takes the code out of a chatty reply', () => {
    expect(cleanCode('Sure! Here is the code:\n```python\nx = [i * i for i in range(1, 11)]\nx\n```\nThis makes a list.')).toBe(
      'x = [i * i for i in range(1, 11)]\nx',
    );
    expect(cleanCode('<think>hmm</think>\nHere is the code:\ntotal = sum(data)\ntotal')).toBe('total = sum(data)\ntotal');
    expect(cleanCode('html = "<think>literal</think>"\nhtml')).toBe('html = "<think>literal</think>"\nhtml');
    // A closing fence is a line of its own, at least as long as the opening one.
    expect(cleanCode('```python\ndoc = """\n```example\n"""\ndoc\n```')).toBe('doc = """\n```example\n"""\ndoc');
    // A fence inside an unfenced reply's string is part of the code.
    const doc = 'doc = """\n```python\nx = 1\n```\n"""\ndoc';
    expect(cleanCode(doc)).toBe(doc);
    expect(cleanCode("Here's the code:\n```python\nx = 1\n```")).toBe('x = 1');
    expect(cleanCode('````python\ns = """\n```\n"""\n````')).toBe('s = """\n```\n"""');
  });

  it('checks the code: something to run, valid, and no name taken by another cell', () => {
    expect(checkCode('# only a comment', [])).toEqual({ ok: false, reason: 'no code' });
    expect(checkCode('x = 1', ['x'], { defs: ['x'] })).toEqual({ ok: false, reason: 'redefines x' });
    expect(checkCode('x = (', [], { defs: [], error: 'SyntaxError: x' })).toEqual({ ok: false, reason: 'SyntaxError: x' });
    expect(checkCode('y = n * 2\ny', ['n'], { defs: ['y'] })).toEqual({ ok: true, code: 'y = n * 2\ny' });
    // A name it reads must come from another cell (Python's analysis lists those that aren't builtins).
    expect(checkCode('y = m * 2', ['n'], { defs: ['y'], missing: ['m'] })).toEqual({ ok: false, reason: 'uses m, which no cell defines' });
    expect(checkCode('y = n * 2', ['n'], { defs: ['y'], missing: ['n'] }).ok).toBe(true);
    // ...or at least appear in one: a cell that doesn't parse is read roughly, which can miss names.
    expect(checkCode('y = m * 2', [], { defs: ['y'], missing: ['m'] }, ['with open("f") as m:\n    pass\nbad (']).ok).toBe(true);
    expect(checkCode('y = m * 2', [], { defs: ['y'], missing: ['m'] }, ['mm = 1  # m2']).ok).toBe(false);
    expect(checkCode('y = größe * 2', [], { defs: ['y'], missing: ['größe'] }, ['größe_x = 1']).ok).toBe(false);
    expect(checkCode('y = größe * 2', [], { defs: ['y'], missing: ['größe'] }, ['größe = 1']).ok).toBe(true);
    // A combining mark after a name makes it another name.
    expect(checkCode('print(x)', [], { defs: [], missing: ['x'] }, ['x\u0301 = 1']).ok).toBe(false);
    expect(checkCode('print(x)', [], { defs: [], missing: ['x'] }, ['x_1 = 1']).ok).toBe(false);
    expect(checkCode('<|im_start|>assistant\nx = 1', []).ok).toBe(false);
    // Without Python, a close reading of the names still catches a clash.
    expect(checkCode('n = 20', ['n'])).toEqual({ ok: false, reason: 'redefines n' });
  });

  it('keeps the person’s comments when the model drops them', () => {
    expect(mergeWithCell('# squares\n', 'sq = [1, 4]')).toBe('# squares\nsq = [1, 4]');
    expect(mergeWithCell('# squares', '# squares\nsq = [1, 4]')).toBe('# squares\nsq = [1, 4]');
    expect(mergeWithCell('x = ', 'x = 1')).toBe('x = 1');
    expect(mergeWithCell('# first\n# second', '# first\nx = 1')).toBe('# second\n# first\nx = 1');
    expect(mergeWithCell('# first', '# first example\nx = 1')).toBe('# first\n# first example\nx = 1');
  });

  it('reads the names a cell defines without Python', () => {
    expect(roughDefs('report = """\nn = 20\n"""\nreport')).toEqual(['report']);
    expect(roughDefs("s = 'y = 1'  # z = 2\nt = \"it's\"")).toEqual(['s', 't']);
    expect(roughDefs('x: int = 1\na = b = 1\nc = d == 1\nif x:\n    pass\nelse:\n    pass')).toEqual(['x', 'a', 'b', 'c']);
    expect(checkCode('b = 2', ['b'])).toEqual({ ok: false, reason: 'redefines b' });
    // Module-level blocks bind names; function and class bodies don't.
    expect(roughDefs('if x:\n    total = 1\n    for k in y:\n        seen = k\nelse:\n    pass')).toEqual(['total', 'k', 'seen']);
    expect(roughDefs('if x:\n    def f():\n        inner = 1\n    after = 2\nclass C:\n    attr = 1\nlast = 3')).toEqual(['f', 'after', 'C', 'last']);
    expect(roughDefs('match: int = 1\ncase = 2')).toEqual(['match', 'case']);
    // Continuation lines bind nothing, in a suggestion or in another cell.
    const call = 'result = sorted(data,\n    reverse=True)\nif x:\n    total = f(a,\n              key=1)\nlong = 1 + \\\n    other';
    expect(roughDefs(call)).toEqual(['result', 'total', 'long']);
    expect(roughDefs('a = \\\nb = 1')).toEqual(['a', 'b']);
    // Without Python, a reply cut off inside brackets fails; brackets in strings and comments don't count.
    expect(checkCode('x = foo(\ny = 1', [])).toEqual({ ok: false, reason: 'unclosed bracket' });
    expect(checkCode('x = "(" # (\ny = 1', [])).toEqual({ ok: true, code: 'x = "(" # (\ny = 1' });
    expect(checkCode('x = foo(', [], { defs: ['x'] }).ok).toBe(true);
    // f-strings can nest quotes in their braces, so they're left to Python's check on Run.
    expect(checkCode('x = f"{data["("]}"', []).ok).toBe(true);
    expect(checkCode("x = rf'{a}('", []).ok).toBe(true);
    expect(checkCode('x = elf("(")\ny = 1', []).ok).toBe(true);
    expect(checkCode('x = elf("(")\ny = g(', [])).toEqual({ ok: false, reason: 'unclosed bracket' });
    // An f in a comment or inside an ordinary string isn't an f-string.
    expect(checkCode('x = foo(  # say f"hi"', [])).toEqual({ ok: false, reason: 'unclosed bracket' });
    expect(checkCode('x = foo("say f\'hi\'",', [])).toEqual({ ok: false, reason: 'unclosed bracket' });
    expect(checkCode('a = \\\nb = 1', ['b'])).toEqual({ ok: false, reason: 'redefines b' });
    expect(checkCode('result = sorted(data,\n    reverse=True)\nresult', ['reverse'])).toEqual({ ok: true, code: 'result = sorted(data,\n    reverse=True)\nresult' });
    expect(
      roughDefs('import math, numpy as np\nfrom os import path, sep as s\nx, y = 1, 2\ntotal += 1\ndef f():\n    inner = 1\nclass C: pass\nfor i, j in z:\n    pass\n_private = 1\nif x == 1: pass'),
    ).toEqual(['math', 'np', 'path', 's', 'x', 'y', 'total', 'f', 'C', 'i', 'j']);
  });

  it('tells the model it is writing notebook Python', () => {
    const env = { task: 'notebook' as const, tools: {} as never, date: new Date(2026, 0, 1) };
    expect(renderSystemPrompt('{task}', env)).toMatch(/Python in a notebook/);
    expect(renderSystemPrompt(DEFAULT_SYSTEM_PROMPT, env)).not.toMatch(/Wikipedia/);
  });

  it('asks why a cell failed, with its error cut from the start to fit', () => {
    const error = `Traceback (most recent call last):\n${'  File "<cell>", line 1\n'.repeat(200)}NameError: name 'totl' is not defined`;
    const req = explainRequest({ cell: 'print(totl)', error, defined: ['total'] }, 2000, 'Be accurate.')!;
    expect(req.turns[0]!.content).toMatch(/^Be accurate\.\n\nExplain in plain words/);
    const ask = req.turns[1]!.content;
    expect(ask).toContain('Names other cells define: total.');
    expect(ask).toContain('print(totl)');
    expect(ask).toContain("NameError: name 'totl' is not defined");
    expect(ask).toContain('<<<\n…');
    expect(ask.length).toBeLessThan(2000);
    // A cell too long to show whole isn't explained.
    expect(explainRequest({ cell: 'x = 1\n'.repeat(1000), error: 'E', defined: [] }, 2000)).toBeNull();
  });

  it('leaves room for the error, and fits the names in what is left', () => {
    const error = 'ZeroDivisionError: division by zero';
    const head = EXPLAIN_RULES.length + 400;
    // A cell that would leave no room for the error isn't explained.
    expect(explainRequest({ cell: 'x'.repeat(4008 - head), error, defined: [] }, 4008)).toBeNull();
    const fits = explainRequest({ cell: 'x'.repeat(4008 - head - error.length), error, defined: [] }, 4008)!;
    expect(fits.turns[1]!.content).toContain(error);
    // Long names are cut to fit; the error stays whole.
    const defined = Array.from({ length: 40 }, (_, i) => `name_${i}_${'y'.repeat(100)}`);
    const req = explainRequest({ cell: '1/0', error, defined }, 4008)!;
    const ask = req.turns[1]!.content;
    expect(ask).toContain(error);
    expect(ask).toContain('name_0_');
    expect(ask).not.toContain('name_39_');
    expect(req.turns[0]!.content.length + ask.length).toBeLessThan(4008 - 200);
    // A name too long to fit is skipped, and a short one after it still goes in.
    const skip = explainRequest({ cell: '1/0', error, defined: ['z'.repeat(700), 'total'] }, 4008)!;
    expect(skip.turns[1]!.content).toContain('Names other cells define: total.');
  });

  it('keeps an explanation, without reasoning, a preamble or chat-template text', () => {
    expect(cleanExplanation('<think>hmm</think>\nSure! `totl` is a typo for `total`.')).toBe('`totl` is a typo for `total`.');
    expect(cleanExplanation('  The list has 3 items, so index 5 is past its end.  ')).toBe('The list has 3 items, so index 5 is past its end.');
    expect(cleanExplanation('<|im_start|>assistant')).toBe('');
    expect(cleanExplanation('<think>still thinking')).toBe('');
    // Reasoning after a preamble goes too, and a word that only starts like one stays.
    expect(cleanExplanation('Sure!\n<think>check</think>\nIt divides by zero.')).toBe('It divides by zero.');
    expect(cleanExplanation('Sure, here’s why: `total` is undefined.')).toBe('`total` is undefined.');
    expect(cleanExplanation('Surely `total` is undefined. Define it first.')).toBe('Surely `total` is undefined. Define it first.');
    expect(cleanExplanation('Sure, `total` is undefined.')).toBe('Sure, `total` is undefined.');
    // At most three sentences; a dot in code isn't a sentence's end.
    expect(cleanExplanation('One. Two `a.b` here. Three! Four? Five.')).toBe('One. Two `a.b` here. Three!');
    const abbr = 'The name is undefined. The class belongs to collections. Import the class, e.g. Counter, before using it.';
    expect(cleanExplanation(abbr)).toBe(abbr);
    expect(cleanExplanation('The cell failed. x is undefined. y uses x. z uses y.')).toBe('The cell failed. x is undefined. y uses x.');
    const long = cleanExplanation('word '.repeat(400));
    expect(long.length).toBeLessThanOrEqual(1201);
    expect(long.endsWith('word…')).toBe(true);
  });
});
