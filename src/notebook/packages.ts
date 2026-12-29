/** Notebook packages: downloaded from Pyodide's CDN the first time a cell imports them. */

/** Where Pyodide's packages for this version are served (jsDelivr, as Pyodide's own docs use). */
export function packageBaseUrl(version: string): string {
  return `https://cdn.jsdelivr.net/pyodide/v${version}/full/`;
}

/** The packages named in a Pyodide progress message: "Loading numpy, pandas" → ["numpy", "pandas"]. */
export function packageNames(message: string): string[] {
  const m = /^Loading (.+)$/.exec(message.trim());
  if (!m?.[1]) return [];
  return m[1]
    .split(/,\s*|\s+and\s+/)
    .map((s) => s.trim())
    .filter((s) => /^[\w.-]+$/.test(s));
}

/** What a cell says when its packages couldn't be downloaded. */
export function packagesFailed(names: string[], errors: string[], online: boolean): string {
  const what = names.length ? names.join(', ') : 'the packages this cell imports';
  if (!online) {
    return `Couldn’t download ${what}: you’re offline. A package is downloaded the first time a notebook imports it, then kept on this device.`;
  }
  // Pyodide can report a heading and then its cause: keep each distinct message.
  const why = [...new Set(errors.map((e) => e.trim()).filter(Boolean))].join(' ');
  return `Couldn’t download ${what} from Pyodide’s package server. ${why}`.trim();
}

/** A cell's result after its packages failed to download: the reason goes first if a module is missing. */
export function withDownloadError<T extends { error: string | null; importError?: boolean }>(result: T, reason: string): T {
  if (!result.error || !result.importError) return result;
  return { ...result, error: `${reason}\n\n${result.error}` };
}

/** Status for a cell whose packages are downloading. */
export function packagesStatus(names: string[]): string {
  return `Downloading ${names.join(', ')} (the first time only)…`;
}

/** Modules whose package on PyPI has another name. (A Map, so a module named `toString` is just a name.) */
const PYPI = new Map<string, string>(Object.entries({
  Bio: 'biopython',
  bs4: 'beautifulsoup4',
  cv2: 'opencv-python',
  dateutil: 'python-dateutil',
  docx: 'python-docx',
  jwt: 'pyjwt',
  mpl_toolkits: 'matplotlib',
  PIL: 'pillow',
  pptx: 'python-pptx',
  pywt: 'PyWavelets',
  sklearn: 'scikit-learn',
  skimage: 'scikit-image',
  yaml: 'pyyaml',
}));

/** The PyPI packages that provide these modules, for a script's dependencies. */
export function pypiPackages(modules: string[]): string[] {
  return [...new Set(modules.map((m) => PYPI.get(m) ?? m))].sort((a, b) => a.localeCompare(b));
}
