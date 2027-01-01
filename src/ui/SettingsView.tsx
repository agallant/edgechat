import { useEffect, useState } from 'preact/hooks';
import { artifacts, exportArtifacts, importBackup, loadArtifacts } from '../artifacts/artifacts';
import { backupAge, backupDue, backupSettings, keepStorage, lastBackup, markBackedUp, restoredSettings, storageKept } from '../backup';
import { reduced, resetBudget } from '../llm/budget';
import { systemPromptFor, systemRoom } from '../chat/active-prompt';
import { announceImport, budget, conversations, exportChats, loadConversations, removeAllConversations, storedChatsRead } from '../chat/session';
import { importConversations, parseExport } from '../chat/store';
import { exportNotes, importNotes, notes as allNotes } from '../notes/notes';
import { parseNotes } from '../notes/store';
import type { ToolSettings } from '../onebox/router';
import { DEFAULT_SYSTEM_PROMPT, settings, updateSettings, type Theme } from '../settings';
import { Page } from './Page';

const TOOLS: { key: keyof ToolSettings; name: string; detail: string }[] = [
  {
    key: 'offline',
    name: 'Calculator, conversions, dates, lists, money, colors, number and text tools, and dice',
    detail:
      'Answered on this device, exactly, without the model. The time in a town this device doesn’t know is looked up on Open-Meteo, and only while Weather is on.',
  },
  {
    key: 'weather',
    name: 'Weather',
    detail:
      'Sends the place name (or, if you allow it, your approximate location) to Open-Meteo, for the forecast, air quality and sea conditions. Also looks up time zones for towns this device doesn’t know.',
  },
  { key: 'currency', name: 'Exchange rates', detail: 'Sends the two currency codes to Frankfurter (ECB rates).' },
  { key: 'dictionary', name: 'Definitions', detail: 'Sends the word to the Free Dictionary API.' },
  { key: 'holidays', name: 'Public holidays', detail: 'Sends the country code and year to Nager.Date.' },
  {
    key: 'earthquakes',
    name: 'Earthquakes',
    detail: 'Asks the USGS for recent earthquakes worldwide, or near a place (found on Open-Meteo while Weather is on; only its coordinates go to the USGS).',
  },
  { key: 'books', name: 'Books', detail: 'Sends the title, author or ISBN to Open Library.' },
  { key: 'papers', name: 'Papers by DOI', detail: 'Sends the DOI (like “10.1038/nature14539”) to Crossref.' },
  { key: 'crypto', name: 'Crypto prices', detail: 'Sends the coin and currency (like “bitcoin” and “usd”) to CoinGecko.' },
  {
    key: 'wikidata',
    name: 'Facts from Wikidata',
    detail: 'For populations, capitals, heights, birthdays and the like: sends the subject’s name (like “France”) to Wikidata. When it has no answer, the question goes on as without it: to Wikipedia or your offline collections when they’re on, otherwise to the model.',
  },
  {
    key: 'wikipedia',
    name: 'Wikipedia for factual questions',
    detail:
      'Sends the search phrase (not your chat) to Wikipedia, and the model answers from the articles. With offline collections, choose where to look under Knowledge.',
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

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

export function SettingsView() {
  const s = settings.value;
  const [note, setNote] = useState('');
  const [last, setLast] = useState(lastBackup);
  const [kept, setKept] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    void storageKept().then(setKept);
    // Artifacts load with their own screen; the reminder needs to know about them here too.
    loadArtifacts().catch(() => undefined);
  }, []);
  const hasData = conversations.value.length > 0 || allNotes.value.length > 0 || artifacts.value.length > 0;

  const askToKeep = async () => {
    const ok = await keepStorage();
    setKept(ok);
    setNote(ok ? 'This browser will keep your data when space runs low.' : 'This browser didn’t agree to keep your data. Regular backups are the safe way.');
  };

  const doExport = async () => {
    try {
      const [notes, docs] = await Promise.all([exportNotes(), exportArtifacts()]);
      const file = { ...(await exportChats()), notes: notes ?? [], artifacts: docs ?? [], settings: backupSettings(settings.value) };
      // Read after the chats are: if the stored ones couldn't be, the file has only those in memory.
      const chatsRead = storedChatsRead();
      download(`edgechat-${new Date().toISOString().slice(0, 10)}.json`, file);
      // A file missing part of the data isn't a full backup: the reminder stays.
      if (chatsRead && notes !== null && docs !== null) {
        markBackedUp();
        setLast(lastBackup());
      }
      const parts = ['chats', notes?.length ? 'notes' : '', docs?.length ? 'documents' : '', 'settings'].filter(Boolean);
      const missing = [chatsRead ? '' : 'chats', notes === null ? 'notes' : '', docs === null ? 'documents' : ''].filter(Boolean);
      setNote(
        `Exported your ${list(parts)}.` +
          (missing.length ? ` Your saved ${list(missing)} couldn't be read, so they aren't in this file.` : ''),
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
      announceImport();
      // The chats are in already: report each other part separately, so one bad part doesn't hide the rest.
      const done = [plural(added, 'chat')];
      const failed: string[] = [];
      const field = (k: string) => (json as Record<string, unknown>)[k];
      try {
        const n = await importNotes(parseNotes(field('notes')));
        if (n) done.push(plural(n, 'note'));
      } catch (err) {
        failed.push(err instanceof Error ? err.message : 'Your notes could not be imported.');
      }
      try {
        const { added: n, skipped } = await importBackup(field('artifacts'));
        if (n) done.push(plural(n, 'artifact'));
        if (skipped) {
          failed.push(
            `${plural(skipped, 'artifact')} in the file couldn't be read and ${skipped === 1 ? 'was' : 'were'} left out. A newer version of EdgeChat may have made ${skipped === 1 ? 'it' : 'them'}.`,
          );
        }
      } catch (err) {
        failed.push(err instanceof Error ? err.message : 'Your artifacts could not be imported.');
      }
      const restored = restoredSettings(settings.value, field('settings'));
      if (
        restored &&
        JSON.stringify(restored) !== JSON.stringify(settings.value) &&
        confirm('This backup has settings too: the system prompt, smart answers, reply length and theme. Replace your settings with them?')
      ) {
        settings.value = restored;
        done.push('your settings');
      }
      setNote([`Imported ${list(done)}.`, ...failed].join(' '));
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
        <label class="check">
          <input
            type="checkbox"
            checked={s.systemPromptOn}
            onChange={(e) => updateSettings({ systemPromptOn: e.currentTarget.checked })}
          />
          <span>
            Use a system prompt
            <small>
              Instructions the model reads before every message. Off, it gets only your chat (writing help still gets
              the formatting rules its suggestions need).
            </small>
          </span>
        </label>
        <label class="field">
          <span>System prompt</span>
          <textarea
            rows={9}
            value={s.systemPrompt}
            disabled={!s.systemPromptOn}
            aria-describedby="prompt-help"
            onChange={(e) => updateSettings({ systemPrompt: e.currentTarget.value })}
          />
        </label>
        <p class="hint" id="prompt-help">
          <code>{'{date}'}</code>, <code>{'{task}'}</code> and <code>{'{resources}'}</code> are filled in for each request:
          today’s date, whether you’re chatting or writing a document, and the sources and smart answers turned on
          below. Keep it short: small models follow a few plain sentences best, and it’s read with every message.
        </p>
        {s.systemPromptOn && <PromptPreview />}
        {s.systemPrompt !== DEFAULT_SYSTEM_PROMPT && (
          <button type="button" class="link-btn" onClick={() => updateSettings({ systemPrompt: DEFAULT_SYSTEM_PROMPT, systemPromptOn: true })}>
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
          Chats, notes and documents are stored only in this browser. Safari can clear a site's data if you don't visit
          for a while, so export anything you want to keep. The backup file holds all three, and your settings.
        </p>
        <p class={backupDue(last, hasData) ? 'backup-due' : 'hint'}>
          Last backup from this browser: {backupAge(last)}.
          {backupDue(last, hasData) && ' Export one now so nothing is lost if this browser clears its data.'}
        </p>
        {kept === false && (
          <p class="hint">
            This browser may clear your data when the device runs low on space.{' '}
            <button type="button" class="link-btn" onClick={askToKeep}>
              Ask the browser to keep it
            </button>
          </p>
        )}
        <div class="row">
          <button type="button" class="btn" onClick={doExport}>
            Export backup
          </button>
          <label class="btn file-btn">
            Import backup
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
  const scales = reduced.value;
  const names = Object.keys(scales);
  if (!names.length) return null;
  return (
    <div class="field">
      <span>Shorter prompts</span>
      <small>
        After a reply was cut off, probably because the page ran out of memory, these models are given less of the
        chat at a time: {names.map((n) => `${n} (${Math.round((scales[n] ?? 1) * 100)}%)`).join(', ')}.
      </small>
      <button type="button" class="link-btn" onClick={() => resetBudget()}>
        Back to full size
      </button>
    </div>
  );
}

/**
 * The system prompt as the model reads it in a chat. With a model loaded, it's what fits that
 * model on this device; when that isn't the whole prompt, say so.
 */
function PromptPreview() {
  const [open, setOpen] = useState(false);
  return (
    <details class="prompt-preview" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>What the model reads in a chat</summary>
      {open && <PromptSent />}
    </details>
  );
}

/** The filled-in prompt, worked out only while the preview is open. */
function PromptSent() {
  // budget() reads the crash scales from storage; reading the signal re-renders this when they change.
  void reduced.value;
  const whole = systemPromptFor('chat');
  const room = budget().prompt;
  const sent = room ? systemPromptFor('chat', { maxChars: systemRoom(room) }) : whole;
  return (
    <>
      {sent !== whole && (
        <p class="hint" role="status">
          {sent
            ? 'The loaded model has room for only a shorter version of this on this device, so it gets the one below.'
            : 'The loaded model has no room for this on this device, so it gets no system prompt. Shorten it to use one.'}
        </p>
      )}
      <pre>{sent || '(nothing)'}</pre>
    </>
  );
}
