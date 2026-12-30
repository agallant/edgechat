function e(e){let t=/^Loading (.+)$/.exec(e.trim());return t?.[1]?t[1].split(/,\s*|\s+and\s+/).map(e=>e.trim()).filter(e=>/^[\w.-]+$/.test(e)):[]}function t(e,t){return!e.error||!e.importError?e:{...e,error:`${t}

${e.error}`}}new Map(Object.entries({Bio:`biopython`,bs4:`beautifulsoup4`,cv2:`opencv-python`,dateutil:`python-dateutil`,docx:`python-docx`,jwt:`pyjwt`,mpl_toolkits:`matplotlib`,PIL:`pillow`,pptx:`python-pptx`,pywt:`PyWavelets`,sklearn:`scikit-learn`,skimage:`scikit-image`,yaml:`pyyaml`}));var n=`"""EdgeChat's notebook runtime, run inside Pyodide: marimo's rules, and running one cell.

analyze(code) finds the global names a cell defines and reads, with Python's own symtable, so
scoping is exactly Python's: names in functions, classes and comprehensions are their own.
run_cell(code, defs) runs a cell with only the names it reads, then keeps the names it defines.
Names starting with "_" stay in the cell.
"""

import ast
import base64
import builtins
import contextlib
import io
import json
import os
import re
import symtable
import sys
import traceback
import warnings

GLOBALS = {}

# Charts are drawn to an image, so matplotlib uses its image backend, and plt.show() says nothing.
os.environ.setdefault("MPLBACKEND", "Agg")
warnings.filterwarnings("ignore", message=".*non-interactive.*")


def _walk_free(table, local, out):
    """Global names read inside functions, classes and comprehensions. A free name is bound by an
    enclosing function, never by another cell, so only global ones count."""
    for child in table.get_children():
        for sym in child.get_symbols():
            name = sym.get_name()
            if sym.is_referenced() and sym.is_global() and name not in local:
                out.add(name)
        _walk_free(child, local, out)


def _bound_names(target):
    """The names an assignment target binds: \`x\`, and the names in \`a, (b, *c)\`; not \`x[0]\` or \`x.a\`."""
    if isinstance(target, ast.Name):
        return {target.id}
    if isinstance(target, (ast.Tuple, ast.List)):
        return {n for elt in target.elts for n in _bound_names(elt)}
    if isinstance(target, ast.Starred):
        return _bound_names(target.value)
    return set()


def _assigned(node):
    """The names a simple statement in a class body binds in the class's namespace."""
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        return {node.name}
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        return {(a.asname or a.name).split(".")[0] for a in node.names}
    if isinstance(node, ast.Assign):
        return {n for t in node.targets for n in _bound_names(t)}
    if isinstance(node, ast.AnnAssign):
        # \`x: int\` alone binds nothing.
        return _bound_names(node.target) if node.value is not None else set()
    return set()


_SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)


def _own_decls(scope, kind):
    """The names a function or class declares \`global\` (or \`nonlocal\`) in its own body, not in
    the scopes nested in it."""
    found, todo = set(), list(ast.iter_child_nodes(scope))
    while todo:
        node = todo.pop()
        if isinstance(node, kind):
            found.update(node.names)
        elif not isinstance(node, _SCOPES):
            todo.extend(ast.iter_child_nodes(node))
    return found


def _walk_scope(stmts):
    """Every node in these statements, not going into nested functions or classes."""
    todo = list(stmts)
    while todo:
        node = todo.pop()
        yield node
        if not isinstance(node, _SCOPES):
            todo.extend(ast.iter_child_nodes(node))


def _deleted(stmts):
    """Names that may be removed anywhere in these statements: by \`del\`, or by Python itself when an
    \`except ... as name\` handler ends."""
    out = set()
    for node in _walk_scope(stmts):
        if isinstance(node, ast.Delete):
            out.update(n for t in node.targets for n in _bound_names(t))
        elif isinstance(node, ast.ExceptHandler) and node.name:
            out.add(node.name)
    return out


def _join(*states):
    """Names certainly bound where paths meet: those bound on every path that gets there. None is
    a path that never gets there."""
    live = [st for st in states if st is not None]
    return set.intersection(*live) if live else None


class _Flow:
    """How a block can end: falling through to the next statement with the names then certainly
    bound (None if it never does), and the names bound at each break and continue in it (each
    set once). A raise needs no record: what is certain where it's caught is worked out from
    what the try or with started with."""

    def __init__(self, normal, breaks=(), continues=()):
        uniq = lambda states: [set(st) for st in {frozenset(st) for st in states}]
        self.normal, self.breaks, self.continues = normal, uniq(breaks), uniq(continues)

    def copy(self):
        return _Flow(None if self.normal is None else set(self.normal), self.breaks, self.continues)


class _TooBig(Exception):
    pass


def _irrefutable(p):
    """Whether a match pattern matches anything: a bare capture or \`_\`, or an or-pattern with one."""
    if isinstance(p, ast.MatchAs):
        return p.pattern is None or _irrefutable(p.pattern)
    return isinstance(p, ast.MatchOr) and any(_irrefutable(q) for q in p.patterns)


def _may_raise(stmts):
    """Whether running these statements can raise: anything but pass, break and continue can."""
    return any(not isinstance(n, (ast.Pass, ast.Break, ast.Continue)) for n in stmts)


class _ClassWalk:
    """Walk a class body in order, following every way control can go. \`x += 1\` reads the global x
    when the class hasn't certainly bound x yet (Python then falls back to the global), unless the
    class declares x \`nonlocal\`. Each block is walked once per set of names certainly bound on the
    way in, so nested try/finally stays cheap, and a body too tangled to follow within a budget
    is read the safe way: every \`x += 1\` in it may read the global."""

    LIMIT = 20000
    # Names the memo may hold across all its entries, so a long generated body can't make it grow
    # quadratically before the step budget runs out.
    KEEP = 200000

    def __init__(self, globals_, nonlocals, out):
        self.globals, self.nonlocals, self.out = globals_, nonlocals, out
        self.memo, self.steps, self.kept = {}, 0, 0

    def block(self, stmts, bound):
        key = (id(stmts), frozenset(bound))
        if key not in self.memo:
            flow = self._block(stmts, set(bound))
            self.kept += len(bound) + len(flow.normal or ()) + sum(map(len, flow.breaks + flow.continues))
            if self.kept > self.KEEP:
                raise _TooBig()
            self.memo[key] = flow
        return self.memo[key].copy()

    def _block(self, stmts, state):
        breaks, continues = [], []

        def take(flow):
            breaks.extend(flow.breaks)
            continues.extend(flow.continues)
            return flow.normal

        for stmt in stmts:
            if state is None:
                break
            self.steps += 1
            if self.steps > self.LIMIT:
                raise _TooBig()
            if isinstance(stmt, ast.AugAssign) and isinstance(stmt.target, ast.Name):
                name = stmt.target.id
                if name in self.globals or (name not in self.nonlocals and name not in state):
                    self.out.add(name)
                _aug_targets([stmt.value], self.out, set())
                state.add(name)
            elif isinstance(stmt, ast.Break):
                breaks.append(state)
                state = None
            elif isinstance(stmt, ast.Continue):
                continues.append(state)
                state = None
            elif isinstance(stmt, (ast.Raise, ast.Return)):
                state = None
            elif isinstance(stmt, ast.Delete):
                for t in stmt.targets:
                    state -= _bound_names(t)
            elif isinstance(stmt, ast.If):
                state = _join(take(self.block(stmt.body, state)), take(self.block(stmt.orelse, state)))
            elif isinstance(stmt, (ast.For, ast.AsyncFor, ast.While)):
                # The loop's head is reached from before the loop and from the end of every pass or
                # continue; repeat until what is certain there stops shrinking. The else runs from
                # the head when the loop ends (never, for \`while True\`); a break leaves from where
                # it is.
                target = _bound_names(stmt.target) if not isinstance(stmt, ast.While) else set()
                head = set(state)
                while True:
                    inner = self.block(stmt.body, head | target)
                    back = _join(inner.normal, *inner.continues)
                    nxt = head if back is None else head & back
                    if nxt == head:
                        break
                    head = nxt
                forever = isinstance(stmt, ast.While) and isinstance(stmt.test, ast.Constant) and bool(stmt.test.value)
                ended = None if forever else take(self.block(stmt.orelse, head))
                state = _join(ended, *inner.breaks)
            elif isinstance(stmt, (ast.With, ast.AsyncWith)):
                entry = set(state)
                for item in stmt.items:
                    if item.optional_vars is not None:
                        state |= _bound_names(item.optional_vars)
                # A context manager can swallow an exception raised anywhere in the body, as a
                # handler can, and go on after the with. A break or continue it can't stop, but
                # with several managers an inner one's exit (or enter, before later \`as\` names are
                # bound) can raise for an outer one to swallow, whatever the body does.
                several = len(stmt.items) > 1
                if several or _may_raise(list(_walk_scope(stmt.body))):
                    swallowed = (entry if several else state) - _deleted(stmt.body)
                else:
                    swallowed = None
                state = _join(take(self.block(stmt.body, state)), swallowed)
            elif isinstance(stmt, (ast.Try, getattr(ast, "TryStar", ast.Try))):
                state = self._try(stmt, state, take, breaks, continues)
            elif isinstance(stmt, ast.Match):
                # A case's pattern binds its captures. No case may match, unless the last one takes
                # anything (Python allows that only last) and has no guard.
                last = stmt.cases[-1] if stmt.cases else None
                paths = [] if last and last.guard is None and _irrefutable(last.pattern) else [set(state)]
                for case in stmt.cases:
                    captures = {n for p in ast.walk(case.pattern) for n in (getattr(p, "name", None), getattr(p, "rest", None)) if n}
                    paths.append(take(self.block(case.body, state | captures)))
                state = _join(*paths)
            else:
                _aug_targets([stmt], self.out, set())
                state |= _assigned(stmt)
        return _Flow(state, breaks, continues)

    def _try(self, stmt, state, take, breaks, continues):
        """A handler may start anywhere in the body: before its bindings, after its dels. The
        else follows the whole body. Python deletes \`except ... as e\`'s name when the handler
        ends. finally runs on every way out of these, each walked from its own names: the
        normal one, each break and continue, and an exception partway through (the least that
        any raise can have bound)."""
        done = self.block(stmt.body, state)
        flows = [done, self.block(stmt.orelse, done.normal) if done.normal is not None else _Flow(None)]
        caught = state - _deleted(stmt.body)
        for h in stmt.handlers:
            handled = self.block(h.body, caught | ({h.name} if h.name else set()))
            if h.name:
                for st in [handled.normal, *handled.breaks, *handled.continues]:
                    if st is not None:
                        st.discard(h.name)
            flows.append(handled)
        after = _join(*[f.normal for f in flows[1:]])
        pending = {"b": [st for f in flows for st in f.breaks], "c": [st for f in flows for st in f.continues]}
        if not stmt.finalbody:
            breaks.extend(pending["b"])
            continues.extend(pending["c"])
            return after
        partway = state - _deleted(stmt.body + stmt.orelse + [n for h in stmt.handlers for n in h.body])
        partway -= {h.name for h in stmt.handlers if h.name}
        # An exception partway through: finally runs, then the exception goes on.
        take(self.block(stmt.finalbody, partway))
        for kind, sink in (("b", breaks), ("c", continues)):
            for st in pending[kind]:
                left = take(self.block(stmt.finalbody, st))
                if left is not None:
                    sink.append(left)
        return take(self.block(stmt.finalbody, after)) if after is not None else None


def _class_reads(node, out):
    """The globals a class body's \`x += 1\` statements may read."""
    globals_, nonlocals = _own_decls(node, ast.Global), _own_decls(node, ast.Nonlocal)
    try:
        _ClassWalk(globals_, nonlocals, out).block(node.body, set())
    except _TooBig:
        for n in _walk_scope(node.body):
            if isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Name) and n.target.id not in nonlocals:
                out.add(n.target.id)
            elif isinstance(n, _SCOPES):
                _aug_targets([n], out, set())


def _aug_targets(nodes, out, declared=None):
    """Names that \`x += 1\` reads as globals: at the top level of a cell; in a function, those it
    declares \`global\`; in a class body, those the class hasn't bound yet. Anywhere else the name
    is the function's own."""
    for node in nodes:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            _aug_targets(ast.iter_child_nodes(node), out, _own_decls(node, ast.Global))
            continue
        if isinstance(node, ast.ClassDef):
            _class_reads(node, out)
            continue
        if isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name):
            if declared is None or node.target.id in declared:
                out.add(node.target.id)
        _aug_targets(ast.iter_child_nodes(node), out, declared)


def analyze(code):
    try:
        tree = ast.parse(code)
        table = symtable.symtable(code, "<cell>", "exec")
    except SyntaxError as e:
        return json.dumps({"error": f"SyntaxError: {e.msg} (line {e.lineno})"})
    defs = set()
    refs = set()
    for sym in table.get_symbols():
        name = sym.get_name()
        if sym.is_assigned() or sym.is_imported() or sym.is_namespace():
            defs.add(name)
        elif sym.is_referenced():
            refs.add(name)
    _walk_free(table, defs, refs)
    # A name read before the cell assigns it ("x = x + 1") still comes from another cell.
    _aug_targets(tree.body, refs)
    # Builtins stay in: a cell may define \`sum\` itself, and then the cells that read it read that.
    # A name no cell defines links nothing, and Python finds the builtin.
    out = {"defs": sorted(defs), "refs": sorted(refs)}
    # The names read that Python doesn't provide, so another cell must: what a suggestion may use
    # only if one does. After \`from m import *\` any name may come from m, so none is listed.
    # \`refs\` counts every top-level \`x += 1\` as a read, so the graph links the cell to a cell that
    # defines x; here a name the cell binds counts only where it isn't certainly bound before
    # (\`total += 1\` alone, not after \`total = 0\`). A function's \`global total; total += 1\` runs
    # when it's called, after the cell has bound total, so function bodies are left out.
    star = any(isinstance(n, ast.ImportFrom) and any(a.name == "*" for a in n.names) for n in ast.walk(tree))
    unbound = set()
    try:
        _ClassWalk(set(), set(), unbound).block(_EmptyFunctions().visit(ast.parse(code)).body, set())
    except _TooBig:
        unbound = set()
    class_only = _CLASS_NAMES - _read_outside_classes(table)
    # A function's \`global g; g = 1\` may set g before it's read (\`f()\` then \`g\`): a best effort,
    # it counts as set. A \`g += 1\` there sets nothing that wasn't there already.
    by_functions = _set_by_functions(tree)
    missing = [] if star else sorted(r for r in refs if r not in _PROVIDED and r not in class_only and r not in by_functions and (r not in defs or r in unbound))
    if missing:
        out["missing"] = missing
    return json.dumps(out)


# What every cell can read without another cell defining it: the builtins and the module's own names.
_PROVIDED = frozenset(dir(builtins)) | {"__name__", "__builtins__"}
# What a class body can read because Python sets it there as the class statement starts.
_CLASS_NAMES = frozenset({"__qualname__", "__module__", "__firstlineno__"})


class _EmptyFunctions(ast.NodeTransformer):
    """The tree with every function's body cut to \`pass\`: what runs as the cell runs."""

    def visit_FunctionDef(self, node):
        node.body = [ast.Pass()]
        return node

    visit_AsyncFunctionDef = visit_FunctionDef


def _set_by_functions(tree):
    """The globals some function in the code binds (not with \`x += 1\`), having declared them \`global\`.

    A binding that reads the name as it binds it (\`g = g + 1\`, \`for g in g\`) needs it set already,
    so it doesn't count.
    """
    out = set()
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        declared = _own_decls(fn, ast.Global)
        if not declared:
            continue
        bound = set()
        for node in _walk_scope(fn.body):
            names, source = _assigned(node), getattr(node, "value", None)
            if isinstance(node, (ast.For, ast.AsyncFor)):
                names, source = _bound_names(node.target), node.iter
            elif isinstance(node, ast.withitem) and node.optional_vars is not None:
                names, source = _bound_names(node.optional_vars), node.context_expr
            elif isinstance(node, ast.NamedExpr):
                names = _bound_names(node.target)
            if names and isinstance(source, ast.AST):
                names -= _reads(source)
            bound |= names
        out |= bound & declared
    return out


_COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)


def _reads(expr):
    """The names from outside an expression that it reads as it runs, not counting a comprehension's
    own loop variables.

    When the whole expression is a lambda or a generator, its body runs later, when it's called or
    used, so only what runs now counts: a lambda's defaults, a generator's first iterable. Anywhere
    else (\`list(x for x in ...)\`, \`map(lambda: ..., ...)\`) the body may run at once, so it counts.
    """
    out = set()

    def visit(node, local, root=False):
        if isinstance(node, ast.Lambda):
            args = node.args
            for default in [*args.defaults, *(d for d in args.kw_defaults if d is not None)]:
                visit(default, local)
            if not root:
                # It may be called at once; its parameters are its own names.
                params = {a.arg for a in [*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg] if a}
                visit(node.body, local | params)
            return
        if isinstance(node, ast.Name):
            if isinstance(node.ctx, ast.Load) and node.id not in local:
                out.add(node.id)
            return
        if isinstance(node, _COMPREHENSIONS):
            # Only the first iterable is evaluated where the comprehension is written.
            visit(node.generators[0].iter, local)
            if isinstance(node, ast.GeneratorExp) and root:
                return
            inner = set(local)
            for gen in node.generators:
                inner |= _bound_names(gen.target)
            for i, gen in enumerate(node.generators):
                # A target like \`x.attr\` or \`x[0]\` reads \`x\`; a plain name is bound, not read.
                visit(gen.target, inner)
                if i:
                    visit(gen.iter, inner)
                for cond in gen.ifs:
                    visit(cond, inner)
            for part in (node.key, node.value) if isinstance(node, ast.DictComp) else (node.elt,):
                visit(part, inner)
            return
        for child in ast.iter_child_nodes(node):
            visit(child, local)

    visit(expr, set(), root=True)
    return out


def _read_outside_classes(table):
    """Which of _CLASS_NAMES the code reads somewhere other than a class body."""
    out = set()
    if str(table.get_type()) != "class":
        out |= {s.get_name() for s in table.get_symbols() if s.get_name() in _CLASS_NAMES and s.is_referenced()}
    for child in table.get_children():
        out |= _read_outside_classes(child)
    return out


# Modules that come with Pyodide rather than from PyPI.
_PYODIDE_ONLY = {"js", "micropip", "pyodide", "pyodide_js"}


def imports(code):
    """The top-level modules a cell imports that aren't part of Python, for an export's dependencies.

    Every import counts, even one inside a function or a \`try\`: a script run elsewhere may reach it.
    A cell that doesn't parse is scanned line by line, so fixing it after export still finds them.
    """
    found = set()
    try:
        tree = ast.parse(code)
    except SyntaxError:
        found = _scan_imports(code)
    else:
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                found.update(alias.name.split(".")[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                found.add(node.module.split(".")[0])
    std = set(sys.stdlib_module_names)
    return json.dumps(sorted(m for m in found if m not in std and m not in _PYODIDE_ONLY and not m.startswith("_")))


def _scan_imports(code):
    """The imports of code that doesn't parse, line by line once strings and comments are blanked out.

    Python's own tokenizer gives up at an unclosed bracket or a bad indent, so this reads the
    quotes itself: whatever else is broken, an \`import\` inside a string or comment never counts.
    """
    found = set()
    # A backslash at the end of a line continues the statement; a header such as \`if x:\` or
    # \`try:\` can have its body on the same line.
    code = re.sub(r"\\\\\\r?\\n", " ", _blank_strings(code))
    header = r"\\s*(?:(?:if|elif|else|try|except|finally|while|for|with|def|class)\\b[^:\\n]*:\\s*)*"
    for stmt in re.split(r"[\\n;]", code):
        m = re.match(header + r"from\\s+([A-Za-z_]\\w*)[\\w.]*\\s+import\\b", stmt)
        if m:
            found.add(m.group(1))
            continue
        m = re.match(header + r"import\\s+(.+)", stmt)
        if m:
            for part in m.group(1).split(","):
                name = re.match(r"\\s*([A-Za-z_]\\w*)", part)
                if name:
                    found.add(name.group(1))
    return found


def _blank_strings(code):
    """The code with each string literal replaced by 0 and each comment removed."""
    out = []
    i, n = 0, len(code)
    while i < n:
        c = code[i]
        if c == "#":
            while i < n and code[i] != "\\n":
                i += 1
        elif c in "'\\"":
            quote = code[i : i + 3] if code[i : i + 3] in ('"""', "\\'\\'\\'") else c
            i += len(quote)
            while i < n and not code.startswith(quote, i):
                if code[i] == "\\n" and len(quote) == 1:
                    break  # An unclosed one-line string ends with its line.
                i += 2 if code[i] == "\\\\" else 1
            else:
                i += len(quote)
            out.append("0")
        else:
            out.append(c)
            i += 1
    return "".join(out)


def _last_expr(code):
    """The cell split into its statements and a last expression to show, if it ends with one."""
    tree = ast.parse(code)
    if tree.body and isinstance(tree.body[-1], ast.Expr):
        last = ast.Expression(tree.body.pop().value)
        return compile(tree, "<cell>", "exec"), compile(last, "<cell>", "eval")
    return compile(tree, "<cell>", "exec"), None


TABLE_ROWS = 50
TABLE_COLS = 30
TABLE_CELL = 200
MAX_PNG = 1_500_000


def _cell_text(x):
    text = str(x)
    return text[:TABLE_CELL] + ("…" if len(text) > TABLE_CELL else "")


def _table(value):
    """A pandas DataFrame or Series as rows of text to show as a table: its first rows and
    columns, the index first. None for anything else. pandas is only looked at if a cell imported it."""
    pd = sys.modules.get("pandas")
    if pd is None:
        return None
    if isinstance(value, pd.Series):
        value = value.to_frame()
    if not isinstance(value, pd.DataFrame):
        return None
    columns = list(value.columns)
    shown = columns[:TABLE_COLS]
    index_name = value.index.name
    header = [_cell_text("" if index_name is None else index_name)] + [_cell_text(c) for c in shown]
    rows = []
    for row in value.head(TABLE_ROWS).itertuples(index=True, name=None):
        rows.append([_cell_text(x) for x in row[: len(shown) + 1]])
    return {
        "columns": header,
        "rows": rows,
        "moreRows": max(0, len(value) - TABLE_ROWS),
        "moreColumns": max(0, len(columns) - TABLE_COLS),
    }


def _figure(value):
    """The matplotlib figure a value is or belongs to (a Figure, or Axes from plt.subplots), or None."""
    figure = sys.modules.get("matplotlib.figure")
    if figure is not None and isinstance(value, figure.Figure):
        return value
    axes = sys.modules.get("matplotlib.axes")
    if axes is not None and isinstance(value, axes.Axes):
        return value.figure
    return None


def _png_bytes(fig):
    """One figure as PNG bytes, or None if it can't be drawn."""
    buf = io.BytesIO()
    try:
        # Drawing the image is this runtime's step, not the cell's: matplotlib's own warnings about it stay out of the output.
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            fig.savefig(buf, format="png", dpi=100, bbox_inches="tight")
    except Exception:  # noqa: BLE001 - a chart that can't be drawn isn't shown
        return None
    return buf.getvalue()


def _stacked(images):
    """Several PNGs as one, top to bottom on white (Pillow comes with matplotlib), or None."""
    try:
        from PIL import Image

        # Each figure over white, so a transparent one (savefig.transparent, facecolor="none")
        # doesn't turn black.
        frames = [
            Image.alpha_composite(Image.new("RGBA", (im.width, im.height), "white"), im).convert("RGB")
            for im in (Image.open(io.BytesIO(b)).convert("RGBA") for b in images)
        ]
        sheet = Image.new("RGB", (max(f.width for f in frames), sum(f.height for f in frames)), "white")
        top = 0
        for f in frames:
            sheet.paste(f, (0, top))
            top += f.height
        buf = io.BytesIO()
        sheet.save(buf, format="PNG", optimize=True)
        return buf.getvalue()
    except Exception:  # noqa: BLE001 - without Pillow, or on a bad image, only the last chart shows
        return None


def _png(figs):
    """The figures as one base64 PNG, stacked when there are several, or None if they can't be
    drawn or the image is too big: the cell's text stays."""
    images = [b for b in (_png_bytes(f) for f in figs) if b]
    if not images:
        return None
    # The stacked image, or if it can't be made or is too big, the last chart alone.
    for image in ([_stacked(images)] if len(images) > 1 else []) + [images[-1]]:
        data = base64.b64encode(image).decode("ascii") if image else ""
        if data and len(data) <= MAX_PNG:
            return data
    return None


def _plotted(value, depth=2):
    """Whether a value is what a pyplot call returns, not data: a matplotlib object (Text, a
    BarContainer), or lists, tuples, dicts or numpy object arrays holding one, two levels deep
    (plt.pie's lists of wedges and labels, plt.boxplot's dict, plt.hist's arrays and bars,
    df.hist()'s array of Axes)."""
    if type(value).__module__.startswith("matplotlib."):
        return True
    if depth <= 0:
        return False
    np = sys.modules.get("numpy")
    if np is not None and isinstance(value, np.ndarray) and value.dtype == object:
        # df.hist() and df.plot(subplots=True) return an array of Axes; a numeric array is data.
        value = value.flat
    elif isinstance(value, dict):
        value = value.values()
    elif not isinstance(value, (list, tuple)):
        return False
    return any(_plotted(x, depth - 1) for x in value)


def _drawn():
    """The charts a cell drew with pyplot without returning them (plt.plot(...), plt.figure(),
    plt.show()), in the order made, as Jupyter shows them (a figure made again with plt.figure(n)
    moves last): [] if none. Every open figure is closed after, so the next cell starts with none."""
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return []
    try:
        # pyplot keeps its figures in that order; get_fignums() sorts them by number instead.
        helpers = sys.modules.get("matplotlib._pylab_helpers")
        if helpers is not None:
            return [m.canvas.figure for m in helpers.Gcf.get_all_fig_managers()]
        return [plt.figure(n) for n in plt.get_fignums()]
    except Exception:  # noqa: BLE001 - a chart that can't be found isn't shown
        return []


def _close_figures():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is not None:
        with contextlib.suppress(Exception):
            plt.close("all")


def _show(value):
    # A chart the value is; or one the cell drew, when the value is nothing or only what pyplot
    # returned (lines, a title): figures are closed after every cell, so any open one is this cell's.
    fig = _figure(value)
    figs = [fig] if fig is not None else []
    if fig is not None:
        # A figure, or Axes, the cell drew with pyplot: every chart it drew shows, this one included.
        drawn = _drawn()
        if any(f is fig for f in drawn):
            figs = drawn
    if not figs and (value is None or _plotted(value)):
        figs = _drawn()
    if value is None and not figs:
        return None
    text = "" if value is None else repr(value)
    out = {"text": text[:20000] + ("…" if len(text) > 20000 else "")}
    if figs:
        png = _png(figs)
        if png:
            out["png"] = png
    else:
        table = _table(value)
        if table:
            out["table"] = table
    return out


def run_cell(code, refs_json, defs_json):
    refs = json.loads(refs_json)
    defs = json.loads(defs_json)
    ns = {"__builtins__": builtins, "__name__": "__main__"}
    for name in refs:
        if name in GLOBALS:
            ns[name] = GLOBALS[name]
    out = io.StringIO()
    result = {"stdout": "", "output": None, "error": None}
    # What this cell defined last time goes, so a removed definition isn't still seen downstream.
    for name in defs:
        GLOBALS.pop(name, None)
    try:
        body, last = _last_expr(code)
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            exec(body, ns)
            value = eval(last, ns) if last is not None else None
            result["output"] = _show(value)
    except BaseException as e:  # noqa: BLE001 - a cell's error is its output
        tb = traceback.TracebackException.from_exception(e)
        # Only the frames in the cell itself.
        tb.stack = traceback.StackSummary.from_list([f for f in tb.stack if f.filename == "<cell>"])
        result["error"] = "".join(tb.format())
        # Said apart from the text: an unrelated error may mention ImportError in its message.
        if isinstance(e, ImportError):
            result["importError"] = True
    finally:
        _close_figures()
    for name in defs:
        if name in ns and not name.startswith("_"):
            GLOBALS[name] = ns[name]
    result["stdout"] = out.getvalue()[-20000:]
    return json.dumps(result)


def forget(defs_json):
    for name in json.loads(defs_json):
        GLOBALS.pop(name, None)


def _strip_indent(lines, width):
    """Each line without up to \`width\` columns of leading spaces. marimo indents every line of a
    cell when it writes the file, the lines inside a multi-line string too, so this gives them
    back as written; a line with less (a string's text at column 0) is left as it is."""
    out = []
    for line in lines:
        lead = len(line) - len(line.lstrip(" \\t"))
        out.append(line[min(lead, width):])
    return out


def _cut(line, start, end, keep_indent=False):
    """Part of a source line between two AST column offsets, which count UTF-8 bytes, not
    characters; without a trailing \`;\` and spaces."""
    raw = line.encode("utf-8")
    text = raw[start:end].decode("utf-8").rstrip().rstrip(";").rstrip()
    return text if keep_indent or not text else text.lstrip()


def parse_marimo(source):
    """The cells of a marimo app, read with Python's own parser: each @app.cell function's body,
    without its closing return, as the code of one cell, comments kept."""
    try:
        tree = ast.parse(source)
    except SyntaxError as e:
        return json.dumps({"error": f"This file isn't valid Python: {e.msg} (line {e.lineno})."})
    # Split where Python counts lines, not at the other breaks str.splitlines() knows.
    lines = re.split(r"\\r\\n|\\r|\\n", source)
    cells = []
    for node in tree.body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        is_cell = False
        for d in node.decorator_list:
            target = d.func if isinstance(d, ast.Call) else d
            if isinstance(target, ast.Attribute) and target.attr == "cell":
                is_cell = True
        if not is_cell:
            continue
        body = list(node.body)
        ret = body.pop() if body and isinstance(body[-1], ast.Return) else None
        first = (body or [ret])[0]
        if first.lineno == node.lineno:
            # The suite starts on the \`def\` line (\`def _(): x = 1; return (x,)\`): keep what comes
            # after the header and before the return, across lines if a statement continues.
            if ret is first:
                cells.append("")
                continue
            last = ret.lineno if ret is not None else body[-1].end_lineno
            stop = ret.col_offset if ret is not None else None
            if last == node.lineno:
                cells.append(_cut(lines[node.lineno - 1], first.col_offset, stop))
                continue
            # The header line's rest goes on into the next line, maybe inside a string: keep it exactly.
            head = lines[node.lineno - 1].encode("utf-8")[first.col_offset :].decode("utf-8")
            tail = _cut(lines[last - 1], 0, stop, keep_indent=True) if ret is not None else lines[last - 1].rstrip()
            cells.append("\\n".join([head] + lines[node.lineno : last - 1] + ([tail] if tail else [])).strip("\\n").rstrip())
            continue
        # The suite starts at the first statement, or its first decorator, and the comments and
        # blank lines above it, up to the \`def\` line.
        start = min([first.lineno] + [d.lineno for d in getattr(first, "decorator_list", [])]) - 1
        while start > node.lineno and (not lines[start - 1].strip() or lines[start - 1].strip().startswith("#")):
            start -= 1
        # It ends before the closing return, so comments between statements and after the last stay.
        # A return sharing a line with statements before it (\`x = 1; return (x,)\`) is cut off alone.
        end = ret.lineno - 1 if ret is not None else node.end_lineno
        tail = []
        if ret is not None and _cut(lines[ret.lineno - 1], 0, ret.col_offset):
            tail = [_cut(lines[ret.lineno - 1], 0, ret.col_offset, keep_indent=True)]
        width = first.col_offset
        kept = list(range(start, end))
        # A lone \`pass\` only fills an empty cell: drop it, and keep any comments.
        if len(body) == 1 and isinstance(body[0], ast.Pass):
            kept = [i for i in kept if i != body[0].lineno - 1]
        text = "\\n".join(_strip_indent([lines[i] for i in kept] + tail, width))
        cells.append(text.strip("\\n").rstrip())
    if not cells:
        return json.dumps({"error": "No marimo cells (@app.cell) were found in this file."})
    return json.dumps({"cells": cells})
`;const r=e=>self.postMessage(e);let i=null,a=null;async function o(e,t){try{let{loadPyodide:o}=await import(
/* @vite-ignore */
`${e}pyodide.mjs`);i=await o({indexURL:e,packageBaseUrl:t,stdout:()=>void 0,stderr:()=>void 0}),i.runPython(n);let s=i.globals;a=(e,...t)=>s.get(e)(...t),r({type:`ready`,version:String(i.runPython(`import sys; sys.version.split()[0]`))})}catch(e){r({type:`init-error`,message:e instanceof Error?e.message:String(e)})}}async function s(e){if(e.type===`forget`)a?.(`forget`,JSON.stringify(e.defs));else if(e.type!==`init`)try{if(!a)throw Error(`Python isn’t ready.`);if(e.type===`analyze`){let t=e.cells.map(e=>({id:e.id,...JSON.parse(a(`analyze`,e.code))}));r({type:`analyzed`,id:e.id,cells:t.map(e=>({id:e.id,defs:e.defs??[],refs:e.refs??[],missing:e.missing,error:e.error}))})}else if(e.type===`imports`){let t=new Set(e.cells.flatMap(e=>JSON.parse(a(`imports`,e))));r({type:`imported`,id:e.id,modules:[...t].sort()})}else if(e.type===`parse-marimo`){let t=JSON.parse(a(`parse_marimo`,e.source));if(t.error)throw Error(t.error);r({type:`parsed`,id:e.id,cells:t.cells??[]})}else{let n=await c(e.code),i=JSON.parse(a(`run_cell`,e.code,JSON.stringify(e.refs),JSON.stringify(e.defs)));r({type:`ran`,id:e.id,result:n?t(i,n):i})}}catch(t){r({type:`failed`,id:e.id,message:t instanceof Error?t.message:String(t)})}}async function c(t){if(!i)return null;let n=[],a=[];try{await i.loadPackagesFromImports(t,{messageCallback:t=>{let n=e(t);n.length&&(a=n,r({type:`packages`,names:a}))},errorCallback:e=>n.push(e)})}catch(e){n.push(e instanceof Error?e.message:String(e))}finally{a.length&&r({type:`packages`,names:[]})}return n.length?function(e,t,n){let r=e.length?e.join(`, `):`the packages this cell imports`;return n?`Couldn’t download ${r} from Pyodide’s package server. ${[...new Set(t.map(e=>e.trim()).filter(Boolean))].join(` `)}`.trim():`Couldn’t download ${r}: you’re offline. A package is downloaded the first time a notebook imports it, then kept on this device.`}(a,n,navigator.onLine):null}let l=null,u=Promise.resolve();self.addEventListener(`message`,e=>{if(e.origin&&e.origin!==self.location.origin)return;let t=e.data;if(t.type===`init`){l??=o(t.indexURL,t.packageBaseUrl);return}let n=l??Promise.resolve();u=u.then(()=>n).then(()=>s(t))});