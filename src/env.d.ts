/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/preact" />

/** Commit the build came from ("dev" locally). */
declare const __BUILD_SHA__: string;
/** The Pyodide version bundled in pyodide/, which names its packages' folder on the CDN. */
declare const __PYODIDE_VERSION__: string;
/** "main", "PR #N", "ci" or "local". */
declare const __BUILD_LABEL__: string;
