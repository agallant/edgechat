import { useState } from 'preact/hooks';
import { reducedModels, resetBudget } from '../llm/budget';
import { exportChats, loadConversations, removeAllConversations } from '../chat/session';
import { importConversations, parseExport } from '../chat/store';
import { exportNotes, importNotes } from '../notes/notes';
import { parseNotes } from '../notes/store';
import type { ToolSettings } from '../onebox/router';
import { DEFAULT_SYSTEM_PROMPT, settings, updateSettings, type Theme } from '../settings';
import { Page } from './Page';

const TOOLS: { key: keyof ToolSettings; name: string; detail: string }[] = [
  {
    key: 'offline',
    name: 'Calculator, conversions, dates and dice',
    detail:
      'Answered on this device, exactly, without the model. The time in a town this device doesn’t know is looked up on Open-Meteo, and only while Weather is on.',
  },
  {
    key: 'weather',
    name: 'Weather',
    detail:
      'Sends the place name (or, if you allow it, your approximate location) to Open-Meteo. Also looks up time zones for towns this device doesn’t know.',
  },
  { key: 'currency', name: 'Exchange rates', detail: 'Sends the two currency codes to Frankfurter (ECB rates).' },
  { key: 'dictionary', name: 'Definitions', detail: 'Sends the word to the Free Dictionary API.' },
  {
    key: 'wikipedia',
    name: 'Wikipedia for factual questions',
    detail: 'Sends the search phrase (not your chat) to Wikipedia, and the model answers from the articles.',
  },
  { key: 'notes', name: 'Your notes', detail: 'Searched on this device. Nothing is sent anywhere.' },
];


function download(name: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SettingsView() {
  const s = settings.value;
  const [note, setNote] = useState('');

  const doExport = async () => {
    try {
      const notes = await exportNotes();
      const file = { ...(await exportChats()), notes: notes ?? [] };
      download(`edgechat-${new Date().toISOString().slice(0, 10)}.json`, file);
      setNote(
        notes === null
          ? "Exported your chats. Your saved notes couldn't be read, so they aren't in this file."
          : notes.length
            ? 'Exported your chats and notes.'
            : 'Exported your chats.',
      );
    } catch (err) {
      setNote(err instanceof Error ? `Export failed: ${err.message}` : 'Export failed.');
    }
  };

  const doImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const json: unknown = JSON.parse(await file.text());
      const added = await importConversations(parseExport(json));
      await loadConversations();
      const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
      try {
        const notesAdded = await importNotes(parseNotes((json as { notes?: unknown }).notes));
        setNote(`Imported ${plural(added, 'chat')}${notesAdded ? ` and ${plural(notesAdded, 'note')}` : ''}.`);
      } catch (err) {
        // The chats are in already: say so, along with what went wrong with the notes.
        setNote(`Imported ${plural(added, 'chat')}. ${err instanceof Error ? err.message : 'Your notes could not be imported.'}`);
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Import failed.');
    }
  };

  const doClear = async () => {
    if (!confirm('Delete all chats on this device? This cannot be undone.')) return;
    try {
      await removeAllConversations();
      setNote('All chats deleted.');
    } catch (err) {
      const why = err instanceof Error ? ` (${err.message})` : '';
      setNote(`Couldn't delete the chats stored on this device${why}. They may come back after a reload. Try again.`);
    }
  };

  return (
    <Page title="Settings">
      <section class="panel" aria-labelledby="set-model">
        <h2 id="set-model">Assistant</h2>
        <label class="field">
          <span>System prompt</span>
          <textarea
            rows={4}
            value={s.systemPrompt}
            onChange={(e) => updateSettings({ systemPrompt: e.currentTarget.value })}
          />
        </label>
        {s.systemPrompt !== DEFAULT_SYSTEM_PROMPT && (
          <button type="button" class="link-btn" onClick={() => updateSettings({ systemPrompt: DEFAULT_SYSTEM_PROMPT })}>
            Reset to default
          </button>
        )}
        <label class="field">
          <span>
            Creativity (temperature): <output>{s.temperature.toFixed(1)}</output>
          </span>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.1}
            value={s.temperature}
            onInput={(e) => updateSettings({ temperature: Number(e.currentTarget.value) })}
          />
          <small>0 gives the same, most likely answer every time; higher is more varied.</small>
        </label>
        <label class="field">
          <span>
            Longest reply: <output>{s.maxNewTokens}</output> tokens
          </span>
          <input
            type="range"
            min={64}
            max={2048}
            step={64}
            value={s.maxNewTokens}
            onInput={(e) => updateSettings({ maxNewTokens: Number(e.currentTarget.value) })}
          />
        </label>
        <PromptSizes />
        <label class="check">
          <input
            type="checkbox"
            checked={s.preferCpu}
            onChange={(e) => updateSettings({ preferCpu: e.currentTarget.checked })}
          />
          <span>
            Run models on the CPU even when a GPU is available
            <small>Slower, but can help if a model gives garbled replies or crashes on your GPU. Applies the next time a model loads.</small>
          </span>
        </label>
      </section>

      <section class="panel" aria-labelledby="set-tools">
        <h2 id="set-tools">Smart answers</h2>
        <p>
          Some questions are better answered by plain code or a public service than by a small model. EdgeChat spots
          them and answers directly. Online lookups only happen when you ask that kind of question, go straight from
          your browser to the service, and need no account.
        </p>
        <div class="tool-list">
          {TOOLS.map((t) => (
            <label class="check" key={t.key}>
              <input
                type="checkbox"
                checked={s.tools[t.key]}
                onChange={(e) => updateSettings({ tools: { ...s.tools, [t.key]: e.currentTarget.checked } })}
              />
              <span>
                {t.name}
                <small>{t.detail}</small>
              </span>
            </label>
          ))}
        </div>
      </section>

      <section class="panel" aria-labelledby="set-look">
        <h2 id="set-look">Appearance</h2>
        <fieldset class="segmented">
          <legend>Theme</legend>
          {(['system', 'light', 'dark'] as Theme[]).map((t) => (
            <label key={t}>
              <input type="radio" name="theme" value={t} checked={s.theme === t} onChange={() => updateSettings({ theme: t })} />
              <span>{t === 'system' ? 'Match device' : t === 'light' ? 'Light' : 'Dark'}</span>
            </label>
          ))}
        </fieldset>
      </section>

      <section class="panel" aria-labelledby="set-data">
        <h2 id="set-data">Your data</h2>
        <p>
          Chats are stored only in this browser. Safari can clear a site's data if you don't visit for a while, so
          export anything you want to keep.
        </p>
        <div class="row">
          <button type="button" class="btn" onClick={doExport}>
            Export chats
          </button>
          <label class="btn file-btn">
            Import chats
            <input type="file" accept="application/json,.json" onChange={(e) => doImport(e.currentTarget.files?.[0])} />
          </label>
          <button type="button" class="btn danger" onClick={doClear}>
            Delete all chats
          </button>
        </div>
        <p class="status" role="status">
          {note}
        </p>
      </section>

      <section class="panel" aria-labelledby="set-about">
        <h2 id="set-about">About</h2>
        <p>
          EdgeChat runs open-weight language models in your browser with{' '}
          <a href="https://huggingface.co/docs/transformers.js" target="_blank" rel="noopener noreferrer">
            transformers.js
          </a>
          . There's no account and no server: model files come from Hugging Face once, and your chats stay on this
          device. The only other requests are the smart-answer lookups above.
        </p>
        <p class="build">
          Build {__BUILD_LABEL__} · {__BUILD_SHA__.slice(0, 7)}
        </p>
      </section>
    </Page>
  );
}

/** Models given shorter prompts after a reply was cut off, with a way back to full size. */
function PromptSizes() {
  const [reduced, setReduced] = useState(reducedModels);
  const names = Object.keys(reduced);
  if (!names.length) return null;
  const reset = () => {
    resetBudget();
    setReduced({});
  };
  return (
    <div class="field">
      <span>Shorter prompts</span>
      <small>
        After a reply was cut off, probably because the page ran out of memory, these models are given less of the
        chat at a time: {names.map((n) => `${n} (${Math.round(reduced[n]! * 100)}%)`).join(', ')}.
      </small>
      <button type="button" class="link-btn" onClick={reset}>
        Back to full size
      </button>
    </div>
  );
}
