import { describe, expect, it } from 'vitest';
import { packageBaseUrl, packageNames, packagesFailed, packagesStatus, pypiPackages, withDownloadError } from '../src/notebook/packages';

describe('notebook packages', () => {
  it('points at the CDN folder for this Pyodide version', () => {
    expect(packageBaseUrl('314.0.8')).toBe('https://cdn.jsdelivr.net/pyodide/v314.0.8/full/');
  });

  it('reads the packages from Pyodide’s progress messages', () => {
    expect(packageNames('Loading numpy')).toEqual(['numpy']);
    expect(packageNames('Loading numpy, pandas, python-dateutil')).toEqual(['numpy', 'pandas', 'python-dateutil']);
    expect(packageNames('Loaded numpy')).toEqual([]);
    expect(packageNames('No new packages to load')).toEqual([]);
  });

  it('says why a package couldn’t be downloaded, offline or not', () => {
    expect(packagesFailed(['numpy'], ['Failed to fetch'], false)).toMatch(/Couldn’t download numpy: you’re offline\. .*kept on this device/);
    expect(packagesFailed(['numpy'], ['Failed to fetch'], true)).toBe('Couldn’t download numpy from Pyodide’s package server. Failed to fetch');
    expect(packagesFailed([], [], false)).toMatch(/^Couldn’t download the packages this cell imports/);
    expect(packagesStatus(['numpy', 'pandas'])).toBe('Downloading numpy, pandas (the first time only)…');
    // A heading and its cause are both kept, once each.
    expect(packagesFailed(['numpy'], ['Failed to load numpy', 'HTTP 503', 'HTTP 503'], true)).toBe(
      'Couldn’t download numpy from Pyodide’s package server. Failed to load numpy HTTP 503',
    );
  });

  it('runs the cell anyway, and explains a missing module by the failed download', () => {
    const ok = { stdout: 'fallback', output: null, error: null };
    expect(withDownloadError(ok, 'offline')).toBe(ok);
    const other = { stdout: '', output: null, error: 'ZeroDivisionError: division by zero' };
    expect(withDownloadError(other, 'offline')).toBe(other);
    // Only the error's type counts, not words in its message.
    const mentions = { stdout: '', output: null, error: 'ValueError: ImportError fallback is disabled' };
    expect(withDownloadError(mentions, 'offline')).toBe(mentions);
    const missing = { stdout: '', output: null, error: "ModuleNotFoundError: No module named 'numpy'", importError: true };
    expect(withDownloadError(missing, 'offline').error).toBe("offline\n\nModuleNotFoundError: No module named 'numpy'");
  });

  it('names the PyPI package for each module, once each', () => {
    expect(pypiPackages(['sklearn', 'numpy', 'PIL', 'mpl_toolkits', 'matplotlib'])).toEqual(['matplotlib', 'numpy', 'pillow', 'scikit-learn']);
    expect(pypiPackages(['pywt'])).toEqual(['PyWavelets']);
    // Names that happen to be properties of every object stay names.
    expect(pypiPackages(['numpy', 'toString', 'constructor'])).toEqual(['constructor', 'numpy', 'toString']);
  });
});
