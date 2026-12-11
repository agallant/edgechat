# Artifacts: design notes

How EdgeChat helps people make documents, slides, notebooks and spreadsheets with small,
on-device models, without ever handing them a broken result. The roadmap
([ROADMAP.md](../ROADMAP.md), section 5) has the steps; this file has the reasoning and the rules
every step follows.

## Why the guardrails

The models EdgeChat runs have 0.1 to 4 billion parameters. They write reasonable prose and short
code, but they can't call tools, and they often produce output that is nearly, but not quite,
valid: an unclosed code fence, a formula with a made-up function, Python that redefines a
variable another cell owns. A person who sees that kind of output stops trusting the feature.
So the rule is: **the model only ever fills text into a slot that code chose, and code checks
the result before the person sees it.**

## The suggestion pipeline

Every AI action in an artifact goes through the same steps:

1. **Ask narrowly.** Code decides what's needed (the next paragraph, a slide's bullets, one
   cell) and builds a short prompt with only the context that matters: the surrounding text, the
   cells this one depends on, or a source the person picked.
2. **Generate** with the loaded model, within the prompt budget for this device.
3. **Clean up deterministically**: strip a stray preamble ("Sure! Here is…"), unwrap a lone code
   fence, cut at the last complete sentence or line.
4. **Check** with the format's own parser, and the action's own rules (below). On failure, retry
   once with a narrower request; if that fails too, show nothing.
5. **Preview**: ghost text or a diff, clearly marked as a suggestion.
6. **Accept or dismiss**: Tab or a button accepts; Escape, typing on, or moving away dismisses.
   Acceptance is a single undo step. Nothing is run, sent or saved because of a suggestion alone.

Each action declares the smallest model it's offered with. Actions are hidden, not disabled,
when the loaded model is too small, or when no model is loaded.

## Checks per artifact

| Artifact | Parser | Extra rules |
| --- | --- | --- |
| Document | remark (Markdown) | No unclosed fences or links; headings no deeper than the section; length within the request |
| Slides | Marp / remark | One slide per suggestion; bullet count and length limits |
| Notebook | Python `ast` (in Pyodide) | Defines no global another cell defines; uses only names that exist or are imported; no `js`/`pyodide` imports unless the notebook already uses them |
| Spreadsheet | Formula parser | Known functions only; references inside the sheet; result previewed on sample rows |

## Formats and export

Every artifact is stored on the device (IndexedDB), is included in the full backup file, and has
its own exports in open formats:

| Artifact | Stored as | Export |
| --- | --- | --- |
| Document | Markdown | `.md`, `.html`, PDF (print) |
| Slides | Marp Markdown | `.md`, `.html`, PDF (print), later `.pptx` |
| Notebook | cells + outputs | marimo `.py` (zip with data files), `.ipynb`, `.html` |
| Spreadsheet | sheet JSON | `.xlsx`, `.csv` |

PDF comes from the browser's own Save as PDF with a print stylesheet: it works on every platform,
iOS included, and typesets far better than a JavaScript PDF writer.

## Notebooks follow marimo's rules

So that every notebook exports to a marimo file marimo will run, and because the rules make AI
suggestions checkable:

- Each global name is defined in exactly one cell.
- When a cell changes or runs, the cells that use its names run again, in dependency order.
- Names starting with `_` are private to their cell.
- Cycles between cells are an error, shown on the cells involved.
- A cell's last expression is its output.
- Changing a variable from another cell (`df["x"] = …`) isn't tracked; the editor warns.

Stopping a long run restarts the Python worker: interrupting it in place needs
`SharedArrayBuffer`, which needs headers GitHub Pages can't send. With the dependency graph,
re-running to rebuild the state is one button.

## Size and memory

Editors and runtimes are loaded on first use (separate chunks, then cached by the service worker
for offline use). Pyodide is an explicit download with its size shown, like a model. On phones,
a notebook and a language model together can exceed what the browser allows a tab, so the
notebook may ask to unload the model while code runs.
