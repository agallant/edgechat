import type { CatalogModel } from '../llm/catalog';
import { formatBytes } from '../llm/cache';
import { rateModel, type DeviceCaps } from '../llm/device';
import { caps, engine, loadModel, planForDevice } from '../llm/engine';
import { downloaded, refreshLibrary, removeModel } from '../llm/library';
import { settings, updateSettings } from '../settings';
import { DownloadIcon, TrashIcon } from './icons';

const FIT_LABEL = { good: 'Runs well here', heavy: 'Heavy for this device', unsupported: "Won't run here" } as const;

export async function useModel(id: string): Promise<void> {
  updateSettings({ lastModelId: id });
  try {
    await loadModel(id, settings.value.preferCpu);
  } catch {
    // The engine state carries the error for the UI.
  }
  await refreshLibrary();
}

export function ModelCard({ model, recommended }: { model: CatalogModel; recommended?: boolean }) {
  const c = caps.value as DeviceCaps | null;
  const preferCpu = settings.value.preferCpu;
  const plan = c ? planForDevice(model, c, preferCpu) : null;
  const fit = c ? rateModel(model, c, preferCpu) : 'good';
  const cached = downloaded.value.get(model.id);
  // Files from an interrupted download take space but can't run offline until they're finished.
  const ready = !!cached && !!plan && cached.complete.includes(plan.variant.dtype);
  const partial = !!cached && !ready;
  const s = engine.value;
  const isActive = s.kind === 'ready' && s.modelId === model.id;
  const isLoading = s.kind === 'loading' && s.modelId === model.id;
  const failed = s.kind === 'error' && s.modelId === model.id ? s.message : null;
  const busy = s.kind === 'loading';
  const pct = isLoading && s.total > 0 ? Math.min(100, Math.round((s.loaded / s.total) * 100)) : null;
  const size = plan ? `${plan.variant.sizeMB >= 1000 ? (plan.variant.sizeMB / 1000).toFixed(1) + ' GB' : plan.variant.sizeMB + ' MB'}` : '—';
  const titleId = `model-${model.id.replace(/\W/g, '-')}`;

  return (
    <article class={`model-card${isActive ? ' active' : ''}`} aria-labelledby={titleId}>
      <div class="model-head">
        <h3 id={titleId}>{model.name}</h3>
        {recommended && <span class="badge accent">Recommended</span>}
        {isActive && <span class="badge ok">In use</span>}
      </div>
      <p class="model-blurb">{model.blurb}</p>
      <ul class="model-facts" aria-label="Details">
        <li>{model.params} params</li>
        <li>
          {ready && cached
            ? `${formatBytes(cached.bytes)} on device`
            : partial && cached
              ? `${formatBytes(cached.bytes)} of ${size} downloaded`
              : `${size} download`}
        </li>
        {plan && <li>{plan.backend === 'webgpu' ? 'GPU' : 'CPU'}</li>}
        <li class={`fit ${fit}`}>{FIT_LABEL[fit]}</li>
        {model.tags.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      {isLoading && (
        <div class="progress" role="progressbar" aria-label={`Loading ${model.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
          <div class="bar" style={{ width: `${pct ?? 5}%` }} />
          <span class="progress-label">
            {s.message}
            {pct !== null && s.total > 0 ? ` ${pct}% of ${formatBytes(s.total)}` : ''}
          </span>
        </div>
      )}
      {failed && (
        <p class="msg-error" role="alert">
          Couldn't start: {failed}
        </p>
      )}
      <div class="model-actions">
        {!isActive && (
          <button
            type="button"
            class={recommended || ready ? 'btn primary' : 'btn'}
            disabled={busy || fit === 'unsupported'}
            onClick={() => useModel(model.id)}
          >
            {ready ? (
              'Use'
            ) : (
              <>
                <DownloadIcon size={18} /> {partial ? 'Finish download' : 'Download & use'}
              </>
            )}
          </button>
        )}
        {cached && (
          <button
            type="button"
            class="btn ghost"
            disabled={isLoading}
            onClick={() => {
              if (confirm(`Delete ${model.name} from this device? You can download it again later.`)) {
                void removeModel(model.id);
              }
            }}
          >
            <TrashIcon size={18} /> Delete
          </button>
        )}
        <span class="license">{model.license}</span>
      </div>
    </article>
  );
}
