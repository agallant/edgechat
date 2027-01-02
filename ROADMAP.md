# Roadmap

What's planned for EdgeChat, in the order it's expected to land. Each milestone ships as one or
more small pull requests through the usual pipeline (see `CLAUDE.md`). Items move to the README
once they're live.

## 1. Memory safety

The iPad crash showed how close a browser tab can run to its memory limit. Safari's limit isn't
published, varies by device and can't be measured from the page, so these cap what EdgeChat asks
for rather than trying to detect the limit.

- ~~A prompt budget per device and model~~ (done): the prompt is capped by device and backend,
  source passages are shortened to fit, and a reply cut off by a crash lowers the cap for that
  model on that device.
- ~~Free the notes model when it isn't in use~~ (done): the notes worker stops after a minute
  without searching or indexing, and starts again from the cached model when needed.

Checked on real devices by the owner: long chats and Wikipedia answers on iPad and iPhone.

## 2. Offline knowledge (Kiwix)

Weather and exchange rates need the network by nature; looking things up doesn't, given a corpus
on the device. Add an **optional** offline knowledge source, in the [ZIM](https://wiki.openzim.org/wiki/ZIM_file_format)
format used by [Kiwix](https://kiwix.org), whose [library](https://library.kiwix.org) covers
Wikipedia in many languages and sizes, Wiktionary, Stack Exchange sites, WikiMed, Gutenberg and
more.

It works like models: a **Knowledge** list in the app shows a curated set of collections, each
with its size, what it covers and whether it fits this device, and a button that downloads it
into EdgeChat itself, where it stays for offline use until you delete it. Live Wikipedia stays
the default and keeps working as it does now. Offline knowledge is for people who want lookups
without the network, or without any lookup leaving the device.

The curated list, with sizes from the live catalog, is in
[`docs/offline-knowledge.md`](docs/offline-knowledge.md): from Chemistry by Wikipedia (23 MB, for
trying it out) through Best of Wikipedia (297 MB, phones) and Simple English Wikipedia (530 MB)
to all of Wikipedia's introductions (14 GB) and full text (53 GB). The app reads sizes and dates
from the catalog when it shows the list. Each entry links to its page in the Kiwix library, and
the files come from Kiwix's own download servers, as in the Kiwix apps.

Steps, each its own PR:

1. ~~Investigate and prototype~~ (done): a ZIM reader in TypeScript that reads only the bytes
   it needs (`src/zim/`), checked against a real file; Kiwix's catalog and download servers
   allow downloads from the browser, with resuming. Findings in
   [`docs/offline-knowledge.md`](docs/offline-knowledge.md).
2. ~~Answer from a collection~~ (done): a Knowledge screen to add a ZIM file from the device
   (copied into the Origin Private File System), questions recognized as lookups searched there
   first by title, and sources that open the article inside EdgeChat.
3. ~~The Knowledge list~~ (done): the curated list with live sizes and dates from Kiwix's
   catalog, a free-space check, download from Kiwix's own server with pause and resume (also
   across reloads), and delete. The Content-Security-Policy gains Kiwix's catalog and download
   hosts.
4. **Search quality**: title search now also tries singulars ("volcanoes" finds Volcano) and
   capitals for short words ("dna" finds DNA), and passes over disambiguation pages when a
   real article matches. ~~Full-text search~~ (done), for questions that don't name their
   subject: Kiwix files carry a Xapian index, but reading Xapian's on-disk format in the browser
   means porting a large part of it, so a collection of up to 300,000 articles can instead build
   its own word index of titles and opening lines, on the device, in a worker, kept in IndexedDB a word at a time.
5. ~~Settings~~ (done): the Knowledge screen asks where to look things up: offline first, then
   Wikipedia; offline collections only; live Wikipedia only; or nowhere.

## 3. More smart answers

More questions answered exactly, before the model. Answers that run on the device come first:
they're private and work offline. Each new online service is keyless, has to be added to the
page's Content-Security-Policy, sends only what the question needs, and can be turned off in
Settings.

**On the device**

- Done: splitting a bill with a tip; loan, mortgage and compound-interest sums; statistics over a
  list of numbers (mean, median, mode, sum, range, standard deviation); sorting and
  de-duplicating a list. (Percentages and tips were already in the calculator.)
- Done: equations, linear and quadratic, in one variable.
- Done: prime factors and prime checks, greatest common divisor and least common multiple,
  number bases (binary, hex, octal), Roman numerals, number to words.
- Done: colors (hex, RGB and HSL conversions, with a swatch; contrast ratio between two colors).
- Done: text tools (word and character counts, case conversion, Base64 and URL encoding and
  decoding, SHA hashes with Web Crypto, JSON validation and formatting) and generators
  (passwords and UUIDs from the cryptographic RNG).
- Done: sun and moon (sunrise, sunset and day length for a place and date, moon phases and the
  next full or new moon), calculated locally.
- Done: time zones (converting a time between places, "3pm London in Tokyo", "9am PST to CET";
  when working hours overlap, "meeting time for London, New York and Tokyo").
- Done: reference answers (the periodic table and the molar mass of a formula, the NATO
  alphabet, Morse code both ways, HTTP status codes, ISO country and currency codes).
- Done: checks (Luhn for card numbers, ISBN, IBAN), IPv4 subnet calculations, explaining a
  cron expression.
- Timers and stopwatches as live cards. (Done: timers count down in the chat and beep at the end; "stopwatch" counts up, with pause, laps and reset, kept across a reload.)

**Online, keyless**

- Public holidays by country and year (done: "public holidays in Japan 2027", "next bank holiday",
  "is tomorrow a holiday in France", from Nager.Date).
- Structured facts from Wikidata, which the model can't misread (done: "population of France",
  "capital of Peru", "how tall is the Eiffel Tower", "how old is Dolly Parton", "who is the CEO of
  Apple", and country facts such as currencies, official languages and calling codes; when
  Wikidata has no value, the question goes on as before: your notes when they're on, then a
  Wikipedia or offline lookup when one is on, otherwise the model). Country facts were planned on REST
  Countries, which now redirects every request to a file of the whole dataset on another host.
- Air quality (done: "air quality in Delhi", part of Weather, from Open-Meteo's CAMS data) and
  marine forecasts (done: "waves in Biarritz", "sea temperature in Nice", part of Weather).
- Recent earthquakes (done: "recent earthquakes", "earthquakes near Tokyo", from the USGS).
- Books by title or author (done: "books by Ursula K. Le Guin", "book Dune", "look up ISBN …",
  from Open Library); paper metadata by DOI with a citation (done: "doi 10.1038/nature14539",
  from Crossref).
- Cryptocurrency prices (done: "bitcoin price", "0.5 eth in eur", from CoinGecko's free tier).

Each candidate is checked before it's built: browser access (CORS), rate limits, terms of use,
and whether it's reliable enough to show as a fact.

Finding them: a **What can I ask?** screen lists every kind of smart answer with examples to
tap, and `/` in the message box suggests shortcuts. Each example and shortcut is checked against
the router in the tests. (Done.)

## 4. Several tabs at once

Each tab keeps its own copy of the chats in memory and saves a whole chat at a time, so when two
tabs change the same chat, the last one to save wins (a reply put back after a crash included).
Tabs will tell each other when a chat changes (BroadcastChannel), reload it, and add their
changes to the latest stored copy in one step rather than overwriting it.

Done for chats: a save merges with the stored copy in one step, Regenerate remembers which
messages it took out so a merge can't bring them back, and tabs tell each other about new or
changed chats, deletes and imports. Notes are saved one note at a time, so tabs can't
overwrite each other's, and ~~a note added, deleted or cleared in one tab shows up in the others
at once~~ (done), search index included.

## 5. Artifacts: documents, slides, notebooks and spreadsheets

Make things, not just chat, still entirely in the browser and offline. The person drives; the
model helps with suggestions they can take or leave. Small models can't call tools or produce
reliable structures, so every artifact follows the same guardrails (see
[docs/artifacts.md](docs/artifacts.md)):

- **Suggest, never apply.** Model output appears as a preview the person accepts (Tab or a
  button) or dismisses. Nothing is inserted, run or saved on its own, and each acceptance is one
  undo step.
- **Check before showing.** Every suggestion is parsed by the same parser the format uses
  (Markdown, Python's `ast`, a formula parser, Marp). Invalid output is retried once with a
  narrower request, then silently dropped: the person never sees a broken suggestion.
- **Code builds structure; the model fills text.** Slides are split from a document by code and
  the model writes one slide's bullets; a formula's function is picked from a list and the model
  fills its arguments, which are checked against real cells.
- **Features scale with the model.** Each AI action names the smallest model it needs. Below that
  it isn't offered.
- **Every editor is good without AI**, and every artifact can be exported to open formats.
- Editors load only when first opened, and are cached for offline use from then on.

Steps, each one or more PRs:

1. **Documents**: an Artifacts list (new, open, rename, duplicate, delete), a Markdown document
   editor with formatting (Milkdown) and a raw Markdown view that always agree, saved on the
   device as you type. Export: Markdown, HTML, and PDF (the browser's Save as PDF, with a print
   stylesheet), plus all artifacts in the backup file.
2. **Writing help**: the suggestion framework (generate, check, preview, accept or dismiss) and
   its first uses: continue writing, rewrite or shorten a selection, draft a section from your
   notes or a source, outline from a title.
3. **Slides** from Markdown with Marp: write slides, or make them from a document's headings.
   Export: HTML, PDF, Marp Markdown, and ~~PowerPoint~~ (done: pptxgenjs, editable text and notes). The model suggests a
   slide's bullets and speaker notes.
4. ~~**Notebooks** on Pyodide~~ (done, standard library): Python 3.14 shipped with the app
   (about 13 MB, fetched on first run and cached for offline use), in a worker. They follow
   **marimo's rules**: each global name is defined in one cell (found with Python's own
   `symtable`), running a cell also runs the cells that use its names, names starting with `_` stay in their
   cell, no cycles. Stop ends the Python worker (GitHub Pages can't enable the cross-origin
   isolation that interrupting needs) and Run all rebuilds. Export: marimo `.py`, `.ipynb` with
   outputs, HTML and PDF. ~~Packages~~ (done: numpy, pandas and the rest of Pyodide's builds,
   downloaded from its CDN the first time a cell imports one, then cached for offline use).
   ~~A PEP 723 header listing them in the export~~ (done: `uv run` installs what it needs; the list is inferred, so it may need editing).
   ~~Marking an output whose cell was edited since it ran~~ (done).
   ~~Rich outputs~~ (done: pandas tables and matplotlib charts, kept with the notebook and in its
   exports). Still to do: measuring memory on an iPhone with a model loaded.
5. **Notebook help**: ~~write a cell's code from its comment~~ (done: **Write**, with the loaded
   model; a suggestion must define no name another cell defines, and must parse when Python is
   running; it runs only when the person presses Run). ~~Explain an error~~ (done: **Explain** on a
   cell that failed). ~~Check that a suggestion uses only names that exist~~ (done, a best effort
   when Python is running: a name it reads must be a builtin or appear in another cell, where a
   mention in a comment also counts; a star import turns the check off).
6. ~~**Import**~~ (done): marimo `.py` (read with Python's own `ast`) and `.ipynb` as
   notebooks, and Markdown files, with **Open a file** on the Artifacts screen: a Marp deck
   (`marp: true` in its front matter) opens as slides, any other Markdown as a document.
7. **Spreadsheets**, starting without the model. ~~A grid with formulas, `.xlsx` and `.csv`~~
   (done): the grid and the formula engine (Excel's precedence and errors, SUM to VLOOKUP) are
   EdgeChat's own, as is `.xlsx` reading and writing: SheetJS's npm release is years old with
   open advisories, Univer's `.xlsx` exchange needs its server, and HyperFormula is GPL or paid.
   ~~Fill down, function-name suggestions and number formats~~ (done: formats per cell, kept
   beside the CSV, read from and written to `.xlsx`). ~~Fill by example~~ (done: whole
   cells, words and initials, case changes and fixed text, learned from the column's typed cells).
   ~~Several sheets in a file~~ (done: tabs to add, rename and delete, up to 20, every sheet to
   and from `.xlsx`, in backups too). ~~Formulas that read another sheet~~ (done: `Costs!B2`,
   `'My sheet'!A1:B3`, kept up to date when a sheet is renamed, and in Excel files).
   ~~Model help~~ (done, and narrow): **Explain** a cell's formula in a few sentences, and
   **Write a formula** from a description, checked (it parses, uses only functions the sheet has,
   reads only cells that exist) and shown with its result on the rows below before it goes in.

Collaboration here means the person working with the model. Several people editing together
would need at least a signalling server, which this app doesn't have; sharing works by exporting
and importing files.

## 6. System prompt

One short, general system prompt for every model, which the person can read, change, turn off
or reset in Settings. It tells the model what it can lean on (Wikipedia, notes and, once it
lands, the offline library; the smart answers the app gives itself), what it's helping with,
and to be accurate or say plainly when it may not be.

- ~~A baseline template~~ (done): `{date}`, `{task}` (chatting or writing a document) and
  `{resources}` (the sources and smart answers that are on) are filled in for each request; a
  model under 0.5B parameters gets a shorter wording; writing help keeps its formatting rules
  even with the prompt off.
- ~~A task per artifact~~ (done): slides (a slide's bullets and notes), notebooks (code for the
  cells that exist) and spreadsheets (formulas over real cells) each have their own `{task}`
  sentence.
- ~~The offline library in `{resources}`~~ (done): offline collections on the device are named
  first among the sources.
- **Check it per model on real devices**, and tweak the wording for one model only where it
  misreads the shared prompt (repeating it, or answering it instead of the user).

## 7. Beyond typing, and finding things again

Ideas that came after the first plan, in the order they're expected to land.

1. ~~**Search across chats**~~ (done): find an old answer by a word in it, from the chat list, on the
   device.
2. ~~**Pinned chats and folders**~~ (done), so a long list stays usable: pin a chat to the top, and file
   chats in folders that are kept in the backup file.
3. ~~**Voice input**~~ (done): talk instead of typing, with a small speech-to-text model (Whisper, about
   40–75 MB) downloaded like the chat models and run in a worker, so it works offline and
   nothing leaves the device. Recording needs a tap (and the microphone permission); the
   transcript lands in the message box to check before sending. The browser's own speech
   recognition sends audio to a server on most browsers, so it isn't used.
4. ~~**Ask about a photo**~~ (done): a small vision-language model for "what's in this picture?" or "read
   this receipt", with the photo kept on the device. SmolVLM 256M (about 180 MB) is no bigger
   than the smallest chat model, so it's offered on every device; its worker leaves memory a
   minute after the last question, so it doesn't crowd out the chat model.

## 8. Keeping and moving your work

The next round, in the order it's expected to land.

1. ~~**Backups that cover everything, and say when they're due**~~ (done): the backup file also holds
   settings (not the model or GPU choice, which belong to the device), and restoring asks before
   replacing them. Settings shows when the last backup was made and asks for one after two
   weeks, and offers to ask the browser to keep this site's data when space runs low.
2. ~~**Word documents out**~~ (done): export a document as `.docx`, beside Markdown, web page and PDF.
3. ~~**Word documents in**~~ (done): open a `.docx` as a document, with headings, lists, tables and links.
4. **Charts and more functions in sheets**: a chart from a range (bar, line, pie), and XLOOKUP,
   FILTER, SORT, UNIQUE and date functions (TODAY, DATE, EDATE, DATEDIF, NETWORKDAYS).
5. **Notebook controls**: sliders, dropdowns and text boxes in the marimo style (`mo.ui`), where
   changing one re-runs only the cells that read it.
6. **Search that says why**: chat search shows the matching words in context, and notes search
   marks which passages matched by word and which by meaning.
7. **A pass for small devices**: measure the first load and memory on a low-end phone profile,
   and load less up front.
