import { useEffect, useState } from 'preact/hooks';
import { collections, openCollection } from '../zim/collections';
import { articleText } from '../zim/text';
import { article } from './nav';
import { Page } from './Page';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; title: string; from: string; paragraphs: string[] }
  | { kind: 'error'; message: string };

/**
 * An article from an offline collection, opened from a source under an answer. Shown as plain
 * paragraphs: the collection's HTML is never put into the page, so nothing in it can run, load
 * or link anywhere.
 */
export function ArticleView() {
  const ref = article.value;
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    const c = ref && collections.value.find((x) => x.id === ref.collection);
    if (!ref || !c) {
      setState({ kind: 'error', message: 'This article’s collection isn’t on this device any more.' });
      return;
    }
    (async () => {
      const zim = await openCollection(c);
      const entry = await zim.findByPath(ref.path);
      if (!entry || entry.mime !== 'text/html') throw new Error('This article isn’t in the collection.');
      const html = new TextDecoder().decode((await zim.read(entry)).data);
      const text = articleText(html, 200_000);
      return { title: entry.title, from: c.title, paragraphs: text.split('\n\n') };
    })().then(
      (a) => live && setState({ kind: 'ready', ...a }),
      (err: unknown) => live && setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      live = false;
    };
  }, [ref?.collection, ref?.path]);

  return (
    <Page title={state.kind === 'ready' ? state.title : 'Article'}>
      {state.kind === 'loading' && <p class="hint">Opening…</p>}
      {state.kind === 'error' && (
        <p class="msg-error" role="alert">
          {state.message}
        </p>
      )}
      {state.kind === 'ready' && (
        <article class="panel article">
          <p class="note-meta">From {state.from}, offline</p>
          {state.paragraphs.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </article>
      )}
    </Page>
  );
}
