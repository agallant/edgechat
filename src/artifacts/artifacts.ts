import { signal } from '@preact/signals';
import {
  deleteArtifact,
  getArtifact,
  importArtifacts,
  listArtifacts,
  newDoc,
  parseArtifacts,
  saveArtifact,
  toExport,
  type Artifact,
  type ArtifactExport,
  type ArtifactKind,
  type SaveResult,
} from './store';

/** Every artifact on the device, newest first, without waiting on the editor. */
export const artifacts = signal<Artifact[]>([]);
export const artifactsError = signal<string | null>(null);

const channel: BroadcastChannel | null =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('edgechat-artifacts') : null;
channel?.addEventListener('message', () => void loadArtifacts());

function announce(): void {
  try {
    channel?.postMessage('changed');
  } catch {
    // Other tabs catch up when they next load.
  }
}

export async function loadArtifacts(): Promise<void> {
  try {
    artifacts.value = await listArtifacts();
    artifactsError.value = null;
  } catch {
    artifactsError.value = "Your artifacts couldn't be read on this device.";
  }
}

function put(a: Artifact): void {
  artifacts.value = [a, ...artifacts.value.filter((x) => x.id !== a.id)].sort((x, y) => y.updatedAt - x.updatedAt);
}

/** What a sheet file keeps besides its first sheet's CSV. */
export type SheetExtras = Partial<Pick<Artifact, 'formats' | 'sheetName' | 'moreSheets'>>;

export async function createDoc(title?: string, content?: string, kind: ArtifactKind = 'doc', sheet?: SheetExtras): Promise<Artifact> {
  const doc = newDoc(title, content, Date.now(), kind);
  const extras: SheetExtras = {};
  if (kind === 'sheet' && sheet) {
    if (sheet.formats) extras.formats = sheet.formats;
    if (sheet.sheetName) extras.sheetName = sheet.sheetName;
    if (sheet.moreSheets?.length) extras.moreSheets = sheet.moreSheets;
  }
  const r = await saveArtifact({ ...doc, ...extras });
  if (r.kind !== 'saved') throw new Error('Could not create the document.');
  put(r.artifact);
  announce();
  return r.artifact;
}

/** Save an edited artifact; a conflict copy, if another tab saved it meanwhile, joins the list. */
export async function save(a: Artifact): Promise<SaveResult> {
  const r = await saveArtifact(a);
  put(r.kind === 'saved' ? r.artifact : r.copy);
  announce();
  return r;
}

export async function duplicate(id: string): Promise<Artifact | null> {
  const a = await getArtifact(id);
  if (!a) return null;
  return createDoc(`${a.title} (copy)`, a.content, a.kind, a);
}

export async function remove(id: string): Promise<void> {
  await deleteArtifact(id);
  artifacts.value = artifacts.value.filter((a) => a.id !== id);
  announce();
}

/** Every artifact for a backup file, or null if they couldn't be read. */
export async function exportArtifacts(): Promise<ArtifactExport[] | null> {
  try {
    return (await listArtifacts()).map(toExport);
  } catch {
    return null;
  }
}

/**
 * Add the artifacts in a backup file's `artifacts` field. Returns how many were added or updated,
 * and how many it couldn't read (damaged, or of a kind this version doesn't know), so the restore
 * can say so rather than drop them silently.
 */
export async function importBackup(value: unknown): Promise<{ added: number; skipped: number }> {
  const items = parseArtifacts(value);
  const skipped = Array.isArray(value) ? value.length - items.length : 0;
  const added = await importArtifacts(items);
  if (added) {
    await loadArtifacts();
    announce();
  }
  return { added, skipped };
}

export { getArtifact };
