import type { CatalogModel, ModelVariant } from './catalog';

export type Backend = 'webgpu' | 'wasm';

export interface DeviceCaps {
  webgpu: boolean;
  /** GPU supports 16-bit floats in shaders (needed for q4f16 weights). */
  shaderF16: boolean;
  /** navigator.deviceMemory in GB (Chromium only, capped at 8); undefined when unknown. */
  memoryGB?: number;
  mobile: boolean;
  /** Safari before 26 has no WebGPU and needs the plain WebAssembly build. */
  oldSafari: boolean;
}

export type Fit = 'good' | 'heavy' | 'unsupported';

export interface ModelPlan {
  backend: Backend;
  variant: ModelVariant;
}

/** Which backend and weights to use for a model on this device, or null if it can't run. */
export function planFor(model: CatalogModel, caps: DeviceCaps, preferCpu = false): ModelPlan | null {
  if (caps.webgpu && !preferCpu) {
    const gpu = caps.shaderF16
      ? (model.webgpu ?? model.webgpuNoF16)
      : (model.webgpuNoF16 ?? (model.webgpu && !needsF16(model.webgpu) ? model.webgpu : undefined));
    if (gpu) return { backend: 'webgpu', variant: gpu };
    // A model whose only GPU weights need f16 can still run on the CPU build when it has one.
  }
  if (model.wasm) return { backend: 'wasm', variant: model.wasm };
  return null;
}

function needsF16(variant: ModelVariant): boolean {
  return variant.dtype === 'q4f16' || variant.dtype === 'fp16';
}

/** Memory budget we're comfortable using for a model on this device, in GB. */
export function memoryBudgetGB(caps: DeviceCaps): number {
  // iOS doesn't expose deviceMemory and kills tabs well before physical RAM runs out.
  if (caps.mobile) return Math.min(caps.memoryGB ?? 4, 6) * 0.35;
  return (caps.memoryGB ?? 8) * 0.5;
}

/** How well a model suits this device. */
export function rateModel(model: CatalogModel, caps: DeviceCaps, preferCpu = false): Fit {
  const plan = planFor(model, caps, preferCpu);
  if (!plan) return 'unsupported';
  const budget = memoryBudgetGB(caps);
  // A phone's budget is a guess (iOS doesn't say how much memory it has, and big iPads have
  // plenty): a model up to twice over it is offered as heavy rather than ruled out.
  if (model.memoryGB > budget * (caps.mobile ? 2 : 1.5)) return 'unsupported';
  if (model.memoryGB > budget) return 'heavy';
  // On the CPU, generation speed falls off quickly with size.
  if (plan.backend === 'wasm' && caps.mobile && model.memoryGB > 1) return 'heavy';
  if (plan.backend === 'wasm' && model.memoryGB > 2) return 'heavy';
  return 'good';
}

/**
 * The model to suggest first: the most capable one that fits comfortably and, on a CPU or a
 * phone, still answers at a readable speed. When nothing fits comfortably, the smallest model
 * that runs at all; null when none can run here.
 */
export function recommendModel(
  catalog: readonly CatalogModel[],
  caps: DeviceCaps,
  preferCpu = false,
): CatalogModel | null {
  const fits = catalog.filter((m) => rateModel(m, caps, preferCpu) === 'good');
  if (!fits.length) {
    const heavy = catalog.filter((m) => rateModel(m, caps, preferCpu) === 'heavy');
    return heavy.length ? heavy.reduce((best, m) => (m.memoryGB < best.memoryGB ? m : best)) : null;
  }
  // Also keep the first download reasonable: people can pick a bigger model once they've tried one.
  // On a phone or tablet, suggest only what has room to spare with a Wikipedia answer: iOS closes
  // a tab that asks for too much without warning, at a limit it doesn't publish.
  const gpu = caps.webgpu && !preferCpu;
  const cap = caps.mobile ? 0.8 : gpu ? 2 : 1.4;
  const within = fits.filter((m) => m.memoryGB <= cap);
  const pool = within.length ? within : fits;
  return pool.reduce((best, m) => (m.memoryGB > best.memoryGB ? m : best));
}

export function isMobileUA(ua: string, maxTouchPoints: number): boolean {
  if (/Android|iPhone|iPod|Mobile|Silk/i.test(ua)) return true;
  // iPadOS reports itself as a Mac.
  return /Macintosh/.test(ua) && maxTouchPoints > 1;
}

export function isOldSafari(ua: string, vendor: string): boolean {
  const safari =
    vendor.includes('Apple') &&
    !/CriOS|FxiOS|EdgiOS|OPiOS|mercury|brave/i.test(ua) &&
    !ua.includes('Chrome') &&
    !ua.includes('Android');
  const version = ua.match(/Version\/(\d+)/);
  return safari && !!version && Number(version[1]) < 26;
}

/** Probe the browser. Works in a window or a worker. */
export async function detectCaps(): Promise<DeviceCaps> {
  const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { mobile?: boolean } };
  const ua = nav.userAgent;
  const caps: DeviceCaps = {
    webgpu: false,
    shaderF16: false,
    memoryGB: nav.deviceMemory,
    mobile: nav.userAgentData?.mobile ?? isMobileUA(ua, nav.maxTouchPoints ?? 0),
    oldSafari: isOldSafari(ua, nav.vendor ?? ''),
  };
  try {
    const adapter = await nav.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (adapter) {
      caps.webgpu = true;
      caps.shaderF16 = adapter.features.has('shader-f16');
    }
  } catch {
    // No usable GPU: stay on WebAssembly.
  }
  return caps;
}
