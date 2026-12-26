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

_BUILTINS = set(dir(builtins))
GLOBALS = {}


def _walk_free(table, local, out):
    for child in table.get_children():
        for sym in child.get_symbols():
            name = sym.get_name()
            if sym.is_referenced() and (sym.is_global() or sym.is_free()) and not sym.is_declared_global():
                if name not in local:
                    out.add(name)
            elif sym.is_declared_global() and sym.is_referenced() and name not in local:
                out.add(name)
        _walk_free(child, local, out)


def analyze(code):
    try:
        ast.parse(code)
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
    for node in ast.walk(ast.parse(code)):
        if isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name):
            refs.add(node.target.id)
    refs -= _BUILTINS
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


def parse_marimo(source):
    """The cells of a marimo app, read with Python's own parser: each @app.cell function's body,
    without its closing return, as the code of one cell."""
    import textwrap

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
        if body and isinstance(body[-1], ast.Return):
            body.pop()
        if body and isinstance(body[0], ast.Pass) and len(body) == 1:
            cells.append("")
            continue
        if not body:
            cells.append("")
            continue
        start = body[0].lineno - 1
        # Decorators and comments above the first statement aren't part of it; keep comments.
        while start > node.lineno and lines[start - 1].strip().startswith("#"):
            start -= 1
        end = body[-1].end_lineno
        cells.append(textwrap.dedent("\\n".join(lines[start:end])).rstrip())
    if not cells:
        return json.dumps({"error": "No marimo cells (@app.cell) were found in this file."})
    return json.dumps({"cells": cells})
`);let a=t.globals;n=(e,...t)=>a.get(e)(...t),e({type:`ready`,version:String(t.runPython(`import sys; sys.version.split()[0]`))})}catch(t){e({type:`init-error`,message:t instanceof Error?t.message:String(t)})}}function i(t){if(t.type===`forget`)n?.(`forget`,JSON.stringify(t.defs));else if(t.type!==`init`)try{if(!n)throw Error(`Python isn’t ready.`);if(t.type===`analyze`){let r=t.cells.map(e=>({id:e.id,...JSON.parse(n(`analyze`,e.code))}));e({type:`analyzed`,id:t.id,cells:r.map(e=>({id:e.id,defs:e.defs??[],refs:e.refs??[],error:e.error}))})}else if(t.type===`parse-marimo`){let r=JSON.parse(n(`parse_marimo`,t.source));if(r.error)throw Error(r.error);e({type:`parsed`,id:t.id,cells:r.cells??[]})}else{let r=JSON.parse(n(`run_cell`,t.code,JSON.stringify(t.refs),JSON.stringify(t.defs)));e({type:`ran`,id:t.id,result:r})}}catch(n){e({type:`failed`,id:t.id,message:n instanceof Error?n.message:String(n)})}}let a=null;self.addEventListener(`message`,e=>{let t=e.data;t.type===`init`?a??=r(t.indexURL):(a??Promise.resolve()).then(()=>i(t))});