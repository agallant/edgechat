import { useEffect } from 'preact/hooks';
import { useRegisterSW } from 'virtual:pwa-register/preact';
import { generating } from '../llm/engine';

/**
 * Offers a reload when a new version has been downloaded. We ask rather than reload by ourselves
 * so a reply that's being written isn't cut off; the new version also takes over on next launch.
 */
export function UpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, reg) {
      // Look for updates hourly while the app stays open (installed apps can live for days).
      if (reg) setInterval(() => void reg.update().catch(() => undefined), 60 * 60 * 1000);
    },
  });

  useEffect(() => {
    if (!offlineReady) return;
    const t = setTimeout(() => setOfflineReady(false), 4000);
    return () => clearTimeout(t);
  }, [offlineReady, setOfflineReady]);

  if (!needRefresh && !offlineReady) return null;
  return (
    <div class="toast" role="status">
      {needRefresh ? (
        <>
          <span>A new version of EdgeChat is ready.</span>
          <button type="button" class="btn primary small" disabled={generating.value} onClick={() => updateServiceWorker(true)}>
            Reload
          </button>
          <button type="button" class="btn ghost small" onClick={() => setNeedRefresh(false)}>
            Later
          </button>
        </>
      ) : (
        <span>EdgeChat is ready to work offline.</span>
      )}
    </div>
  );
}
