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


def _assigned(node):
    """The names a statement in a class body binds in the class's namespace."""
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        return {node.name}
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        return {(a.asname or a.name).split(".")[0] for a in node.names}
    targets = node.targets if isinstance(node, ast.Assign) else [getattr(node, "target", None)]
    return {n.id for t in targets if t is not None for n in ast.walk(t) if isinstance(n, ast.Name)}


def _own_globals(scope):
    """The names a function declares \`global\` in its own body, not in functions nested in it."""
    found, todo = set(), list(ast.iter_child_nodes(scope))
    while todo:
        node = todo.pop()
        if isinstance(node, ast.Global):
            found.update(node.names)
        elif not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            todo.extend(ast.iter_child_nodes(node))
    return found


def _aug_targets(nodes, out, declared=None):
    """Names that \`x += 1\` reads as globals: at the top level of a cell; in a function, those it
    declares \`global\`; in a class body, those the class hasn't bound yet (Python then reads the
    global). Anywhere else the name is the function's own."""
    for node in nodes:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            inner = _own_globals(node)
            _aug_targets(ast.iter_child_nodes(node), out, inner)
            continue
        if isinstance(node, ast.ClassDef):
            bound = set()
            for stmt in node.body:
                if isinstance(stmt, ast.AugAssign) and isinstance(stmt.target, ast.Name) and stmt.target.id not in bound:
                    out.add(stmt.target.id)
                    bound.add(stmt.target.id)
                else:
                    _aug_targets([stmt], out, set())
                bound |= _assigned(stmt)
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


def parse_marimo(source):
    """The cells of a marimo app, read with Python's own parser: each @app.cell function's body,
    without its closing return, as the code of one cell, comments kept."""
    try:
        tree = ast.parse(source)
    except SyntaxError as e:
        return json.dumps({"error": f"This file isn't valid Python: {e.msg} (line {e.lineno})."})
    lines = source.splitlines()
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
        # The suite starts at the first statement, or its first decorator, and the comments and
        # blank lines above it, up to the \`def\` line.
        start = min([first.lineno] + [d.lineno for d in getattr(first, "decorator_list", [])]) - 1
        while start > node.lineno and (not lines[start - 1].strip() or lines[start - 1].strip().startswith("#")):
            start -= 1
        # It ends before the closing return, so comments between statements and after the last stay.
        # A return sharing a line with statements before it (\`x = 1; return (x,)\`) is cut off alone.
        end = ret.lineno - 1 if ret is not None else node.end_lineno
        tail = []
        if ret is not None and lines[ret.lineno - 1][: ret.col_offset].strip():
            tail = [lines[ret.lineno - 1][: ret.col_offset].rstrip().rstrip(";").rstrip()]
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