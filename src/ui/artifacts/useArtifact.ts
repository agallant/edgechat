import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { getArtifact, save } from '../../artifacts/artifacts';
import type { Artifact } from '../../artifacts/store';
import { openArtifact } from '../nav';

/** Shown on the next artifact opened, e.g. after a conflict copy was made. */
export const notice = signal<string | null>(null);

const SAVE_DELAY = 600;

export type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'error';

/**
 * Loads an artifact and saves it as it's edited: soon after each change, and at once when the
 * page is hidden or closed, or the editor goes away. A save from a stale revision (another tab
 * saved first) becomes a conflict copy, which then opens in its place.
 */
export function useArtifact(id: string) {
  const [doc, setDoc] = useState<Artifact | null | undefined>(undefined);
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [message, setMessage] = useState<string | null>(notice.value);
  /** Counts changes to the content, so views can react to typing (e.g. drop a suggestion). */
  const [version, setVersion] = useState(0);
  const latest = useRef<Artifact | null>(null);
  /** Changed since the last save started. A ref, so a delayed save never reads a stale status. */
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<void> | null>(null);

  useEffect(() => {
    notice.value = null;
    let live = true;
    getArtifact(id).then(
      (a) => {
        if (!live) return;
        latest.current = a ?? null;
        setDoc(a ?? null);
      },
      () => live && setDoc(null),
    );
    return () => {
      live = false;
    };
  }, [id]);

  const flushRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const flush = async (): Promise<void> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await saving.current;
    const a = latest.current;
    if (!a || !dirty.current) return;
    dirty.current = false;
    setStatus('saving');
    const run = save(a).then(
      (r) => {
        if (r.kind === 'conflict') {
          notice.value = `Another tab changed “${a.title}” while you were editing. Your version was saved as “${r.copy.title}”, open here.`;
          latest.current = null;
          openArtifact(r.copy.id);
          return;
        }
        // Edits made while saving stay unsaved, on top of the new revision.
        const now = latest.current;
        latest.current = now ? { ...now, rev: r.artifact.rev } : r.artifact;
        if (dirty.current) {
          setStatus('unsaved');
          if (!timer.current) timer.current = setTimeout(() => void flushRef.current(), SAVE_DELAY);
        } else setStatus('saved');
      },
      (err: unknown) => {
        dirty.current = true;
        setStatus('error');
        setMessage(err instanceof Error ? err.message : "Couldn't save on this device. Export it to keep it.");
      },
    );
    saving.current = run;
    await run;
  };
  flushRef.current = flush;

  const change = (patch: Partial<Pick<Artifact, 'title' | 'content'>>) => {
    if (!latest.current) return;
    latest.current = { ...latest.current, ...patch };
    if (patch.content !== undefined) setVersion((v) => v + 1);
    dirty.current = true;
    setStatus('unsaved');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current(), SAVE_DELAY);
  };

  useEffect(() => {
    const now = () => void flushRef.current();
    const hidden = () => document.visibilityState === 'hidden' && now();
    window.addEventListener('pagehide', now);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', now);
      document.removeEventListener('visibilitychange', hidden);
      now();
    };
  }, []);

  /** Stop saving (the artifact is being deleted). */
  const forget = () => {
    latest.current = null;
    dirty.current = false;
    if (timer.current) clearTimeout(timer.current);
  };

  return { doc, status, message, setMessage, version, latest, change, flush, forget };
}
