# EdgeChat

A private AI chatbot that runs open-weight language models **entirely in your browser**. No
account, no server, no API keys: pick a model, it downloads once from Hugging Face, and from then
on it runs on your own device, even offline. Your chats never leave it.

**Live app: https://agallant.github.io/edgechat/**

## What it does

- **Chat like you're used to**: streaming replies, Markdown and code blocks with copy buttons,
  stop and regenerate, and a chat history saved on the device. A reply that's cut off because
  EdgeChat closed or crashed comes back on the next start, with what was written so far.
  **Search chats** from the top of the chat list: every word must appear in the chat, accents and
  case aside, and a result opens the chat at the message that matched. The search runs on the
  device. **Pin** chats to the top of the list, or file them in **folders** (the ⋯ button on a
  chat); both are kept in the backup file and stay in step across tabs.
- **Speak instead of typing**: the microphone button records up to two minutes, and
  [Whisper](https://huggingface.co/onnx-community/whisper-tiny) (tiny, multilingual, about 41 MB,
  downloaded the first time) turns it into text on the device, in the message box for you to
  check before sending. The audio never leaves the device and isn't kept.
- **Ask about a photo**: the picture button attaches a photo or screenshot (on a phone, the
  camera too) and [SmolVLM](https://huggingface.co/HuggingFaceTB/SmolVLM-256M-Instruct) (256M,
  about 180 MB, downloaded the first time) answers about it on the device, with or without a chat
  model. The photo is shrunk to 1024 pixels and kept with the chat, in backups too.
- **Sized for the device**: how much of the chat and of the sources a model reads at once is
  capped lower on phones, tablets and the CPU, where a browser tab can be closed for using too
  much memory. A reply cut off by a crash makes EdgeChat give that model less from then on
  (Settings shows it and can put it back).
- **Curated models for every device**, from SmolLM2 135M (about 140 MB, fine on any phone)
  through Qwen3, Gemma 3 and Llama 3.2 to Phi-3.5 mini (2.3 GB, desktop GPUs). EdgeChat checks
  what your device can do and suggests a model. Each model card shows its download size, whether
  it runs on the GPU or the CPU, and whether it will run well on this device.
- **Uses the GPU when it can**: models run on WebGPU where the browser supports it (with 16-bit
  weights when the GPU allows), and fall back to WebAssembly on the CPU everywhere else. A model
  that fails to start on the GPU retries on the CPU by itself, when it has CPU weights (the three
  largest models are GPU-only).
- **Smart answers** (the "one box"): before a message reaches the model, EdgeChat checks whether
  plain code or a free public service can answer it exactly. Arithmetic, unit conversions, dates
  and time zones (including "3pm London in Tokyo" and meeting-time overlaps), sunrise, sunset and moon phases, timers that count down in the chat, a stopwatch with laps, dice, and equations (linear and quadratic), number tools (bases, Roman numerals, numbers in words, prime
  factors, GCD and LCM, and check digits for card numbers, ISBNs and IBANs), text tools (word
  counts, case changes, Base64 and URL encoding, SHA hashes, JSON checking), generators
  (passwords, UUIDs), statistics, sorting and de-duplicating lists, and money sums (loan
  payments, compound interest, splitting a bill with a tip) and colors (hex, RGB and HSL, and
  the WCAG contrast ratio between two), and reference answers (the periodic table and molar
  masses, NATO spelling, Morse code, HTTP status codes, ISO country and currency codes, IPv4 subnets, cron
  expressions in words) run on the device; weather, air quality and sea conditions (Open-Meteo), recent earthquakes (USGS), exchange rates (Frankfurter,
  ECB data), definitions (Free Dictionary), public holidays (Nager.Date), books (Open Library), papers by DOI (Crossref),
  crypto prices (CoinGecko) and facts such as populations,
  capitals, heights and birthdays (Wikidata; when it has no value, the question is looked up on
  Wikipedia or your offline collections if either is on, and otherwise goes to the model) need a connection. The time in a town the browser
  doesn't know by name is looked up on Open-Meteo too, and only while Weather is turned on. Factual questions ("who was…",
  "what is…") fetch a few Wikipedia passages that the model answers from, with numbered
  sources. These work even before a model is downloaded. Each can be turned off in Settings.
  A lookup sends only what it needs (the place, currency codes, word or search phrase, or for
  weather where you are, coordinates rounded to about 1 km if you allow location access), never
  the chat. **What can I ask?** (in the menu, and linked from a new chat) lists them with
  examples to tap, and typing `/` in the message box offers shortcuts such as `/weather Lisbon`
  or `/timer 5 min`; `/help` opens the list.
- **Ask your notes**: paste notes or add text files on the Notes screen, then ask about them in
  any chat. EdgeChat finds the matching passages on the device and the model answers from them,
  with the exact lines from the note shown underneath so you can check. Without a model loaded,
  you get those lines directly. Notes never leave the device and are included in exports.
- **Offline knowledge**: the Knowledge screen lists suggested [Kiwix](https://library.kiwix.org)
  collections, from Chemistry by Wikipedia (23 MB, to try it) and Best of Wikipedia (about
  300 MB, for phones) to all of Wikipedia (14 GB of introductions, 53 GB in full), with live
  sizes from Kiwix's catalog. Download one into EdgeChat with pause and resume, or add a ZIM file
  you already have. Questions EdgeChat recognizes as lookups ("who invented the telephone?",
  "what is photosynthesis?") are then answered from it first, with no lookup leaving the device
  (a fact question goes to Wikidata first while Facts from Wikidata is on: turn it off in
  Settings → Smart answers to keep those on the device too);
  other messages go to the model as usual. Sources open the article inside EdgeChat. Live
  Wikipedia is asked only when the Wikipedia tool is on and the collections have nothing, or
  can't be read (a damaged file); the reply says which collections, if any, couldn't be read.
  The Knowledge screen also says where to look things up: offline first, then live Wikipedia
  (the default); offline only, where factual questions never fall back to Wikipedia (other tools,
  such as weather, still go online when they're on); Wikipedia only; or nowhere.
  Collections are searched by article title. **Build search index** on a collection reads every
  article once, on the device, and indexes its title and opening lines, so questions that don't
  name their subject ("largest hot desert in the world") find the articles that answer them.
  Collections of up to 300,000 articles can be indexed (the larger Wikipedia files are still
  searched by title).
- **Documents**: write Markdown documents under Artifacts, in a formatted editor (bold, headings,
  lists, links, tables, code) or as plain Markdown, switching any time. Each saves as you type.
  Export one as Markdown, Word (`.docx`, with its headings, lists, tables, links and pictures
  as real Word styles), a standalone web page, or a PDF through the print dialog.
  **Open a file** on the Artifacts screen opens a Word file (`.docx`) as a document: headings,
  bold and italic, links, lists, quotes, code, tables, text boxes and pictures (PNG, JPEG and
  GIF, up to 3 MB in all) come along; fonts, colours and page layout don't. A plain equation
  keeps its text; one with fractions, scripts or other layout shows as [equation]. Common
  Symbol and Wingdings characters become their Unicode ones, and any other shows as [symbol].
  Footnotes and endnotes aren't brought in; the note after opening says how many were left out.
  Documents are in the backup file with your chats and notes. If two tabs edit the same document,
  neither version is lost: the later save becomes a "conflict copy".
- **Slides**: write a deck in [Marp](https://marp.app) Markdown (`---` between slides, comments
  as speaker notes) with a live preview beside it, or side by side on a wide screen. You can
  also make one from a document: **Export → Make slides** builds a slide per heading, with
  bullets from its lists and first sentences. **Present** shows it full screen: tap or swipe, use
  the arrow keys, and turn on Notes. Export as Marp Markdown (opens in Marp's own tools), a
  standalone web page, PDF through the print dialog, or PowerPoint (`.pptx`: each slide's title,
  bullets, tables and speaker notes as editable text, split into slides as the app shows them,
  in PowerPoint's plain layout). Writing help works on slides too: **Suggest** adds bullet
  points to the slide you're on, or rewrites or shortens what you select there.
  **Open a file** on the Artifacts screen imports a Markdown file: a Marp deck (`marp: true` in
  its front matter) as slides, any other as a document, named from its `title`, its first
  heading or the file.
- **Sheets**: a spreadsheet grid with formulas worked out as you type (`=SUM(B2:B9)`,
  `=IF(C2>100,"high","ok")`, COUNTIF, SUMIF, XLOOKUP, INDEX and MATCH, IFERROR and more, written
  as in Excel). Dates typed year first (`2027-01-31`) and times (`14:30`) are real dates and times: they add,
  subtract and compare in order, show as dates in the grid and in Excel, and work with TODAY, DATE, EDATE, EOMONTH, DATEDIF,
  NETWORKDAYS and WORKDAY. Date and time formats are in the format menu.
  Tap a cell, then tap it again or start typing to edit it in the bar above; a leading `'`
  keeps text as written (`'00123`). While you type a formula, matching functions appear as
  buttons. **Fill ↓** fills the empty cells below the picked one, as far as the data beside it
  goes: formulas move their references (`$` keeps one fixed) and two numbers continue as a
  series. The menu beside it sets how the picked cell shows a number (`1,234.56`, `12%`,
  `$1,234.56` and others) without changing the number; Fill ↓ copies it too. Formats are kept
  beside the sheet's CSV, come along in backups, and go to and from Excel files. **By example**
  fills a column from a cell or two you typed in it: type `Lovelace` beside `Ada Lovelace` (or
  `Lovelace, A.`, or `ada.lovelace@example.org`) and the column's empty cells are made the same
  way from their rows. It takes whole cells, words and initials, in any case, plus fixed text;
  a heading that fits no pattern is left out. **Open a file** on the Artifacts screen
  imports a CSV or Excel file as a new sheet, every sheet of a workbook included; Export saves Excel (`.xlsx`, formulas kept, every sheet), CSV of the shown sheet's values, a web page or PDF.
  A file can hold up to 20 sheets: **+** beside the tabs adds one, and tapping the shown sheet's
  tab renames or deletes it. A formula can read another sheet by name: `=Costs!B2`,
  `=SUM('My sheet'!A1:A9)`; renaming a sheet updates the formulas that read it.
  With a model of 1B parameters or more loaded (smaller ones write formulas too unreliably, so
  the buttons don't appear), **Explain** says in a few sentences what the picked cell's formula works
  out, and **Write a formula** turns a description ("price times quantity") into one. The formula
  is checked first (it must parse, use only functions the sheet has and read cells that exist),
  then shown with what it works out in its cell and in the rows below, as Fill ↓ would copy it,
  before you put it in.
- **Notebooks**: Python cells that run on the device ([Pyodide](https://pyodide.org), Python
  3.14 and its standard library, about 13 MB the first time). A cell that imports a package
  Pyodide builds, such as numpy, pandas or matplotlib, downloads it from Pyodide's CDN
  (jsDelivr) the first time, then keeps it on the device for offline use. They follow
  [marimo](https://marimo.io)'s rules: each name is defined in one cell, and running a cell runs
  the cells that use its names too, in order. Shift+Enter runs a cell; Stop restarts Python.
  A cell ending in a pandas DataFrame or Series shows it as a table (its first 50 rows and 30
  columns), and a matplotlib chart, returned or drawn with `plt.plot(...)`, shows as an image.
  A cell that draws several figures shows them all, one above the other, in the order made
  (as in Jupyter, one switched back to with `plt.figure(n)` moves last).
  An output whose cell was edited after it ran is marked until the cell runs again (or is edited
  back to the code that ran); outputs saved before this was added aren’t marked.
  Export as a marimo notebook (`.py`), Jupyter (`.ipynb`, with outputs), a web page or PDF.
  The `.py` starts with a [PEP 723](https://peps.python.org/pep-0723/) header naming marimo and
  the packages its cells import, so `uv run notebook.py` or `marimo edit --sandbox notebook.py`
  installs them. The list is inferred from every import, optional ones in a `try` included, so
  edit the header if a package isn't available where you run it;
  **Open a file** imports a marimo `.py` or a Jupyter `.ipynb` as a new notebook.
  With a model of 1B parameters or more loaded, **Write** on a cell turns a comment such as
  `# squares of 1..n` into code. It's a preview you accept, checked with Python's own parser
  when Python is running, and it never redefines a name another cell owns. With Python running,
  it's also checked for names that don't exist, as a best effort: a name it reads must be
  Python's own or appear in another cell (even only in a comment there), and after a
  `from m import *` any name passes. Nothing runs until
  you run the cell. On a cell that failed, **Explain** asks the model why, in a few sentences
  (once the error is from the code the cell has now).
- **Writing help**: with a model of 0.5B parameters or more loaded, **Suggest** in a document
  continues your text from the cursor or drafts an outline from the title. With 1B or more, it
  also rewrites or shortens a selection. A suggestion is a preview: Accept (or Tab) puts it in
  as one undo step, and Dismiss, Escape or typing on drops it. Replies are checked before you
  see them (no added headings, broken links or code blocks, loops or chat-template text), and a
  reply that fails is retried once with a narrower request, then dropped.
- **A system prompt you control**: a short default tells the model where it runs, today's date,
  what it's helping with (chatting, or writing a document), which sources and smart answers are
  turned on, and to say when it isn't sure rather than guess. Edit it in Settings (`{date}`,
  `{task}` and `{resources}` are filled in for each request), see exactly what the model reads,
  turn it off, or reset it. The smallest models get a shorter wording.
- **Works offline**: the app installs to the home screen, and downloaded models load from the
  device's storage with no network.
- **Private by design**: the page's Content-Security-Policy only lets it contact Hugging Face,
  the keyless services above and Kiwix (its catalog, while the Knowledge screen is open), the ONNX runtime ships with the app rather than coming from a CDN,
  and there's no analytics.
  Export a backup (chats, notes and documents) as a JSON file from Settings, and import it on
  another device.

What's coming next is in [`ROADMAP.md`](ROADMAP.md).

## Install it

Open the live app, then:

- **iPhone / iPad (Safari)**: Share → *Add to Home Screen*. This also stops Safari clearing
  downloaded models when you haven't visited for a while.
- **Android (Chrome)**: menu → *Install app* (or *Add to Home screen*).
- **Desktop (Chrome, Edge)**: the install icon in the address bar.

Then download a model from the welcome screen or **Models**. The first download needs a
connection, and after that it works offline.

Your chats, notes, artifacts and settings live only in this browser. **Settings → Your data →
Export backup** saves them all in one file, and **Import backup** brings them back (it asks
before replacing your settings). Settings shows when you last backed up and reminds you after
two weeks.

## Develop

Requires Node 24 (see `.nvmrc`).

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/
npm run preview    # serve dist/
npm run typecheck
npm run lint
npm test
```

The service worker is only built by `npm run build`. To try the production build at the same
path as GitHub Pages, run `BASE_PATH=/edgechat/ npm run build && BASE_PATH=/edgechat/ npm run preview`
and open http://localhost:4173/edgechat/.

`node scripts/icons.mjs` regenerates the PNG icons from `public/icons/icon.svg`.

## How it works

| Part | Where |
| --- | --- |
| UI (Preact + signals) | `src/ui/` |
| Chat state, history (IndexedDB), prompt trimming, Markdown parser | `src/chat/` |
| Model catalog, device checks and recommendations | `src/llm/catalog.ts`, `src/llm/device.ts` |
| Inference worker (transformers.js) | `src/llm/llm.worker.ts`, driven by `src/llm/engine.ts` |
| Downloaded-model management (Cache Storage) | `src/llm/cache.ts`, `src/llm/library.ts` |
| Smart answers: intent detection, tools, Wikipedia retrieval | `src/onebox/` |
| Notes: chunking, hybrid search, storage | `src/notes/` |
| Artifacts (documents, slides, sheets): storage, exports, writing help; the lazy-loaded editor and slide renderer; the formula engine and `.xlsx` | `src/artifacts/`, `src/ui/artifacts/`, `src/sheets/` |
| Build, PWA manifest, service worker, CSP | `vite.config.ts` |

- Models run in a Web Worker with [transformers.js](https://huggingface.co/docs/transformers.js)
  v4 and ONNX Runtime Web. transformers.js keeps model files in Cache Storage
  (`transformers-cache`) and reads that before the network, which is what makes models work
  offline. The Models screen lists and deletes them from there.
- ONNX Runtime's WebAssembly files are copied into `dist/ort/` at build time instead of coming
  from jsDelivr. They're fetched the first time a model loads (not precached: about 40 MB), then
  cached alongside the models.
- The service worker (Workbox, via `vite-plugin-pwa`) precaches the app shell, including the
  inference worker. When a new version is ready, the app offers a reload rather than reloading
  mid-reply.
- Smart answers are routed by strict patterns with argument extraction (`src/onebox/router.ts`),
  not by the model or by embeddings: a rule either matches exactly or the message goes to the
  model untouched, and routing costs no download. The calculator has its own parser; nothing is
  passed to `eval`.
- Notes are split into passages of about 400 characters on sentence boundaries and embedded in
  a worker of their own with [all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2)
  (23 MB, downloaded once, run on the CPU so it never competes with the chat model for GPU
  memory). That worker stops after a minute without searching or indexing, so it isn't held in
  memory beside the chat model, and starts again from the cached model when it's next needed. A question is matched by meaning (cosine similarity) and by keywords (BM25), merged by
  reciprocal rank, so exact names and codes are found as well as paraphrases. Until the
  embedding model is available (say, offline before its first download) search falls back to
  keywords. A question matches a note only above measured thresholds, so ordinary chat isn't
  pulled toward your notes; "what do my notes say about…" lowers the bar.
- Documents are stored as Markdown in their own IndexedDB database (`edgechat-artifacts`). The
  formatted editor is [Milkdown](https://milkdown.dev) (ProseMirror), loaded only when a document
  opens (about 150 KB gzipped). Raw HTML in a document is shown as text, never run. The exported
  web page keeps only web, mail and in-page links and raster images, and carries its own
  Content-Security-Policy that blocks scripts. Slides are rendered by
  [Marpit](https://marpit.marp.app) (Marp's framework, without its math and code-highlighting
  bundles: about 130 KB gzipped, loaded when a deck opens) into a shadow root, styled with
  constructed stylesheets, since the page's policy allows no inline styles. Sheets are stored
  as CSV of what was typed (formulas too), worked out by EdgeChat's own formula engine
  (`src/sheets/formula.ts`); `.xlsx` files are read and written by `src/sheets/xlsx.ts`, with no
  library. Notebooks keep their cells as JSON; Pyodide's core is copied from the `pyodide` npm
  package into `pyodide/` at build time, packages come from the matching version's folder on
  jsDelivr (`src/notebook/packages.ts`), and `src/notebook/runtime.py` applies marimo's rules.
  The plan is in [`docs/artifacts.md`](docs/artifacts.md).
- The system prompt is a template (`src/chat/system-prompt.ts`) filled in per request. It stays
  under about 200 tokens because it's read with every message; instructions about a source go
  in the user turn with that source, where small models follow them best. It may use at most a
  fifth of the model's prompt on the device: past that it gets the short wording, or is left
  out of that request (Settings says so), so a cut-down budget or a long custom prompt can't
  push out the question, its sources or a document. Writing help sends the prompt filled in for
  writing, then fixed formatting rules its checks depend on, which stay even when the prompt is
  off; the document gets the room the prompt leaves.
- Long chats are trimmed to fit the model's context, oldest question-and-answer pairs first. The
  system prompt and your latest message are always kept whole, so a single very long message can
  still exceed a small model's context.

## Stack

TypeScript, [Vite](https://vite.dev), [Preact](https://preactjs.com) with
[signals](https://preactjs.com/guide/v10/signals/), [transformers.js](https://github.com/huggingface/transformers.js),
[idb](https://github.com/jakearchibald/idb), [vite-plugin-pwa](https://vite-pwa-org.netlify.app),
[Vitest](https://vitest.dev) and ESLint.

Why: the app is one screen of chat plus two settings-style pages, so a 4 KB UI library
keeps the first load small (about 25 KB of JavaScript, gzipped, before a model is chosen), while
the heavy inference code lives in its own worker chunk that only runs when a model loads.

## Pull requests and deploys

Changes land through pull requests that CI, CodeQL, zizmor, Dependency review, a Lighthouse audit
of a live preview, and CodeRabbit all have to pass; `main` then deploys to GitHub Pages. See
[`.github/setup/README.md`](.github/setup/README.md).
