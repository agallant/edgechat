# EdgeChat

A private AI chatbot that runs open-weight language models **entirely in your browser**. No
account, no server, no API keys: pick a model, it downloads once from Hugging Face, and from then
on it runs on your own device, even offline. Your chats never leave it.

**Live app: https://agallant.github.io/edgechat/**

## What it does

- **Chat like you're used to**: streaming replies, Markdown and code blocks with copy buttons,
  stop and regenerate, and a chat history saved on the device. A reply that's cut off because
  EdgeChat closed or crashed comes back on the next start, with what was written so far.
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
  expressions in words) run on the device; weather and air quality (Open-Meteo), exchange rates (Frankfurter,
  ECB data) and definitions (Free Dictionary) need a connection. The time in a town the browser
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
- **Works offline**: the app installs to the home screen, and downloaded models load from the
  device's storage with no network.
- **Private by design**: the page's Content-Security-Policy only lets it contact Hugging Face and
  the keyless services above, the ONNX runtime ships with the app rather than coming from a CDN,
  and there's no analytics.
  Export your chats as a JSON file from Settings, and import them on another device.

What's coming next is in [`ROADMAP.md`](ROADMAP.md).

## Install it

Open the live app, then:

- **iPhone / iPad (Safari)**: Share → *Add to Home Screen*. This also stops Safari clearing
  downloaded models when you haven't visited for a while.
- **Android (Chrome)**: menu → *Install app* (or *Add to Home screen*).
- **Desktop (Chrome, Edge)**: the install icon in the address bar.

Then download a model from the welcome screen or **Models**. The first download needs a
connection, and after that it works offline.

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
  the model worker with [all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2)
  (23 MB, downloaded once, run on the CPU so it never competes with the chat model for GPU
  memory). A question is matched by meaning (cosine similarity) and by keywords (BM25), merged by
  reciprocal rank, so exact names and codes are found as well as paraphrases. Until the
  embedding model is available (say, offline before its first download) search falls back to
  keywords. A question matches a note only above measured thresholds, so ordinary chat isn't
  pulled toward your notes; "what do my notes say about…" lowers the bar.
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
