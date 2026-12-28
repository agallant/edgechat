import { useEffect, useRef } from 'preact/hooks';
import { active, activeId, regenerate, saveError, send, stop, streaming } from '../chat/session';
import { formatBytes } from '../llm/cache';
import { CATALOG } from '../llm/catalog';
import { recommendModel } from '../llm/device';
import { caps, engine, generating, loadedModel } from '../llm/engine';
import { downloaded } from '../llm/library';
import { settings } from '../settings';
import { Composer } from './Composer';
import { ChevronIcon, HelpIcon, LockIcon, MenuIcon, PlusIcon } from './icons';
import { MessageView } from './MessageView';
import { ModelCard } from './ModelCard';
import { compose, composeRequest, focusMessage, go, sidebarOpen } from './nav';
import { expandSlash, isHelpCommand } from '../onebox/help';
import { newChat } from '../chat/session';

const SUGGESTIONS = [
  'Write a short, friendly out-of-office reply',
  'Who was Ada Lovelace?',
  'Weather in Tokyo tomorrow',
  "What's an 18% tip on $64.50?",
];

// Things the built-in tools answer without a model.
const TOOL_SUGGESTIONS = [
  'Weather in Lisbon',
  '15% of 240',
  '5 km in miles',
  'sqrt(144) + 2^10',
  'Days until New Year',
  '100 USD to EUR',
  'Define serendipity',
  'Time in Tokyo',
];

function ModelChip() {
  const s = engine.value;
  const model = loadedModel.value;
  let label = 'Choose a model';
  if (s.kind === 'ready') label = model?.name ?? s.modelId;
  else if (s.kind === 'loading') {
    const pct = s.total > 0 ? ` ${Math.round((s.loaded / s.total) * 100)}%` : '';
    label = `Loading${pct}…`;
  } else if (s.kind === 'error') label = 'Model failed — choose again';
  return (
    <button type="button" class="model-chip" onClick={() => go('models')} aria-label={`Model: ${label}. Change model`}>
      <span class={`dot ${s.kind}`} aria-hidden="true" />
      <span class="chip-label">{label}</span>
      {s.kind === 'ready' && <span class="chip-backend">{s.backend === 'webgpu' ? 'GPU' : 'CPU'}</span>}
      <ChevronIcon size={16} />
    </button>
  );
}

/** Where to find everything the one box answers, and the "/" shortcuts. */
function HelpLink() {
  return (
    <p class="help-link">
      <button type="button" class="link-btn" onClick={() => go('help')}>
        <HelpIcon size={16} /> What else can I ask?
      </button>{' '}
      Or type <kbd>/</kbd> for shortcuts.
    </p>
  );
}

function Welcome({ onPick }: { onPick: (t: string) => void }) {
  const s = engine.value;
  const c = caps.value;
  const rec = c ? recommendModel(CATALOG, c, settings.value.preferCpu) : null;
  const ready = s.kind === 'ready';

  return (
    <div class="welcome">
      <img class="welcome-logo" src={`${import.meta.env.BASE_URL}icons/icon.svg`} alt="" width={64} height={64} />
      <h2>{ready ? 'How can I help?' : 'Private AI, on your device'}</h2>
      <p class="privacy">
        <LockIcon size={16} /> Runs entirely in your browser. No account, no server, works offline.
      </p>
      {ready ? (
        <>
          <div class="suggestions">
            {SUGGESTIONS.map((t) => (
              <button key={t} type="button" class="suggestion" onClick={() => onPick(t)}>
                {t}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div class="onboard">
          {rec ? (
            <>
              <p>
                {downloaded.value.size
                  ? 'Pick up where you left off, or try another model.'
                  : `Start by downloading a model. We suggest this one for your device${
                      c?.webgpu ? ' (your GPU will speed it up)' : ''
                    }:`}
              </p>
              <ModelCard model={rec} recommended />
            </>
          ) : c ? (
            <p>None of the models can run in this browser. Try a recent Chrome, Edge or Safari, or a device with more memory.</p>
          ) : (
            <p>Checking what this device can do…</p>
          )}
          <button type="button" class="link-btn" onClick={() => go('models')}>
            See all {CATALOG.length} models
            {downloaded.value.size ? ` (${downloaded.value.size} downloaded)` : ''}
          </button>
        </div>
      )}
      <p class="tools-hint">Even without a model, I can answer things like:</p>
      <div class="suggestions compact">
        {TOOL_SUGGESTIONS.map((t) => (
          <button key={t} type="button" class="suggestion" onClick={() => onPick(t)}>
            {t}
          </button>
        ))}
      </div>
      <HelpLink />
    </div>
  );
}

export function ChatView() {
  const convo = active.value;
  const live = streaming.value;
  const s = engine.value;
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** The chat the last send from the empty draft created, so voice input carries over into it. */
  const born = useRef<string | null>(null);
  const seeking = useRef<number | undefined>(undefined);
  const flash = useRef<{ el: HTMLElement; timer: number } | null>(null);
  // The jump has settled, or the reader took over: from here, where they are decides whether to follow.
  const endSeek = () => {
    clearTimeout(seeking.current);
    seeking.current = undefined;
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  const takeOver = () => {
    if (seeking.current !== undefined) endSeek();
  };
  const endFlash = () => {
    if (!flash.current) return;
    clearTimeout(flash.current.timer);
    flash.current.el.classList.remove('flash');
    flash.current = null;
  };

  const messages = convo?.messages ?? [];
  const showLive = live && live.conversationId === convo?.id;

  // Opening another chat starts at its latest message.
  useEffect(() => {
    stick.current = true;
  }, [convo?.id]);

  // A search result opens its chat at the message that matched, highlighted for a moment.
  const target = focusMessage.value;
  useEffect(() => {
    if (!target || target.conversationId !== convo?.id) return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-msg="${CSS.escape(target.messageId)}"]`);
    focusMessage.value = null;
    if (!el) return;
    stick.current = false;
    // Until the jump settles, scroll events don't decide whether to follow a streaming reply.
    clearTimeout(seeking.current);
    seeking.current = window.setTimeout(endSeek, 1000);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    // The highlight's lifetime is its own: consuming the request re-runs this effect, which mustn't cut it short.
    endFlash();
    void el.offsetWidth;
    el.classList.add('flash');
    flash.current = { el, timer: window.setTimeout(endFlash, 2000) };
  }, [target, convo?.id]);
  useEffect(
    () => () => {
      endFlash();
      clearTimeout(seeking.current);
    },
    [],
  );

  // Follow the reply as it streams, unless the reader has scrolled up.
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, live?.message.content, convo?.id]);

  const placeholder =
    s.kind === 'ready'
      ? `Message ${loadedModel.value?.name ?? 'EdgeChat'}`
      : s.kind === 'loading'
        ? 'Model loading… tools still work'
        : 'Ask for math, weather, a definition…';

  const lastAssistant = messages.at(-1)?.role === 'assistant' ? messages.at(-1)?.id : undefined;
  // A reply about a photo comes from the vision model, so it can be asked again with no chat model loaded.
  const canRegenerate = s.kind === 'ready' || !!messages.at(-2)?.image;

  return (
    <div class="chat">
      <header class="topbar">
        <button
          type="button"
          class="icon-btn only-mobile"
          onClick={() => (sidebarOpen.value = true)}
          aria-label="Open chats menu"
        >
          <MenuIcon />
        </button>
        <h1 class="sr-only">{convo?.title ?? 'New chat'}</h1>
        <ModelChip />
        <button type="button" class="icon-btn" onClick={() => newChat()} aria-label="New chat">
          <PlusIcon />
        </button>
      </header>
      <div
        class="messages"
        ref={scroller}
        // A wheel, touch, pointer or key in the list is the reader scrolling, which ends the jump's settling at once.
        onWheel={takeOver}
        onTouchStart={takeOver}
        onPointerDown={takeOver}
        onKeyDown={takeOver}
        onScroll={(e) => {
          if (seeking.current !== undefined) return;
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div class="messages-inner" role="log" aria-live="polite" aria-relevant="additions">
          {messages.length === 0 && !showLive ? (
            <Welcome onPick={(text) => compose(text)} />
          ) : (
            messages.map((m) => (
              <MessageView
                key={m.id}
                message={m}
                onRegenerate={m.id === lastAssistant && canRegenerate && !live ? () => void regenerate() : undefined}
              />
            ))
          )}
          {showLive && <MessageView message={live.message} streaming />}
        </div>
      </div>
      <div class="composer-wrap">
        {saveError.value && (
          <p class="save-warning" role="alert">
            {saveError.value}
          </p>
        )}
        <Composer
          disabled={false}
          busy={generating.value || !!live}
          placeholder={placeholder}
          onSend={(t, image) => {
            if (!image && isHelpCommand(t)) return go('help');
            stick.current = true;
            const fresh = !convo;
            // "/weather Lisbon" is sent, and shown, as the question it stands for.
            void send(image ? t : expandSlash(t), image);
            // send() names a new chat at once; the voice input already going belongs to it.
            if (fresh) born.current = activeId.value;
          }}
          onStop={stop}
          prefill={composeRequest.value}
          onPrefilled={() => (composeRequest.value = undefined)}
          chatId={convo?.id ?? null}
          bornChatId={born.current}
        />
        <p class="footnote">
          {s.kind === 'ready'
            ? 'Small models make mistakes. Check important facts.'
            : s.kind === 'loading' && s.total > 0
              ? `${s.message} ${formatBytes(s.loaded)} of ${formatBytes(s.total)}`
              : `Temperature ${settings.value.temperature.toFixed(1)} · your chats stay on this device`}
        </p>
      </div>
    </div>
  );
}
