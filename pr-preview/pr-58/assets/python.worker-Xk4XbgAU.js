const e=e=>self.postMessage(e);let t=null,n=null;async function r(r){try{let{loadPyodide:i}=await import(
/* @vite-ignore */
`${r}pyodide.mjs`);t=await i({indexURL:r,stdout:()=>void 0,stderr:()=>void 0}),t.runPython(`"""EdgeChat's notebook runtime, run inside Pyodide: marimo's rules, and running one cell.

analyze(code) finds the global names a cell defines and reads, with Python's own symtable, so
scoping is exactly Python's: names in functions, classes and comprehensions are their own.
run_cell(code, defs) runs a cell with only the names it reads, then keeps the names it defines.
Names starting with "_" stay in the cell.
"""

import ast
import builtins
import contextlib
import io
import json
import re
import symtable
import traceback

GLOBALS = {}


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
    """How a block can end: falling through to the next statement (with the names then certainly
    bound, or None if it never does), and the names bound at each break and continue in it."""

    def __init__(self, normal, breaks=(), continues=()):
        self.normal, self.breaks, self.continues = normal, list(breaks), list(continues)


def _class_body(stmts, bound, globals_, nonlocals, out):
    """Walk class-body statements in order, following every way control can go. \`x += 1\` reads the
    global x when the class hasn't certainly bound x yet (Python then falls back to the global),
    unless the class declares x \`nonlocal\`. Code after a break, continue or raise never runs."""
    state, breaks, continues = set(bound), [], []

    def walk(body, entry):
        flow = _class_body(body, entry, globals_, nonlocals, out)
        breaks.extend(flow.breaks)
        continues.extend(flow.continues)
        return flow.normal

    for stmt in stmts:
        if state is None:
            break
        if isinstance(stmt, ast.AugAssign) and isinstance(stmt.target, ast.Name):
            name = stmt.target.id
            if name in globals_ or (name not in nonlocals and name not in state):
                out.add(name)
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
            state = _join(walk(stmt.body, set(state)), walk(stmt.orelse, set(state)))
        elif isinstance(stmt, (ast.For, ast.AsyncFor, ast.While)):
            # The loop's head is reached from before the loop and from the end of every pass or
            # continue; repeat until what is certain there stops shrinking. The else runs from
            # the head when the loop ends; a break leaves from wherever it is.
            target = _bound_names(stmt.target) if not isinstance(stmt, ast.While) else set()
            head = set(state)
            while True:
                inner = _class_body(stmt.body, head | target, globals_, nonlocals, out)
                back = _join(inner.normal, *inner.continues)
                nxt = head if back is None else head & back
                if nxt == head:
                    break
                head = nxt
            ended = walk(stmt.orelse, set(head))
            state = _join(ended, *inner.breaks)
        elif isinstance(stmt, (ast.With, ast.AsyncWith)):
            for item in stmt.items:
                if item.optional_vars is not None:
                    state |= _bound_names(item.optional_vars)
            entry = set(state)
            state = walk(stmt.body, state)
            if state is None:
                # A context manager can swallow the exception that ended the body, from wherever
                # it was raised, and go on after the with.
                state = entry - _deleted(stmt.body)
        elif isinstance(stmt, (ast.Try, getattr(ast, "TryStar", ast.Try))):
            # A handler may start anywhere in the body: before its bindings, after its dels.
            # The else follows the whole body. Python deletes \`except ... as e\`'s name when the
            # handler ends. finally runs after any of these, on their break or continue too, or
            # partway through one on an exception.
            def sub(body, entry):
                return _class_body(body, entry, globals_, nonlocals, out)

            done = sub(stmt.body, set(state))
            flows = [done, sub(stmt.orelse, done.normal) if done.normal is not None else _Flow(None)]
            ended = [flows[1].normal]
            caught = set(state) - _deleted(stmt.body)
            for h in stmt.handlers:
                handled = sub(h.body, caught | ({h.name} if h.name else set()))
                if handled.normal is not None:
                    handled.normal.discard(h.name)
                handled.breaks = [b - {h.name} for b in handled.breaks]
                handled.continues = [c - {h.name} for c in handled.continues]
                flows.append(handled)
                ended.append(handled.normal)
            after = _join(*ended)
            pending_b = [b for f in flows for b in f.breaks]
            pending_c = [c for f in flows for c in f.continues]
            if not stmt.finalbody:
                breaks.extend(pending_b)
                continues.extend(pending_c)
                state = after
            else:
                # finally is walked once, from what is certain on every way into it (an exception
                # partway included), for its reads. A way out of the try then leaves with what it
                # had, less what finally may delete, plus what finally certainly binds; if finally
                # can't fall through, its own exit replaces them.
                partway = set(state) - _deleted(stmt.body + stmt.orelse + [n for h in stmt.handlers for n in h.body])
                partway -= {h.name for h in stmt.handlers if h.name}
                least = _join(partway, after, *pending_b, *pending_c)
                fin = walk(stmt.finalbody, least)
                if fin is None:
                    state = None
                else:
                    gone = _deleted(stmt.finalbody)
                    through = lambda st: (st - gone) | fin
                    breaks.extend(through(b) for b in pending_b)
                    continues.extend(through(c) for c in pending_c)
                    state = through(after) if after is not None else None
        elif isinstance(stmt, ast.Match):
            # A case's pattern binds its captures; no case may match.
            paths = [set(state)]
            for case in stmt.cases:
                captures = {n for p in ast.walk(case.pattern) for n in (getattr(p, "name", None), getattr(p, "rest", None)) if n}
                paths.append(walk(case.body, set(state) | captures))
            state = _join(*paths)
        else:
            _aug_targets([stmt], out, set())
            state |= _assigned(stmt)
    return _Flow(state, breaks, continues)


def _aug_targets(nodes, out, declared=None):
    """Names that \`x += 1\` reads as globals: at the top level of a cell; in a function, those it
    declares \`global\`; in a class body, those the class hasn't bound yet. Anywhere else the name
    is the function's own."""
    for node in nodes:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            _aug_targets(ast.iter_child_nodes(node), out, _own_decls(node, ast.Global))
            continue
        if isinstance(node, ast.ClassDef):
            _class_body(node.body, set(), _own_decls(node, ast.Global), _own_decls(node, ast.Nonlocal), out)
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
    return json.dumps({"defs": sorted(defs), "refs": sorted(refs)})


def _last_expr(code):
    """The cell split into its statements and a last expression to show, if it ends with one."""
    tree = ast.parse(code)
    if tree.body and isinstance(tree.body[-1], ast.Expr):
        last = ast.Expression(tree.body.pop().value)
        return compile(tree, "<cell>", "exec"), compile(last, "<cell>", "eval")
    return compile(tree, "<cell>", "exec"), None


def _show(value):
    if value is None:
        return None
    text = repr(value)
    return {"text": text[:20000] + ("…" if len(text) > 20000 else "")}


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
`);let a=t.globals;n=(e,...t)=>a.get(e)(...t),e({type:`ready`,version:String(t.runPython(`import sys; sys.version.split()[0]`))})}catch(t){e({type:`init-error`,message:t instanceof Error?t.message:String(t)})}}function i(t){if(t.type===`forget`)n?.(`forget`,JSON.stringify(t.defs));else if(t.type!==`init`)try{if(!n)throw Error(`Python isn’t ready.`);if(t.type===`analyze`){let r=t.cells.map(e=>({id:e.id,...JSON.parse(n(`analyze`,e.code))}));e({type:`analyzed`,id:t.id,cells:r.map(e=>({id:e.id,defs:e.defs??[],refs:e.refs??[],error:e.error}))})}else if(t.type===`parse-marimo`){let r=JSON.parse(n(`parse_marimo`,t.source));if(r.error)throw Error(r.error);e({type:`parsed`,id:t.id,cells:r.cells??[]})}else{let r=JSON.parse(n(`run_cell`,t.code,JSON.stringify(t.refs),JSON.stringify(t.defs)));e({type:`ran`,id:t.id,result:r})}}catch(n){e({type:`failed`,id:t.id,message:n instanceof Error?n.message:String(n)})}}let a=null;self.addEventListener(`message`,e=>{if(e.origin&&e.origin!==self.location.origin)return;let t=e.data;t.type===`init`?a??=r(t.indexURL):(a??Promise.resolve()).then(()=>i(t))});