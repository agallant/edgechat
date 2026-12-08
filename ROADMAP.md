# Roadmap

What's planned for EdgeChat, in the order it's expected to land. Each milestone ships as one or
more small pull requests through the usual pipeline (see `CLAUDE.md`). Items move to the README
once they're live.

## In review

- **Fewer crashes on long prompts** (#5): long prompts, such as a question with Wikipedia
  passages, are processed in pieces, which lowers peak memory. This was the cause of iPad Safari
  closing the tab mid-answer.
- **Ask your notes** (#4): paste notes or add text files and ask about them, on the device.
- **Cut-off replies are kept**: a reply that's being written is saved as it streams. If EdgeChat
  closes or crashes first, the next start brings back what was written, marked as cut off.
- **Enter sends on tablets too**: Enter sends and Shift+Enter adds a line on every device except
  phones, where the return key adds a line and the button sends.

## 1. Memory safety

The iPad crash showed how close a browser tab can run to its memory limit. Safari's limit isn't
published, varies by device and can't be measured from the page, so these cap what EdgeChat asks
for rather than trying to detect the limit.

- **A prompt budget per device and model**: before generating, trim the oldest turns and shorten
  source passages so the prompt stays within a size chosen for the device (lower on phones and
  tablets, lower on the CPU path) and the model. A reply that's cut off by a crash lowers the
  budget for that model on that device.
- **Free the notes model when it isn't in use**: notes search runs its embedding model in a
  second worker, so chat never waits on it. Stop that worker after a minute or so without use, so
  its runtime and model aren't held in memory next to the chat model.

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

The curated list, at first (English; other languages to follow, from the same catalog):

| Collection | Roughly | For |
| --- | --- | --- |
| Wikipedia, top 100 articles, no pictures | a few MB | trying it out on any device |
| Wikipedia, top articles (`top_mini`), introductions only | hundreds of MB | phones |
| Wikipedia, all articles, introductions only (`all_mini`) | ~10 GB | tablets and laptops |
| Wikipedia, all articles, full text, no pictures (`all_nopic`) | ~50 GB | desktops with room to spare |
| Simple English Wikipedia | about 1 GB | plain-language answers, smaller devices |
| WikiMed (medical encyclopedia) | about 1 GB | health questions |
| Wiktionary | a few GB | definitions offline, alongside the Dictionary tool |
| Wikivoyage | about 1 GB | travel |
| A few Stack Exchange sites (e.g. Super User, Ask Ubuntu) | about 1 GB each | how-to questions |

Sizes are placeholders until checked against the Kiwix catalog; the list shows live sizes from it.
Each entry links to its page in the Kiwix library, and the files come from Kiwix's own download
servers, as in the Kiwix apps.

Steps, each its own PR:

1. **Investigate and prototype**: the ZIM format (compressed clusters, URL and title indexes,
   optional full-text index), existing browser readers (Kiwix JS, libzim compiled to
   WebAssembly), decompression (xz and zstd) cost, and reading a multi-gigabyte file without
   loading it whole, from the Origin Private File System. Check that the browser can download
   from Kiwix's servers and mirrors (CORS, redirects, range requests for resuming) and what iOS
   Safari allows for storage this large. If downloads can't work from the browser, fall back to
   a link to the file plus "Add a file you've downloaded". Write the findings up in the PR.
2. **Answer from a collection**: factual questions are answered from an offline collection the
   same way they're answered from Wikipedia now, with sources that open the article inside
   EdgeChat. The first collection comes from a file picked on the device, which needs no download
   support.
3. **The Knowledge list**: the curated catalog above with sizes, a fit-for-this-device check,
   download with progress, pause and resume, and delete; the same layout as the Models screen.
   The Content-Security-Policy gains Kiwix's catalog and download hosts, and only this screen
   contacts them.
4. **Search quality**: title search first; full-text search, using the file's own index or a
   small one built on the device, if the first steps show it's needed.
5. **Settings**: choose live Wikipedia, offline knowledge, or both (offline first).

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
