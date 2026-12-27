/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import preact from '@preact/preset-vite';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// BASE_PATH comes from CI: /edgechat/ on main, /edgechat/pr-preview/pr-N/ for previews.
const base = process.env.BASE_PATH || '/';
const isPreview = base.includes('/pr-preview/');
const buildSha = process.env.BUILD_SHA || 'dev';
const buildLabel = process.env.BUILD_LABEL || 'local';

// ONNX Runtime's WebAssembly files. transformers.js fetches them from a CDN by default; we ship
// them with the app instead so nothing but model weights ever comes from a third party. The
// "asyncify" build is what transformers.js uses everywhere except Safari < 26 without WebGPU,
// which gets the plain build. They're fetched on first model load (not precached: ~40 MB) and
// transformers.js keeps them in Cache Storage for offline use.
const ORT_FILES = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
];

// Pyodide's core (Python 3 compiled to WebAssembly, and its standard library), also shipped with
// the app, for notebooks. Fetched only when a notebook first runs Python (~13 MB) and kept by
// the service worker in a cache of its own for offline use.
const pyodideVersion = (JSON.parse(readFileSync(join(dirname(createRequire(import.meta.url).resolve('pyodide/pyodide.mjs')), 'package.json'), 'utf8')) as { version: string }).version;
const PYODIDE_FILES = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];

function pyodideRuntimeFiles(): Plugin {
  const require = createRequire(import.meta.url);
  const dir = dirname(require.resolve('pyodide/pyodide.mjs'));
  const types: Record<string, string> = { mjs: 'text/javascript', wasm: 'application/wasm', zip: 'application/zip', json: 'application/json' };
  return {
    name: 'edgechat-pyodide-runtime',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.split('?')[0]?.split('/pyodide/')[1];
        if (!name || !PYODIDE_FILES.includes(name)) return next();
        res.setHeader('Content-Type', types[name.split('.').pop() ?? ''] ?? 'application/octet-stream');
        res.end(readFileSync(join(dir, name)));
      });
    },
    generateBundle() {
      for (const name of PYODIDE_FILES) this.emitFile({ type: 'asset', fileName: `pyodide/${name}`, source: readFileSync(join(dir, name)) });
    },
  };
}

function ortRuntimeFiles(): Plugin {
  const require = createRequire(import.meta.url);
  // Resolve the copy of onnxruntime-web that transformers.js itself imports, so versions match.
  // (Neither package exports package.json, so resolve their entry files, which live in dist/.)
  const transformersEntry = require.resolve('@huggingface/transformers');
  const ortDir = dirname(createRequire(transformersEntry).resolve('onnxruntime-web'));
  const types: Record<string, string> = { mjs: 'text/javascript', wasm: 'application/wasm' };
  return {
    name: 'edgechat-ort-runtime',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.split('?')[0]?.split('/ort/')[1];
        if (!name || !ORT_FILES.includes(name)) return next();
        res.setHeader('Content-Type', types[name.split('.').pop() ?? ''] ?? 'application/octet-stream');
        res.end(readFileSync(join(ortDir, name)));
      });
    },
    generateBundle() {
      for (const name of ORT_FILES) {
        this.emitFile({ type: 'asset', fileName: `ort/${name}`, source: readFileSync(join(ortDir, name)) });
      }
    },
  };
}

// A Content-Security-Policy for the page itself: the list of every host the UI may contact.
// Model downloads happen in a worker, which GitHub Pages can't give a CSP header to; the worker
// only talks to Hugging Face (see src/llm/llm.worker.ts).
const CONNECT_SRC = [
  "'self'",
  // Model downloads (the inference worker; listed for completeness).
  'https://huggingface.co',
  'https://*.huggingface.co',
  'https://*.hf.co',
  // Smart answers (src/onebox/), each only when the user asks that kind of question.
  'https://api.open-meteo.com',
  'https://geocoding-api.open-meteo.com',
  'https://air-quality-api.open-meteo.com',
  'https://marine-api.open-meteo.com',
  'https://api.frankfurter.dev',
  'https://api.dictionaryapi.dev',
  'https://date.nager.at',
  'https://www.wikidata.org',
  'https://earthquake.usgs.gov',
  'https://openlibrary.org',
  'https://api.crossref.org',
  'https://api.coingecko.com',
  'https://en.wikipedia.org',
  // Offline knowledge (src/zim/): Kiwix's catalog, only while the Knowledge screen is open. Downloads
  // run in a worker (src/zim/files.worker.ts) and only from Kiwix's own server; listed for completeness.
  'https://opds.library.kiwix.org',
  'https://mirror.download.kiwix.org',
  // Notebook packages (src/notebook/): Pyodide's builds of numpy and the like, the first time a cell imports one.
  'https://cdn.jsdelivr.net',
];
const csp = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  `connect-src ${CONNECT_SRC.join(' ')}`,
  "img-src 'self' data: blob:",
  "style-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'edgechat-csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' },
    ],
  };
}

export default defineConfig({
  base,
  define: {
    __BUILD_SHA__: JSON.stringify(buildSha),
    __BUILD_LABEL__: JSON.stringify(buildLabel),
    __PYODIDE_VERSION__: JSON.stringify(pyodideVersion),
  },
  worker: { format: 'es' },
  resolve: {
    // Use ONNX Runtime's build that loads its WebAssembly from wasmPaths (our ort/ folder) rather
    // than the one that makes the bundler emit a second copy of the .wasm.
    conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions],
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  plugins: [
    preact(),
    ortRuntimeFiles(),
    pyodideRuntimeFiles(),
    contentSecurityPolicy(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        id: base,
        name: 'EdgeChat — private on-device AI',
        short_name: 'EdgeChat',
        description: 'A private AI chatbot that runs open-weight models entirely on your device. Works offline.',
        start_url: base,
        scope: base,
        display: 'standalone',
        orientation: 'any',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        categories: ['productivity', 'utilities'],
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The app shell, including the inference worker, is precached; ONNX Runtime's .wasm and
        // the models are cached by transformers.js itself when first used.
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        globIgnores: ['ort/**', 'pyodide/**'],
        // Python for notebooks: kept once fetched, so notebooks run offline.
        runtimeCaching: [
          {
            // A RegExp, not a function: the pattern is written into the service worker as text.
            urlPattern: new RegExp(`${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}pyodide/`),
            handler: 'CacheFirst',
            options: { cacheName: 'edgechat-pyodide', expiration: { maxEntries: 20 } },
          },
          {
            // Packages a notebook imported (numpy…), from Pyodide's CDN: kept, so they work offline too.
            urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/pyodide\//,
            handler: 'CacheFirst',
            options: { cacheName: 'edgechat-pyodide-packages', expiration: { maxEntries: 200 }, cacheableResponse: { statuses: [200] } },
          },
        ],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: 'index.html',
        // The live site's worker controls /edgechat/pr-preview/… too; let previews load their own app.
        navigateFallbackDenylist: isPreview ? [] : [/\/pr-preview\//],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
