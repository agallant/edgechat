import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

// Each check starts a Python process, which takes far longer on a busy CI runner than here.
vi.setConfig({ testTimeout: 60_000 });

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

describe('notebook runtime: the modules a cell imports', () => {
  const imports = (code: string) => py(`runtime.imports(${JSON.stringify(code)})`) as string[];
  it('lists the modules that aren\u2019t part of Python, wherever the import is', () => {
    expect(imports('import numpy as np, math\nfrom sklearn.linear_model import LinearRegression\nimport os.path')).toEqual(['numpy', 'sklearn']);
    expect(imports('def f():\n    import pandas\ntry:\n    import yaml\nexcept ImportError:\n    pass')).toEqual(['pandas', 'yaml']);
  });
  it('leaves out relative imports, Pyodide\u2019s own modules and private ones', () => {
    expect(imports('from . import x\nimport js, micropip, pyodide.http\nimport _thread')).toEqual([]);
  });

  it('still finds the imports of a cell that doesn\u2019t parse', () => {
    expect(imports('import numpy as np, math\nfrom sklearn.svm import SVC\nfrom . import x\nx = (')).toEqual(['numpy', 'sklearn']);
    // An import written inside a string or a comment isn\u2019t one.
    expect(imports('text = """\nimport not_a_dependency\n"""\n# import nor_this\nx = (')).toEqual([]);
    expect(imports('import pandas; s = "import nope"\nx = (')).toEqual(['pandas']);
    // An unclosed bracket or a bad indent earlier in the cell doesn\u2019t hide later imports.
    expect(imports('x = (\nimport numpy')).toEqual(['numpy']);
    expect(imports('if True:\n    pass\n  x = 1\nimport numpy')).toEqual(['numpy']);
    // A statement continued with a backslash, and an import on the same line as its \u2018if\u2019 or \u2018try\u2019.
    expect(imports('import numpy, \\\n    pandas\nfrom scipy \\\n    import stats\nx = (')).toEqual(['numpy', 'pandas', 'scipy']);
    expect(imports('if flag: import yaml\ntry: from bs4 import BeautifulSoup\nexcept ImportError: pass\nd = {"a": 1}\nx = (')).toEqual(['bs4', 'yaml']);
    expect(imports("s = 'it\\'s'  # import nope\nimport yaml\nt = 'unclosed\nimport pandas\nx = (")).toEqual(['pandas', 'yaml']);
  });
});

describe('notebook runtime: the names a cell defines and reads', () => {
  it('leaves out names an enclosing function binds', () => {
    expect(analyze('def f(x):\n    def g():\n        return x\n    return g()')).toEqual({ defs: ['f'], refs: [] });
    expect(analyze('def f(x):\n    x += 1\n    return x')).toEqual({ defs: ['f'], refs: [] });
    // A `global` in a nested function is that function's, not the outer one's.
    expect(analyze('def f(x):\n    x += 1\n    def g():\n        global x\n    return x')).toEqual({ defs: ['f'], refs: [] });
  });

  it('counts `x += 1` as a read at the top level, and in a function that declares x global', () => {
    expect(analyze('x += 1').refs).toEqual(['x']);
    // What a cell reads that Python doesn't provide: not builtins or the module's own names.
    const missing = (code: string) => (py(`runtime.analyze(${JSON.stringify(code)})`) as { missing?: string[] }).missing;
    expect(missing('print(len(data), __name__)\ntotal = sum(data)')).toEqual(['data']);
    expect(missing('print(1)')).toBeUndefined();
    // After `from m import *` any name may come from m.
    expect(missing('from math import *\nprint(tau, data)')).toBeUndefined();
    // `x += 1` reads x only where the cell hasn't bound it yet.
    expect(missing('total = 0\nfor i in range(3):\n    total += i\ntotal')).toBeUndefined();
    expect(missing('total += 1')).toEqual(['total']);
    expect(missing('if ok:\n    total = 0\ntotal += 1')).toEqual(['ok', 'total']);
    expect(missing('total = 0\ndef inc():\n    global total\n    total += 1')).toBeUndefined();
    // A function that declares a name global and sets it may define it for the cell.
    expect(missing('def f():\n    global g\n    g = 1\nf()\ng')).toBeUndefined();
    expect(missing('def f():\n    global g\n    for g in range(2):\n        pass\nf()\ng')).toBeUndefined();
    expect(missing('def f():\n    global g\n    g += 1\nf()\ng')).toEqual(['g']);
    // A binding that reads the global it sets needs it set already.
    expect(missing('def f():\n    global g\n    g = g + 1\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    for g in g:\n        pass\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    if (g := g + 1):\n        pass\nf()\ng')).toEqual(['g']);
    // Set first, then read in a later binding; or read only inside a lambda it makes.
    expect(missing('def f():\n    global g\n    g = 1\n    g = g + 1\nf()\ng')).toBeUndefined();
    expect(missing('def f():\n    global g\n    g = lambda: g\nf()\ng')).toBeUndefined();
    // A generator's body runs later; a comprehension's loop variable is its own.
    expect(missing('def f():\n    global g\n    g = (g for _ in range(3))\nf()\ng')).toBeUndefined();
    expect(missing('def f():\n    global g\n    g = [g for g in range(3)]\nf()\ng')).toBeUndefined();
    expect(missing('def f():\n    global g\n    g = {k: v for k, v in [(1, 2)] if v}\nf()\ng')).toBeUndefined();
    // Read where it's written: the first iterable, and a list comprehension's body.
    expect(missing('def f():\n    global g\n    g = [g for g in g]\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = (x for x in g)\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = [g for _ in range(3)]\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = [y for x in range(3) for y in g]\nf()\ng')).toEqual(['g']);
    // A lambda's defaults run as it's made; a comprehension's target can read a name.
    expect(missing('def f():\n    global g\n    g = lambda x=g: x\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = lambda *, x=g: x\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = [0 for g.attr in [1]]\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = [0 for g[0] in [1]]\nf()\ng')).toEqual(['g']);
    // A generator or lambda inside a call may run at once.
    expect(missing('def f():\n    global g\n    g = list(g for _ in range(3))\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = sum(g for _ in range(1))\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = list(map(lambda _: g, [1]))\nf()\ng')).toEqual(['g']);
    expect(missing('def f():\n    global g\n    g = (lambda: g)()\nf()\ng')).toEqual(['g']);
    // A lambda's own parameters aren't the global.
    expect(missing('def f():\n    global g\n    g = (lambda g: g)(1)\nf()\ng')).toBeUndefined();
    expect(missing('def f():\n    global g\n    g = list(map(lambda g: g, range(3)))\nf()\ng')).toBeUndefined();
    expect(missing('def f():\n    global g\n    g = (lambda *g, **k: (g, k))(1)\nf()\ng')).toBeUndefined();
    expect(missing('def f():\n    g = 1\nf()\ng')).toEqual(['g']);
    // A class body has its own __qualname__ and __module__; elsewhere they aren't defined.
    expect(missing('class C:\n    print(__qualname__, __module__)')).toBeUndefined();
    expect(missing('print(__qualname__)')).toEqual(['__qualname__']);
    expect(missing('class C:\n    def f(self):\n        return __module__')).toEqual(['__module__']);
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

  it('follows try, except-as, match captures and del in a class body', () => {
    // The else runs after the whole try body; an except's name is deleted when the handler ends.
    expect(analyze('class C:\n    try:\n        x = 1\n    except Exception:\n        pass\n    else:\n        x += 1').refs).toEqual(['Exception']);
    expect(analyze('class C:\n    x = 1\n    try:\n        1 / 0\n    except Exception as x:\n        pass\n    x += 1').refs).toEqual(['Exception', 'x']);
    expect(analyze('class C:\n    match 1:\n        case x:\n            x += 1').refs).toEqual([]);
    expect(analyze('class C:\n    match 1:\n        case 1:\n            x += 1').refs).toEqual(['x']);
    // A last case that takes anything leaves no way past the match unmatched, unless it's guarded.
    expect(analyze('class C:\n    match v:\n        case 1:\n            x = 1\n        case _:\n            x = 2\n    x += 1').refs).toEqual(['v']);
    expect(analyze('class C:\n    match v:\n        case 1:\n            x = 1\n        case (2 as y) | y:\n            x = 2\n    x += 1').refs).toEqual(['v']);
    expect(analyze('class C:\n    match v:\n        case 1:\n            x = 1\n            y = 0\n        case (2 as y) | y:\n            x = 2\n    y += 1').refs).toEqual(['v']);
    expect(analyze('class C:\n    match v:\n        case 1:\n            x = 1\n        case _ if g:\n            x = 2\n    x += 1').refs).toEqual(['g', 'v', 'x']);
    expect(analyze('class C:\n    x = 1\n    del x\n    x += 1').refs).toEqual(['x']);
    expect(analyze('class C:\n    x = 1\n    for i in range(2):\n        del x\n    x += 1').refs).toEqual(['range', 'x']);
  });

  it('follows finally, loop else and break, and later passes of a loop in a class body', () => {
    // finally may run before the body binds anything, and after it deletes.
    expect(analyze('class C:\n    try:\n        x = 1 / 0\n    finally:\n        x += 1').refs).toEqual(['x']);
    expect(analyze('class C:\n    x = 1\n    try:\n        del x\n    finally:\n        x += 1').refs).toEqual(['x']);
    expect(analyze('class C:\n    x = 1\n    try:\n        y = 1\n    finally:\n        x += 1').refs).toEqual([]);
    // The else runs after the last pass; a break skips it.
    expect(analyze('class C:\n    x = 1\n    for i in [1]:\n        del x\n    else:\n        x = 2\n    x += 1').refs).toEqual([]);
    expect(analyze('class C:\n    x = 1\n    for i in [1]:\n        del x\n        break\n    else:\n        x = 2\n    x += 1').refs).toEqual(['x']);
    // A second pass starts from what the first left.
    expect(analyze('class C:\n    x = 1\n    for i in [1, 2]:\n        x += 1\n        del x').refs).toEqual(['x']);
  });

  it('follows break, continue and raise in a class body, and what reaches the end of a try', () => {
    // A break leaves with the loop's target bound; code after continue or raise never runs.
    expect(analyze('class C:\n    for x in [1]:\n        break\n    else:\n        x = 0\n    x += 1').refs).toEqual([]);
    expect(analyze('class C:\n    x = 0\n    for i in [1, 2]:\n        x += 1\n        del x\n        continue\n        x = 0').refs).toEqual(['x']);
    expect(analyze('class C:\n    x = 0\n    for i in [1, 2]:\n        x += 1\n        del x\n        if i:\n            continue\n        x = 0').refs).toEqual(['x']);
    expect(analyze('class C:\n    if c:\n        raise ValueError\n    else:\n        x = 1\n    x += 1').refs).toEqual(['ValueError', 'c']);
    // After a try, what both the body and the handler bind; finally doesn't undo it.
    expect(analyze('class C:\n    try:\n        x = 1\n    except:\n        x = 2\n    x += 1').refs).toEqual([]);
    expect(analyze('class C:\n    try:\n        x = 1\n    finally:\n        pass\n    x += 1').refs).toEqual([]);
    // finally runs on a break too, and a context manager can swallow a raise.
    expect(analyze('class C:\n    x = 1\n    for i in [1]:\n        try:\n            break\n        finally:\n            del x\n    else:\n        x = 0\n    x += 1').refs).toEqual(['x']);
    expect(analyze('class C:\n    for i in [1]:\n        try:\n            break\n        finally:\n            x = 1\n    else:\n        x = 0\n    x += 1').refs).toEqual([]);
    expect(analyze('class C:\n    with suppress(ValueError):\n        raise ValueError()\n    x += 1').refs).toEqual(['ValueError', 'suppress', 'x']);
    expect(analyze('class C:\n    with suppress(ValueError):\n        if c:\n            raise ValueError()\n        x = 1\n    x += 1').refs).toEqual(['ValueError', 'c', 'suppress', 'x']);
    // A with can't swallow a break; finally's own raise doesn't undo what the try leaves bound;
    // `while True` ends only by a break.
    expect(analyze('class C:\n    for i in [1]:\n        with suppress(ValueError):\n            break\n        x += 1').refs).toEqual(['ValueError', 'suppress']);
    // With several managers, an inner one's exit can raise as the break leaves, for an outer one to swallow.
    expect(analyze('class C:\n    for i in [1]:\n        with suppress(ValueError), exit_error():\n            break\n        x += 1').refs).toEqual(['ValueError', 'exit_error', 'suppress', 'x']);
    expect(analyze('class C:\n    try:\n        x = 1\n    finally:\n        if abort:\n            del x\n            raise ValueError()\n    x += 1').refs).toEqual(['ValueError', 'abort']);
    expect(analyze('class C:\n    while True:\n        x = 1\n        break\n    else:\n        pass\n    x += 1').refs).toEqual([]);
    // A class body too big to follow is read the safe way: every `x += 1` may read the global.
    // (Built in Python: the source is too long for a command line.)
    const big = py(`runtime.analyze("class C:\\n" + "    if c:\\n        y = 1\\n" * 12000 + "    x = 1\\n    x += 1\\n")`) as { refs: string[] };
    expect(big.refs).toContain('x');
    // So is one whose walk would keep too many names in its memo, though it takes few steps.
    const wide = py(`runtime.analyze("class C:\\n" + "".join("    v%d = 0\\n    if flag:\\n        pass\\n" % i for i in range(6000)) + "    x = 1\\n    x += 1\\n")`) as { refs: string[] };
    expect(wide.refs).toContain('x');
    // Nested finally blocks are walked once each, not once per way in.
    let deep = 'class C:\n';
    for (let i = 0; i < 18; i++) {
      const pad = '    '.repeat(i + 1);
      deep += `${pad}try:\n${pad}    pass\n${pad}finally:\n`;
    }
    const started = Date.now();
    expect(analyze(`${deep}${'    '.repeat(19)}x = 1\n`).defs).toEqual(['C']);
    expect(Date.now() - started).toBeLessThan(1000);
    // A nested handler's name is removed when it ends, so finally may find it unbound.
    expect(analyze('class C:\n    x = 1\n    try:\n        try:\n            raise ValueError()\n        except ValueError as x:\n            raise RuntimeError()\n        x = 2\n    finally:\n        x += 1').refs).toEqual(['RuntimeError', 'ValueError', 'x']);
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
    // A statement that starts on the `def` line and goes on below it.
    expect(marimo(one('def _(): value = (\n  1\n); return (value,)'))).toEqual(['value = (\n  1\n)']);
    expect(marimo(one('def _(): value = """hello; \nworld"""; return (value,)'))).toEqual(['value = """hello; \nworld"""']);
  });

  it('counts lines as Python does, not at the other breaks a string can hold', () => {
    expect(marimo(cell('    s = "a\u2028b"\n    y = 2\n    return (y,)'))).toEqual(['s = "a\u2028b"\ny = 2']);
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

describe('notebook runtime: tables and charts', () => {
  // pandas and matplotlib aren't installed here, so small stand-ins take their place in
  // sys.modules: the runtime only looks at modules a cell already imported.
  const fakes = [
    'import types, sys',
    'pd = types.ModuleType("pandas")',
    'class Index:\n    def __init__(self, name): self.name = name',
    'class DataFrame:\n    def __init__(self, cols, rows, index_name=None): self.columns = cols; self._rows = rows; self.index = Index(index_name)\n    def __len__(self): return len(self._rows)\n    def head(self, n): return DataFrame(self.columns, self._rows[:n], self.index.name)\n    def itertuples(self, index=True, name=None): return [tuple([i] + list(r)) for i, r in enumerate(self._rows)]',
    'class Series:\n    def __init__(self, values, name): self.values = values; self.name = name\n    def to_frame(self): return DataFrame([self.name], [[v] for v in self.values])',
    'pd.DataFrame = DataFrame; pd.Series = Series; sys.modules["pandas"] = pd',
    'fig_mod = types.ModuleType("matplotlib.figure"); ax_mod = types.ModuleType("matplotlib.axes"); plt = types.ModuleType("matplotlib.pyplot")',
    'class Figure:\n    def __init__(self, data=b"DATA"): self.data = data\n    def savefig(self, buf, **kw): buf.write(b"PNG" + self.data)\n    def __repr__(self): return "<Figure>"',
    'class Axes:\n    def __init__(self): self.figure = Figure()',
    'class Broken(Figure):\n    def savefig(self, buf, **kw): raise RuntimeError("no renderer")',
    'fig_mod.Broken = Broken',
    'fig_mod.Figure = Figure; ax_mod.Axes = Axes',
    'state = {"open": []}',
    // Like pyplot: figures in the order made, and one made again with its number moves last.
    'def _fig(num=None, data=None):\n    nums = [n for n, _ in state["open"]]\n    if num in nums:\n        state["open"].append(state["open"].pop(nums.index(num)))\n        return state["open"][-1][1]\n    num = num if num is not None else max(nums, default=0) + 1\n    f = Figure(data if data is not None else b"DATA%d" % num)\n    state["open"].append((num, f))\n    return f',
    'plt.figure = _fig',
    'plt.get_fignums = lambda: sorted(n for n, _ in state["open"])',
    'helpers = types.ModuleType("matplotlib._pylab_helpers")',
    'class Gcf:\n    @staticmethod\n    def get_all_fig_managers(): return [types.SimpleNamespace(canvas=types.SimpleNamespace(figure=f)) for _, f in state["open"]]',
    'helpers.Gcf = Gcf',
    'def _close(which): state["open"].clear()',
    'plt.close = _close',
    'class Line2D:\n    __module__ = "matplotlib.lines"\n    def __repr__(self): return "<Line2D>"',
    'plt.plot = lambda *a: _fig(data=b"DATA") and [Line2D()]',
    'plt.Line2D = Line2D',
    'np = types.ModuleType("numpy")',
    'class ndarray:\n    def __init__(self, items, dtype): self.flat = items; self.dtype = dtype\n    def __repr__(self): return "array(...)"',
    'np.ndarray = ndarray; np.array = lambda items, dtype=float: ndarray(items, dtype); sys.modules["numpy"] = np',
    'mpl = types.ModuleType("matplotlib"); mpl.__path__ = []; mpl.figure = fig_mod; mpl.axes = ax_mod; mpl.pyplot = plt',
    'sys.modules.update({"matplotlib": mpl, "matplotlib.figure": fig_mod, "matplotlib.axes": ax_mod, "matplotlib.pyplot": plt, "matplotlib._pylab_helpers": helpers})',
  ].join('\n');
  type Out = { text: string; png?: string; table?: { columns: string[]; rows: string[][]; moreRows: number; moreColumns: number } } | null;
  const run = (code: string): Out => {
    const setup = JSON.stringify(fakes);
    const out = execFileSync(
      'python3',
      ['-I', '-c', `import sys; sys.path.insert(0, sys.argv[1]); exec(${setup}); import runtime, json; print(runtime.run_cell(sys.argv[2], "[]", "[]"))`, dir, code],
      { encoding: 'utf8' },
    );
    return (JSON.parse(out) as { output: Out }).output;
  };
  // Several cells, one after another in the same Python.
  const runAll = (codes: string[]): Out[] => {
    const setup = JSON.stringify(fakes);
    const out = execFileSync(
      'python3',
      ['-I', '-c', `import sys, json; sys.path.insert(0, sys.argv[1]); exec(${setup}); import runtime; print(json.dumps([json.loads(runtime.run_cell(c, "[]", "[]"))["output"] for c in json.loads(sys.argv[2])]))`, dir, JSON.stringify(codes)],
      { encoding: 'utf8' },
    );
    return JSON.parse(out) as Out[];
  };

  it('shows a DataFrame or Series as a table: its index first, and how much is left out', () => {
    expect(run('import pandas as pd\npd.DataFrame(["a", "b"], [[1, "<x>"], [2, "y"]], "id")')?.table).toEqual({
      columns: ['id', 'a', 'b'],
      rows: [['0', '1', '<x>'], ['1', '2', 'y']],
      moreRows: 0,
      moreColumns: 0,
    });
    const big = run('import pandas as pd\npd.DataFrame([f"c{i}" for i in range(35)], [[i] * 35 for i in range(60)])')!.table!;
    expect(big.rows).toHaveLength(50);
    expect(big.columns).toHaveLength(31);
    expect(big.rows[0]).toHaveLength(31);
    expect([big.moreRows, big.moreColumns]).toEqual([10, 5]);
    expect(run('import pandas as pd\npd.Series([1.5, 2.5], "v")')?.table?.columns).toEqual(['', 'v']);
    // Anything else is text, as before.
    expect(run('[1, 2]')).toEqual({ text: '[1, 2]' });
  });

  it('shows a chart a cell returns or draws, as PNG, and closes it after', () => {
    const png = Buffer.from('PNGDATA').toString('base64');
    expect(run('import matplotlib.figure\nmatplotlib.figure.Figure()')).toEqual({ text: '<Figure>', png });
    expect(run('import matplotlib.axes\nmatplotlib.axes.Axes()')?.png).toBe(png);
    // Drawn with pyplot and not returned, or with the artists returned: the chart shows.
    expect(run('import matplotlib.pyplot as plt\nplt.plot([1, 2])\nNone')).toEqual({ text: '', png });
    expect(run('import matplotlib.pyplot as plt\nplt.plot([1, 2])')).toEqual({ text: '[<Line2D>]', png });
    // A value that is data still shows as itself, even if the cell drew a chart too.
    expect(run('import matplotlib.pyplot as plt\nplt.plot([1])\n5')).toEqual({ text: '5' });
    expect(run('import matplotlib.pyplot as plt, pandas as pd\nplt.plot([1])\npd.DataFrame(["a"], [[1]])')?.png).toBeUndefined();
    // A chart that can't be drawn leaves the text, not an error.
    expect(run('import matplotlib.figure\nmatplotlib.figure.Broken()')).toEqual({ text: '<Figure>' });
    // What plt.pie, plt.boxplot and plt.hist return: matplotlib objects inside lists, tuples or a dict.
    expect(run('import matplotlib.pyplot as plt\nplt.plot([1])\n([plt.Line2D()], [plt.Line2D()])')?.png).toBe(png);
    expect(run('import matplotlib.pyplot as plt\nplt.plot([1])\n{"whiskers": [plt.Line2D()], "caps": []}')?.png).toBe(png);
    expect(run('import matplotlib.pyplot as plt\nplt.plot([1])\n([1.0, 2.0], [0, 1], plt.Line2D())')?.png).toBe(png);
    // df.hist() returns a numpy array of Axes; a numeric array stays data.
    expect(run('import matplotlib.pyplot as plt, numpy as np\nplt.plot([1])\nnp.array([plt.Line2D()], dtype=object)')?.png).toBe(png);
    expect(run('import matplotlib.pyplot as plt, numpy as np\nplt.plot([1])\nnp.array([1.0, 2.0])')).toEqual({ text: 'array(...)' });
    // Several figures drawn in one cell: stacked into one image by Pillow (it comes with
    // matplotlib); without it, as here, the last one shows.
    expect(run('import matplotlib.pyplot as plt\nplt.figure()\nplt.figure()\nNone')).toEqual({ text: '', png: Buffer.from('PNGDATA2').toString('base64') });
    // A stand-in Pillow that reports the sheet it makes: a figure's "PNG" names its size.
    const pil = [
      'import types, sys, io, json',
      'PIL = types.ModuleType("PIL"); Image = types.ModuleType("PIL.Image"); PIL.Image = Image',
      'class Frame:\n    def __init__(self, name, w, h): self.name = name; self.width = w; self.height = h; self.log = []\n    def convert(self, mode): return self\n    def paste(self, f, at): self.log.append([f.name, list(at)])\n    def save(self, buf, **kw): buf.write(json.dumps({"size": [self.width, self.height], "paste": self.log}).encode())',
      'def _open(b):\n    name, _, size = b.read().decode().partition(":")\n    w, h = (int(x) for x in size.split("x"))\n    return Frame(name, w, h)',
      'Image.open = _open; Image.new = lambda mode, size, bg: Frame("white", *size); Image.alpha_composite = lambda bg, im: im',
      'sys.modules.update({"PIL": PIL, "PIL.Image": Image})',
    ].join('\n');
    const sheet = (code: string, last = 'None') => {
      const out = run(`exec(${JSON.stringify(pil)})\nimport matplotlib.pyplot as plt\n${code}\n${last}`)?.png;
      return out && (JSON.parse(Buffer.from(out, 'base64').toString()) as unknown);
    };
    // Top to bottom, as wide as the widest, as tall as all of them; in the order made, even
    // with explicit figure numbers out of order.
    expect(sheet('plt.figure(10, data=b"A:30x20")\nplt.figure(2, data=b"B:50x10")')).toEqual({ size: [50, 30], paste: [['PNGA', [0, 0]], ['PNGB', [0, 20]]] });
    // Too big together: the last chart alone, not none.
    expect(run(`exec(${JSON.stringify(pil)})\nimport sys, matplotlib.pyplot as plt\nsys.modules["runtime"].MAX_PNG = 20\nplt.figure(1, data=b"A:3x2")\nplt.figure(2, data=b"B:5x1")\nNone`)?.png).toBe(Buffer.from('PNGB:5x1').toString('base64'));
    // A figure or Axes the cell drew with pyplot, returned: every chart the cell drew shows.
    expect(sheet('import matplotlib.axes\nf = plt.figure(1, data=b"A:30x20")\nplt.figure(2, data=b"B:50x10")\nax = matplotlib.axes.Axes()\nax.figure = f', 'ax')).toEqual({ size: [50, 30], paste: [['PNGA', [0, 0]], ['PNGB', [0, 20]]] });
    expect(sheet('f = plt.figure(1, data=b"A:30x20")\nplt.figure(2, data=b"B:50x10")', 'f')).toEqual({ size: [50, 30], paste: [['PNGA', [0, 0]], ['PNGB', [0, 20]]] });
    // A returned figure pyplot doesn't hold is that figure alone.
    expect(run('import matplotlib.pyplot as plt, matplotlib.figure\nplt.figure()\nmatplotlib.figure.Figure()')?.png).toBe(png);
    // Figures are closed after each cell, so the next one draws nothing it didn't make.
    expect(runAll(['import matplotlib.pyplot as plt\nplt.plot([1])\nNone', 'import matplotlib.pyplot as plt\nlen(plt.get_fignums())'])).toEqual([{ text: '', png }, { text: '0' }]);
    // ...even when the cell fails after drawing.
    expect(runAll(['import matplotlib.pyplot as plt\nplt.plot([1])\n1 / 0', 'import matplotlib.pyplot as plt\nlen(plt.get_fignums())'])).toEqual([null, { text: '0' }]);
  });
});
