import { useEffect } from 'preact/hooks';
import { requestPersistence, formatBytes } from '../llm/cache';
import { CATALOG } from '../llm/catalog';
import { recommendModel } from '../llm/device';
import { caps } from '../llm/engine';
import { refreshLibrary, storage } from '../llm/library';
import { settings } from '../settings';
import { ModelCard } from './ModelCard';
import { Page } from './Page';

export function ModelsView() {
  useEffect(() => {
    void refreshLibrary();
  }, []);
  const c = caps.value;
  const rec = c ? recommendModel(CATALOG, c, settings.value.preferCpu) : null;
  const st = storage.value;

  return (
    <Page title="Models">
      <section class="panel device" aria-labelledby="device-h">
        <h2 id="device-h">This device</h2>
        {c ? (
          <ul class="facts">
            <li>
              <strong>Acceleration:</strong>{' '}
              {c.webgpu ? `WebGPU${c.shaderF16 ? ' with 16-bit floats' : ''}` : 'none (WebAssembly on the CPU)'}
            </li>
            {c.memoryGB !== undefined && (
              <li>
                <strong>Memory:</strong> {c.memoryGB >= 8 ? '8 GB or more' : `about ${c.memoryGB} GB`}
              </li>
            )}
            {st && (
              <li>
                <strong>Storage:</strong> {formatBytes(st.usage)} used of {formatBytes(st.quota)} available
              </li>
            )}
          </ul>
        ) : (
          <p>Checking what this device can do…</p>
        )}
        {st && !st.persisted && (
          <div class="persist">
            <p class="hint">
              Browsers may clear downloaded models when space runs low. On iPhone and iPad, adding EdgeChat to your Home
              Screen protects them.
            </p>
            <button
              type="button"
              class="btn small"
              onClick={async () => {
                await requestPersistence();
                await refreshLibrary();
              }}
            >
              Keep my downloads
            </button>
          </div>
        )}
      </section>
      <p class="hint">
        Models download once from Hugging Face, then load from this device, even offline. Your chats never leave it.
      </p>
      <div class="model-list">
        {CATALOG.map((m) => (
          <ModelCard key={m.id} model={m} recommended={rec?.id === m.id} />
        ))}
      </div>
    </Page>
  );
}
