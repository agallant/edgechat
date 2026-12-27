import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The notebook runtime is plain Python; the system's Python runs it here (Pyodide runs it in the app).
const dir = fileURLToPath(new URL('../src/notebook/', import.meta.url));
const py = (call: string): unknown =>
  JSON.parse(
    execFileSync('python3', ['-I', '-c', `import sys; sys.path.insert(0, sys.argv[1]); import runtime, json; print(${call})`, dir], {
      encoding: 'utf8',
    }),
  );
const analyze = (code: string) => py(`runtime.analyze(${JSON.stringify(code)})`) as { defs: string[]; refs: string[] };
const marimo = (source: string) => (py(`runtime.parse_marimo(${JSON.stringify(source)})`) as { cells: string[] }).cells;

describe('notebook runtime: the names a cell defines and reads', () => {
  it('leaves out names an enclosing function binds', () => {
    expect(analyze('def f(x):\n    def g():\n        return x\n    return g()')).toEqual({ defs: ['f'], refs: [] });
    expect(analyze('def f(x):\n    x += 1\n    return x')).toEqual({ defs: ['f'], refs: [] });
    // A `global` in a nested function is that function's, not the outer one's.
    expect(analyze('def f(x):\n    x += 1\n    def g():\n        global x\n    return x')).toEqual({ defs: ['f'], refs: [] });
  });

  it('counts `x += 1` as a read at the top level, and in a function that declares x global', () => {
    expect(analyze('x += 1').refs).toEqual(['x']);
    expect(analyze('def h():\n    global z\n    z += 1').refs).toEqual(['z']);
    expect(analyze('def h():\n    return y').refs).toEqual(['y']);
  });

  it('counts `x += 1` in a class body as a read of the global x, until the class binds x itself', () => {
    expect(analyze('class C:\n    x += 1\nC.x').refs).toEqual(['x']);
    expect(analyze('class D:\n    k = 1\n    k += 1').refs).toEqual([]);
    expect(analyze('class E:\n    def m(self):\n        q += 1').refs).toEqual([]);
  });

  it('follows what a class body has certainly bound, through ifs, loops and annotations', () => {
    // Bound in both branches: k is the class's own; in one branch only, it may be the global.
    expect(analyze('class C:\n    if c:\n        k = 1\n    else:\n        k = 2\n    k += 1').refs).toEqual(['c']);
    expect(analyze('class C:\n    if c:\n        k = 1\n    k += 1').refs).toEqual(['c', 'k']);
    expect(analyze('class C:\n    if True:\n        x += 1').refs).toEqual(['x']);
    expect(analyze('class C:\n    x = 1\n    if True:\n        x += 1').refs).toEqual([]);
    // `x: int` and `x[0] = 1` don't bind the name x.
    expect(analyze('class C:\n    x: int\n    x += 1').refs).toEqual(['int', 'x']);
    expect(analyze('class C:\n    x[0] = 1\n    x += 1').refs).toEqual(['x']);
  });

  it('leaves out a class name declared nonlocal, which is the enclosing function’s', () => {
    expect(analyze('def f(x):\n    class C:\n        nonlocal x\n        x += 1\n    return x').refs).toEqual([]);
  });

  it('keeps builtin names, so a cell that defines `sum` is the one the others read', () => {
    expect(analyze('sum + 1').refs).toEqual(['sum']);
    expect(analyze('sum = 7').defs).toEqual(['sum']);
  });
});

describe('notebook runtime: reading a marimo file', () => {
  const cell = (body: string) => `import marimo\napp = marimo.App()\n\n@app.cell\ndef _():\n${body}\n`;

  it('keeps a decorator on the first statement, and comments anywhere in the cell', () => {
    const src = cell('    # lead\n\n    @dataclass\n    class Point:\n        x: int\n    value = 1\n    # Explain the value.\n    return (value,)');
    expect(marimo(src)).toEqual(['# lead\n\n@dataclass\nclass Point:\n    x: int\nvalue = 1\n# Explain the value.']);
  });

  it('keeps statements that share a line with the closing return', () => {
    expect(marimo(cell('    value = 1; return (value,)'))).toEqual(['value = 1']);
    expect(marimo(cell('    a = 1\n    b = 2; c = 3; return (a,)'))).toEqual(['a = 1\nb = 2; c = 3']);
  });

  it('reads a cell written on the `def` line, and counts columns in bytes', () => {
    const one = (body: string) => `import marimo\napp = marimo.App()\n\n@app.cell\n${body}\n`;
    expect(marimo(one('def _(): return'))).toEqual(['']);
    expect(marimo(one('def _(): value = 1; return (value,)'))).toEqual(['value = 1']);
    expect(marimo(cell('    value = "é"; return (value,)'))).toEqual(['value = "é"']);
  });

  it('keeps the comments of a cell that is only `pass`', () => {
    expect(marimo(cell('    # only a comment\n    pass\n    return'))).toEqual(['# only a comment']);
    expect(marimo(cell('    return'))).toEqual(['']);
  });

  it('takes off marimo’s indentation, and leaves a string’s text at column 0 as it is', () => {
    const src = cell('    text = """hello\nworld\n"""\n    t2 = """a\n    b"""\n    return (text,)');
    expect(marimo(src)).toEqual(['text = """hello\nworld\n"""\nt2 = """a\nb"""']);
  });
});
