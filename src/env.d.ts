/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/preact" />

/** Commit the build came from ("dev" locally). */
declare const __BUILD_SHA__: string;
/** "main", "PR #N", "ci" or "local". */
declare const __BUILD_LABEL__: string;
