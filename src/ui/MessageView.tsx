import { useEffect, useRef, useState } from 'preact/hooks';
import type { ChatMessage } from '../chat/store';
import { TOOL_LABELS } from '../onebox/router';
import {
  armTimerSound,
  clockFormat,
  MAX_LAPS,
  parseStopwatch,
  ring,
  stopwatchAdopt,
  stopwatchElapsed,
  stopwatchFormat,
  stopwatchLap,
  stopwatchRebase,
  stopwatchReset,
  stopwatchStart,
  stopwatchToggle,
  timerSoundReady,
  type StopwatchState,
} from '../onebox/timers';
import type { Card } from '../onebox/types';
import { CheckIcon, CopyIcon, RetryIcon } from './icons';
import { Markdown } from './Markdown';

interface Props {
  message: ChatMessage;
  streaming?: boolean;
  onRegenerate?: () => void;
}

function ToolCard({ card }: { card: Card }) {
  return (
    <div class="tool-card">
      <div class="tool-label">{card.label}</div>
      {card.lead && <div class="tool-sub">{card.lead}</div>}
      <div class="tool-headline-row">
        {card.swatch && (
          <span class="tool-swatch" style={{ background: card.swatch, color: card.swatchText }} aria-hidden="true">
            {card.swatchText ? 'Aa' : ''}
          </span>
        )}
        {card.timer ? <Countdown {...card.timer} /> : card.stopwatch ? null : <div class="tool-headline">{card.headline}</div>}
      </div>
      {card.stopwatch && <Stopwatch startedAt={card.stopwatch.startedAt} />}
      {card.sub && <div class="tool-sub">{card.sub}</div>}
      {card.rows && card.rows.length > 0 && (
        <dl class="tool-rows">
          {card.rows.map((r, i) => (
            <div key={i}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {card.note && <p class="tool-note">{card.note}</p>}
    </div>
  );
}

/**
 * The time left on a timer, ticking. It rings once if it runs out while the page is open; one
 * that ended while the page was closed just says when.
 */
function Countdown({ endsAt }: { endsAt: number; seconds: number }) {
  const [now, setNow] = useState(Date.now);
  const [sound, setSound] = useState(timerSoundReady);
  const left = (endsAt - now) / 1000;
  useEffect(() => {
    // The effect runs after paint, so the deadline may have passed since the first render.
    const start = Date.now();
    setNow(start);
    if (start >= endsAt) return;
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      // Re-read on every tick: the browser can suspend audio at any time (a call, the lock screen).
      setSound(timerSoundReady());
      if (t >= endsAt) {
        clearInterval(id);
        ring();
      }
    }, 250);
    return () => clearInterval(id);
  }, [endsAt]);
  if (left <= 0) {
    return (
      <div class="tool-headline" role="status">
        Done
      </div>
    );
  }
  return (
    <>
      <div class="tool-headline timer-left" aria-label={`${Math.ceil(left)} seconds left`}>
        {clockFormat(left)}
      </div>
      {!sound && (
        // After a reload the browser won't play sound until a tap, so offer one.
        <button
          type="button"
          class="timer-sound"
          // resume() settles asynchronously; the next tick picks up the new state.
          onClick={armTimerSound}
        >
          Turn on sound
        </button>
      )}
    </>
  );
}

const stopwatchKey = (startedAt: number) => `edgechat-stopwatch-${startedAt}`;

function loadStopwatch(startedAt: number): StopwatchState {
  try {
    return parseStopwatch(localStorage.getItem(stopwatchKey(startedAt))) ?? stopwatchStart(startedAt);
  } catch {
    return stopwatchStart(startedAt);
  }
}

/** A stopwatch counting up, with pause, laps and reset. Its state is saved per card. */
function Stopwatch({ startedAt }: { startedAt: number }) {
  const [state, setState] = useState(() => loadStopwatch(startedAt));
  const [now, setNow] = useState(Date.now);
  const running = state.since !== null;
  const stateRef = useRef(state);
  stateRef.current = state;
  // The latest clock reading, so a clock set back is caught by a tick or by a tap, whichever comes first.
  const lastRef = useRef(Date.now());
  /** Reads the clock, re-anchoring first if the device clock has gone back since the last reading. */
  const read = (): [StopwatchState, number] => {
    const t = Date.now();
    const s = stopwatchRebase(stateRef.current, lastRef.current, t);
    lastRef.current = t;
    return [s, t];
  };
  useEffect(() => {
    // No baseline reset here: a local Start sets it in read(), and a resume adopted from another tab
    // sets it in adopt().
    if (!running) return;
    const id = setInterval(() => {
      const [s, t] = read();
      if (s !== stateRef.current) update(s);
      setNow(t);
    }, 100);
    return () => clearInterval(id);
  }, [running]);
  useEffect(() => {
    // The same chat open in another tab: follow its pauses, laps and resets instead of overwriting them.
    const key = stopwatchKey(startedAt);
    const adopt = () => {
      const t = Date.now();
      const saved = loadStopwatch(startedAt);
      const { state: next, last } = stopwatchAdopt(stateRef.current, saved, lastRef.current, t);
      lastRef.current = last;
      stateRef.current = next;
      // Re-anchored here after the clock went back: save it, so a reload keeps the time. An unchanged
      // save from the other tab isn't written back, which would only echo it.
      if (next !== saved) update(next);
      else setState(next);
      setNow(t);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === key) adopt();
    };
    window.addEventListener('storage', onStorage);
    // A save from another tab may have landed between the first render and now.
    adopt();
    return () => window.removeEventListener('storage', onStorage);
  }, [startedAt]);
  const update = (next: StopwatchState) => {
    setState(next);
    setNow(Date.now());
    try {
      localStorage.setItem(stopwatchKey(startedAt), JSON.stringify(next));
    } catch {
      // Storage full or blocked: it still works until the page closes.
    }
  };
  const elapsed = stopwatchElapsed(state, now);
  const full = state.laps.length >= MAX_LAPS;
  return (
    <>
      <div class="tool-headline timer-left" role="timer" aria-label={`${Math.floor(elapsed / 1000)} seconds${running ? '' : ', paused'}`}>
        {stopwatchFormat(elapsed)}
      </div>
      <div class="stopwatch-actions">
        <button type="button" class="btn small primary" onClick={() => update(stopwatchToggle(...read()))}>
          {running ? 'Pause' : elapsed > 0 ? 'Resume' : 'Start'}
        </button>
        <button
          type="button"
          class="btn small"
          disabled={!running || full}
          onClick={() => update(stopwatchLap(...read()))}
        >
          Lap
        </button>
        <button type="button" class="btn small" disabled={elapsed === 0 && state.laps.length === 0} onClick={() => update(stopwatchReset())}>
          Reset
        </button>
      </div>
      {full && <p class="stopwatch-total">Lap limit reached ({MAX_LAPS}).</p>}
      {state.laps.length > 0 && (
        <ol class="stopwatch-laps">
          {state.laps.map((total, i) => (
            <li key={i}>
              <span>Lap {i + 1}</span>
              <span>{stopwatchFormat(total - (state.laps[i - 1] ?? 0))}</span>
              <span class="stopwatch-total">{stopwatchFormat(total)}</span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function MessageView({ message, streaming, onRegenerate }: Props) {
  const [copied, setCopied] = useState(false);
  const meta = message.meta;

  if (message.role === 'user') {
    return (
      <div class="msg user" data-msg={message.id}>
        {message.image && <img class="msg-photo" src={message.image} alt="The picture this message asks about" />}
        <div class="bubble">{message.content}</div>
      </div>
    );
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked.
    }
  };

  const speed = meta?.tokens && meta.seconds ? `${(meta.tokens / meta.seconds).toFixed(1)} tok/s` : null;
  // A tool's card says everything its prose would; the prose stays in the chat for the model.
  const showText = !meta?.card;
  const by = meta?.tool && !meta.model ? TOOL_LABELS[meta.tool] : meta?.model;
  const via = meta?.tool && meta.model ? `with ${TOOL_LABELS[meta.tool]}` : null;

  return (
    <div class="msg assistant" data-msg={message.id} aria-busy={streaming ? 'true' : undefined}>
      {meta?.card && <ToolCard card={meta.card} />}
      {showText && message.content ? (
        <Markdown text={message.content} />
      ) : streaming && !message.content ? (
        <div class="typing-row">
          <div class="typing" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <span class="status-text">{meta?.status ?? 'Thinking…'}</span>
        </div>
      ) : null}
      {meta?.sources && meta.sources.length > 0 && (
        <ol class="sources" aria-label="Sources">
          {meta.sources.map((src, i) => (
            <li key={`${i}-${src.url}`}>
              <a
                href={src.url}
                {...(src.url.startsWith('#') ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
              >
                <span class="source-n">{i + 1}</span>
                {src.title}
              </a>
            </li>
          ))}
        </ol>
      )}
      {meta?.note && <p class="msg-note">{meta.note}</p>}
      {meta?.error && (
        <p class="msg-error" role="alert">
          Something went wrong: {meta.error}
        </p>
      )}
      {!streaming && (
        <div class="msg-actions">
          {message.content && (
            <button type="button" class="icon-btn small" onClick={copy} aria-label={copied ? 'Copied' : 'Copy reply'}>
              {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
            </button>
          )}
          {onRegenerate && (
            <button type="button" class="icon-btn small" onClick={onRegenerate} aria-label="Regenerate reply">
              <RetryIcon size={16} />
            </button>
          )}
          <span class="msg-meta">
            {[by, via, speed, meta?.interrupted ? 'stopped' : null].filter(Boolean).join(' · ')}
          </span>
        </div>
      )}
    </div>
  );
}
