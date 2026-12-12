# Offline knowledge: findings

Notes from the first step of the Offline knowledge milestone in [`ROADMAP.md`](../ROADMAP.md). The
question was whether EdgeChat can download Kiwix collections (ZIM files), keep them on the device
and answer from them, entirely in the browser. In short: yes. This is what was checked and how.

## The ZIM format

A ZIM file ([spec](https://wiki.openzim.org/wiki/ZIM_file_format)) is an 80-byte header, then:

- a MIME type list,
- a **path pointer list**: one 8-byte offset per entry, sorted by namespace and path,
- the directory entries themselves (namespace, path, title, and either a cluster and blob number
  or a redirect),
- **clusters** of article content, each compressed on its own,
- a cluster pointer list and an MD5 checksum.

Articles are in namespace `C` in files made since 2021 (`A` before). Metadata such as `Title`,
`Language` and `Date` is in `M`. Search indexes are in `X`. Newer files no longer carry a title
list in the header. Title order is kept in `X/listing/titleOrdered/v1` instead, as a list of
4-byte entry numbers in an uncompressed cluster, and it covers articles only, not redirects.

That layout suits reading in place. A lookup is a binary search over the pointer list. A
Wikipedia-sized file has about 20 million entries, so that's about 25 steps of two small reads
each. Then one cluster is read and decompressed. Nothing has to be loaded whole.

`src/zim/archive.ts` is a reader written for EdgeChat on that basis, about 400 lines with no
WebAssembly:

- `ZimArchive.open(source)` over any `ByteSource`: a `Blob` (a picked file, or a file in the
  Origin Private File System) or memory in tests.
- `findByPath`, `findByTitle`, `titlesStartingWith` (redirects followed), `metadata`,
  `mainEntry`, `read`.
- Clusters are decompressed with [fzstd](https://github.com/101arrowz/fzstd), a pure-JS zstd
  decoder (MIT, about 8 kB minified). The last four clusters are kept.
- Files from 2021 on use zstd. Older ones use xz and are reported as unsupported for now; the
  Kiwix library only offers current files.

`src/zim/text.ts` turns an article's HTML into plain paragraphs for the model. It drops
infoboxes, styles and reference marks, and uses no DOM, so it also runs in a worker.

Checked against a real file, `wikipedia_en_chemistry_mini_2026-10.zim` (23 MB, 44,573 entries,
ZIM 6.3). It opens, reads its metadata, finds articles and redirects, and takes 20 to 30 ms for a
lookup plus decompression in Node. The text of "Water" comes out as clean lead paragraphs. The
tests build small ZIM files in both layouts, so they need no network.

## Search

- **Titles** work from the file's own indexes, as above. "Who invented the telephone?" becomes
  the existing Wikipedia search phrase, which is then tried as a path (`Telephone`), as a title and
  as a title prefix, with the usual capitalisation variants.
- **Full text**: files include a Xapian index (`X/fulltext/xapian`). Reading it needs Xapian
  itself. libzim compiled to WebAssembly (as Kiwix JS uses) can, but it's several MB and is only
  worth adding if title search proves too weak. Two alternatives to weigh first: the title index
  `X/title/xapian`, and the embedding model EdgeChat already has for notes, applied to the titles
  of the articles that title search finds.

## Downloading from Kiwix

- **Catalog**: `https://library.kiwix.org/catalog/v2/entries` (OPDS, Atom XML) redirects to
  `opds.library.kiwix.org` and sends `Access-Control-Allow-Origin: *`. Each entry has a name,
  flavour (`mini`, `nopic`, `maxi`), size in bytes, article count, language, date and a `.meta4`
  link. So the app can show live sizes and the latest date.
- **Files**: `download.kiwix.org` redirects to `lb.download.kiwix.org`, which redirects to a
  nearby mirror. The catalog's `length` is rounded up (23,322,624 bytes listed for a file of
  23,322,446), so the server's `Content-Length` / `Content-Range` decides when a download is
  complete. Kiwix's own hosts send CORS headers, including `Range` and `Content-Range`, so a
  download can be resumed. Third-party mirrors couldn't all be checked from here. The `.meta4`
  file lists them in order. Mirrors would each need listing in the Content-Security-Policy and
  can't all be checked, so EdgeChat downloads from `mirror.download.kiwix.org`, Kiwix's own
  server. It answers ranged requests with `206` and CORS.
- **Storage**: written into the Origin Private File System from a worker with
  `createSyncAccessHandle` (Chrome 102, Safari 15.2, Firefox 111), in chunks, so a multi-GB file
  never sits in memory. Resuming continues from the file's current size with a `Range` request.
  Reads go through `getFile()` and `Blob.slice`.
- **Space**: `navigator.storage.estimate()` gives the quota. `navigator.storage.persist()` asks
  the browser not to evict the files. Safari 17 and later gives an origin up to about 60% of the
  disk, and a web app on the home screen isn't subject to Safari's 7-day eviction. Both still need
  checking on a device with a large collection.
- **Content-Security-Policy**: `connect-src` gains just two hosts:
  `https://opds.library.kiwix.org` (the catalog, asked directly to skip the redirect) and
  `https://mirror.download.kiwix.org` (downloads). Only the Knowledge screen contacts them.
- **Already downloaded elsewhere**: "Add a file from this device" reads a `.zim` with a file
  picker and copies it into the private file system, in chunks, so it stays available offline.

## The curated list

From the live catalog (English, December 2026). The app reads sizes and dates from the catalog
when the list is shown, so these figures are only a guide.

| Collection | Flavour | Size | Suggested for |
| --- | --- | --- | --- |
| Chemistry by Wikipedia | mini | 23 MB | trying it out |
| Physics by Wikipedia | mini | 53 MB | trying it out |
| Wiktionary in Simple English | nopic | 31 MB | definitions offline |
| WikiMed Medical Encyclopedia | mini | 174 MB | phones |
| Wikivoyage | nopic | 272 MB | phones (travel) |
| Best of Wikipedia (top articles) | mini | 297 MB | phones |
| Wikipedia in Simple English | mini | 530 MB | phones and tablets |
| WikiMed Medical Encyclopedia | nopic | 1.0 GB | tablets |
| Wikipedia in Simple English | nopic | 1.1 GB | tablets |
| Cooking Q&A (Stack Exchange) | — | 238 MB | how-to |
| Wikipedia, all articles | mini | 14.4 GB | tablets and laptops with room |
| Wiktionary | nopic | 14.8 GB | laptops |
| Wikipedia, all articles | nopic | 52.7 GB | desktops |

`mini` is each article's introduction only, which suits question answering since the model reads
only the opening paragraphs anyway. `nopic` is full text without images. Pictures (`maxi`) are
left out: EdgeChat answers in text.

## Next steps

1. Answer factual questions from a collection added with the file picker, with sources that open
   the article inside EdgeChat.
2. The Knowledge screen: the list above, live sizes, a fit-for-this-device check, download with
   progress, pause, resume and delete.
3. Settings: live Wikipedia, offline knowledge, or both (offline first).
