# Roadmap

What's planned for EdgeChat, in the order it's expected to land. Each milestone ships as one or
more small pull requests through the usual pipeline (see `CLAUDE.md`). Items move to the README
once they're live.

## 1. Memory safety

The iPad crash showed how close a browser tab can run to its memory limit. Safari's limit isn't
published, varies by device and can't be measured from the page, so these cap what EdgeChat asks
for rather than trying to detect the limit.

- **A prompt budget per device and model**: before generating, trim the oldest turns and shorten
  source passages so the prompt stays within a size chosen for the device (lower on phones and
  tablets, lower on the CPU path) and the model. A reply that's cut off by a crash lowers the
  budget for that model on that device.
- **Free the notes model when it isn't in use**: notes search runs its embedding model in a
  second worker, separate from the chat model (a question waits at most two seconds for it before
  searching by keywords). Stop that worker after a minute or so without use, so its runtime and
  model aren't held in memory next to the chat model.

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
   (copied into the Origin Private File System), factual questions looked up there first by
   title, and sources that open the article inside EdgeChat.
3. ~~The Knowledge list~~ (done): the curated list with live sizes and dates from Kiwix's
   catalog, a free-space check, download from Kiwix's own server with pause and resume (also
   across reloads), and delete. The Content-Security-Policy gains Kiwix's catalog and download
   hosts.
4. **Search quality**: title search now also tries singulars ("volcanoes" finds Volcano) and
   capitals for short words ("dna" finds DNA), and passes over disambiguation pages when a
   real article matches. Still to do: full-text search, for questions that don't name their
   subject. Kiwix files carry a Xapian full-text index, but reading Xapian's on-disk format in
   the browser means porting a large part of it (or compiling libzim to WebAssembly, several
   megabytes). A small index of titles and first sentences built on the device is the likely
   next step.
5. ~~Settings~~ (done): the Knowledge screen asks where to look things up: offline first, then
   Wikipedia; offline collections only; live Wikipedia only; or nowhere.

## 3. More smart answers

More questions answered exactly, before the model. Answers that run on the device come first:
they're private and work offline. Each new online service is keyless, has to be added to the
page's Content-Security-Policy, sends only what the question needs, and can be turned off in
Settings.

**On the device**

- Percentages, tips and splitting a bill; loan, mortgage and compound-interest payments.
- Statistics over a list of numbers (mean, median, sum, range); sorting and deduplicating a list.
- Equations: linear and quadratic, prime factors, greatest common divisor and least common multiple.
- Number bases (binary, hex, octal), Roman numerals, number to words.
- Colors: hex, RGB and HSL conversions, with a swatch; contrast ratio between two colors.
- Text tools: word and character counts, case conversion, Base64 and URL encoding and decoding,
  SHA-256 and other hashes (Web Crypto), JSON validation and formatting.
- Generators: passwords, UUIDs, random strings (cryptographic RNG).
- Sun and moon: sunrise, sunset and moon phase for a place and date, calculated locally.
- Time zones: "3pm London in Tokyo", meeting-time overlaps.
- Reference tables bundled with the app: the periodic table (and molar mass of a formula), the
  NATO alphabet, Morse code, HTTP status codes, ISO country and currency codes.
- Checks: Luhn (card numbers), ISBN, IBAN; IP subnet calculations; explaining a cron expression.
- Timers and stopwatches as live cards.

**Online, keyless**

- Public holidays by country and year (Nager.Date).
- Country facts: capital, population, currency, languages (REST Countries).
- Structured facts from Wikidata ("population of France", "height of Everest"), which the model
  can't misread.
- Air quality and marine forecasts (Open-Meteo, like Weather).
- Recent earthquakes (USGS feeds).
- Books by title or author (Open Library); paper metadata by DOI (Crossref).
- Cryptocurrency prices (CoinGecko's free tier, if its limits allow).

Each candidate is checked before it's built: browser access (CORS), rate limits, terms of use,
and whether it's reliable enough to show as a fact.

## 4. Several tabs at once

Each tab keeps its own copy of the chats in memory and saves a whole chat at a time, so when two
tabs change the same chat, the last one to save wins (a reply put back after a crash included).
Tabs will tell each other when a chat changes (BroadcastChannel), reload it, and add their
changes to the latest stored copy in one step rather than overwriting it.
