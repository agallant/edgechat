import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { getArtifact, remove, save } from '../../artifacts/artifacts';
import type { Artifact } from '../../artifacts/store';
import { closeArtifact, openArtifact, setLeaveGuard } from '../nav';

/** Shown on the next artifact opened, e.g. after a conflict copy was made. */
export const notice = signal<string | null>(null);

/**
 * Edits made while a save turned into a conflict copy: the copy's view picks them up, so
 * nothing typed in the meantime is lost.
 */
/** What an editor changes in an artifact. */
type Editable = 'title' | 'content' | 'formats' | 'sheetName' | 'moreSheets';

let carried: { id: string; patch: Partial<Pick<Artifact, Editable>> } | null = null;

const SAVE_DELAY = 600;

export type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'error';

/**
 * Loads an artifact and saves it as it's edited: soon after each change, and at once when the
 * page is hidden or closed, the view goes away, or the person leaves it (Back, the sidebar, the
 * browser's back button). A save from a stale revision (another tab saved or deleted it first)
 * becomes a conflict copy, which then opens in its place.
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
  const saving = useRef<Promise<boolean> | null>(null);
  /** Set while a delete is in progress, so no save brings the artifact back. */
  const deleting = useRef(false);
  /** Called first by every flush, for a view whose editor holds back its last edits. */
  const beforeFlush = useRef<(() => void) | null>(null);

  useEffect(() => {
    notice.value = null;
    let live = true;
    getArtifact(id).then(
      (a) => {
        if (!live) return;
        const draft = carried?.id === id ? carried.patch : null;
        carried = null;
        const shown = a && draft ? { ...a, ...draft } : a;
        latest.current = shown ?? null;
        setDoc(shown ?? null);
        if (shown && draft) {
          dirty.current = true;
          setStatus('unsaved');
          timer.current = setTimeout(() => void flushRef.current(), SAVE_DELAY);
        }
      },
      () => live && setDoc(null),
    );
    return () => {
      live = false;
    };
  }, [id]);

  const flushRef = useRef<() => Promise<boolean>>(() => Promise.resolve(true));
  /** Flushes run one after another, so each one's answer covers every save before it. */
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));
  /**
   * Save now if anything changed. True when everything is saved and this artifact is still the
   * one open; false after a failed save (the draft is kept), a conflict copy or a delete.
   */
  const flush = (): Promise<boolean> => {
    const next = queue.current.then(flushNow, flushNow);
    queue.current = next;
    return next;
  };
  const flushNow = async (): Promise<boolean> => {
    try {
      beforeFlush.current?.();
    } catch {
      // The editor's last edits then arrive with its next change.
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await saving.current;
    // Edits typed while a save runs are saved too before this answers.
    for (;;) {
      const a = latest.current;
      if (!a || deleting.current) return false;
      if (!dirty.current) return true;
      if (!(await saveOnce(a))) return false;
    }
  };
  /** One save of `a`; true when it was saved here (not a conflict copy or a failure). */
  const saveOnce = (a: Artifact): Promise<boolean> => {
    dirty.current = false;
    setStatus('saving');
    const run = save(a).then(
      (r) => {
        if (r.kind === 'conflict') {
          const what = r.deleted ? 'deleted' : 'changed';
          // Edits made while this save ran go to the copy too.
          const now = latest.current;
          if (dirty.current && now) {
            const patch: Partial<Pick<Artifact, Editable>> = { content: now.content, formats: now.formats, sheetName: now.sheetName, moreSheets: now.moreSheets };
            if (now.title !== a.title) patch.title = now.title;
            carried = { id: r.copy.id, patch };
          }
          dirty.current = false;
          notice.value = `Another tab ${what} “${a.title}” while you were editing. Your version was saved as “${r.copy.title}”, open here.`;
          latest.current = null;
          openArtifact(r.copy.id);
          return false;
        }
        // Edits made while saving stay unsaved, on top of the new revision, for the next round.
        const now = latest.current;
        latest.current = now ? { ...now, rev: r.artifact.rev } : r.artifact;
        setStatus(dirty.current ? 'unsaved' : 'saved');
        return true;
      },
      (err: unknown) => {
        dirty.current = true;
        setStatus('error');
        setMessage(err instanceof Error ? err.message : "Couldn't save on this device. Export it to keep it.");
        return false;
      },
    );
    saving.current = run;
    return run;
  };
  flushRef.current = flush;

  const change = (patch: Partial<Pick<Artifact, Editable>>) => {
    if (!latest.current) return;
    latest.current = { ...latest.current, ...patch };
    // A new title changes what an outline was written for, so it counts too.
    if (patch.content !== undefined || patch.title !== undefined) setVersion((v) => v + 1);
    dirty.current = true;
    setStatus('unsaved');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current(), SAVE_DELAY);
  };

  // Leaving by the sidebar or the browser's back button saves first, like the Back button. An
  // artifact deleted or replaced by its conflict copy has nothing left to save here.
  useEffect(() => setLeaveGuard(() => (latest.current ? flushRef.current() : Promise.resolve(true))), []);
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

  /**
   * Delete it, once the person confirms. The draft stays until the delete has worked, so a
   * failed delete loses nothing.
   */
  const deleteIt = async (title: string): Promise<void> => {
    if (!confirm(`Delete “${title}” from this device?`)) return;
    deleting.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await saving.current;
    try {
      await remove(id);
    } catch {
      deleting.current = false;
      setMessage("Couldn't delete it on this device.");
      if (dirty.current) timer.current = setTimeout(() => void flushRef.current(), SAVE_DELAY);
      return;
    }
    latest.current = null;
    dirty.current = false;
    closeArtifact();
  };

  return { doc, status, message, setMessage, version, latest, change, flush, deleteIt, beforeFlush };
}
