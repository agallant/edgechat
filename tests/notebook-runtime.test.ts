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
  });

  it('counts `x += 1` as a read at the top level, and in a function that declares x global', () => {
    expect(analyze('x += 1').refs).toEqual(['x']);
    expect(analyze('def h():\n    global z\n    z += 1').refs).toEqual(['z']);
    expect(analyze('def h():\n    return y').refs).toEqual(['y']);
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

  it('keeps the comments of a cell that is only `pass`', () => {
    expect(marimo(cell('    # only a comment\n    pass\n    return'))).toEqual(['# only a comment']);
    expect(marimo(cell('    return'))).toEqual(['']);
  });

  it('takes off marimo’s indentation, and leaves a string’s text at column 0 as it is', () => {
    const src = cell('    text = """hello\nworld\n"""\n    t2 = """a\n    b"""\n    return (text,)');
    expect(marimo(src)).toEqual(['text = """hello\nworld\n"""\nt2 = """a\nb"""']);
  });
});
