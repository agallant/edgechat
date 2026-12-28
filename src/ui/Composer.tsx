import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { expandSlash, isUnfilled, pickedAlone, pickedText, slashMatches, type HelpCommand } from '../onebox/help';
import { primeTimerSound } from '../onebox/timers';
import { caps } from '../llm/engine';
import { acceptVoice, canRecord, hear, MAX_SECONDS, record, speechProgress, SPEECH_MODEL_MB, transcribe, voiceAccepted, VoiceTicket, type Recording } from '../voice/speech';
import { shrinkPhoto } from '../vision/photo';
import { confirmVision, VISION_MODEL_LABEL, visionProgress } from '../vision/vision';
import { CloseIcon, MicIcon, PhotoIcon, SendIcon, StopIcon } from './icons';
import { enterSends, isPhone } from './keys';

interface Props {
  disabled: boolean;
  busy: boolean;
  placeholder: string;
  /** The message, and a photo it asks about (a small JPEG data URL), if one was attached. */
  onSend: (text: string, image?: string) => void;
  onStop: () => void;
  /** Text to put in the box, e.g. from a suggestion chip, and what of it to select. */
  prefill?: { text: string; n: number; start?: number; end?: number };
  /** Called once the prefill is in the box, so it isn't put back next time. */
  onPrefilled?: () => void;
  /** The chat this box belongs to: switching chats stops a recording and drops its text. */
  chatId?: string | null;
  /** A chat just created by sending from the empty draft: it's still this box's chat. */
  bornChatId?: string | null;
}

const phone = isPhone();
const voice = canRecord();

export function Composer({ disabled, busy, placeholder, onSend, onStop, prefill, onPrefilled, chatId, bornChatId }: Props) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  /** What to select once the text is in the box. */
  const selection = useRef<{ start: number; end: number } | null>(null);
  /** The text a shortcut put in the box, until it's edited: sent alone, it drops its "in". */
  const picked = useRef<string | null>(null);
  /** Whether a template ("{} in morse code") was put in the box since the last send, edited or not. */
  const template = useRef(false);
  // Bumped with each request to select, so it's applied even when the text is already the same.
  const [selectAsk, setSelectAsk] = useState(0);
  // "/" shortcuts: listed while the message is just "/" and letters; Escape hides them for that text.
  const matches = slashMatches(text);
  const [active, setActive] = useState(0);
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const open = matches.length > 0 && hiddenFor !== text && !busy;
  const current = open ? (matches[Math.min(active, matches.length - 1)] ?? null) : null;

  useEffect(() => setActive(0), [matches.length, matches[0]?.command]);

  // ---- A photo to ask about, answered by the vision model ----
  /** The attached picture, with the chat scope it was picked in. */
  const [attached, setAttached] = useState<{ url: string; scope: number } | null>(null);
  const [photoError, setPhotoError] = useState('');
  /** While a picked picture is being shrunk: Send and another pick wait for it. */
  const [preparing, setPreparing] = useState(false);
  /** Bumped when the chat changes, so a picture still being prepared isn't put in another chat. */
  const photoScope = useRef(0);
  const photoInput = useRef<HTMLInputElement>(null);
  const pickPhoto = () => {
    setPhotoError('');
    if (preparing || !confirmVision()) return;
    photoInput.current?.click();
  };
  const attach = async (files: FileList | null) => {
    const file = files?.[0];
    if (photoInput.current) photoInput.current.value = '';
    if (!file || preparing) return;
    const scope = photoScope.current;
    setPreparing(true);
    try {
      const shrunk = await shrinkPhoto(file);
      // Picked in a chat that has since been left: it isn't this chat's picture.
      if (scope !== photoScope.current) return;
      setAttached({ url: shrunk, scope });
      ref.current?.focus();
    } catch (err) {
      if (scope === photoScope.current) setPhotoError(err instanceof Error ? err.message : 'That picture couldn’t be read.');
    } finally {
      if (scope === photoScope.current) setPreparing(false);
    }
  };

  // ---- Voice input: record, then Whisper on the device turns it into text in the box ----
  const [listening, setListening] = useState<'off' | 'recording' | 'transcribing'>('off');
  const [seconds, setSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState('');
  const recording = useRef<Recording | null>(null);
  /** Whether a recording or its text still matters: not after a cancel, a chat switch or unmount. */
  const ticket = useRef(new VoiceTicket()).current;
  ticket.see(chatId, bornChatId);
  // Counted while rendering, like the ticket, so a picture finishing just after a switch is dropped.
  const seenSwitches = useRef(ticket.switches);
  if (seenSwitches.current !== ticket.switches) {
    seenSwitches.current = ticket.switches;
    photoScope.current++;
  }
  // Only this chat's picture counts, from the very render that shows the new chat (the effect clearing it runs later).
  const photo = attached && attached.scope === photoScope.current ? attached.url : null;
  /** Set while the microphone is being asked for, so a second tap doesn't open a second one. */
  const starting = useRef(false);
  useEffect(() => {
    if (listening !== 'recording') return;
    const started = Date.now();
    setSeconds(0);
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500);
    return () => clearInterval(t);
  }, [listening]);
  /** Stop the microphone and forget any text still coming from it. */
  const dropVoice = () => {
    ticket.drop();
    recording.current?.cancel();
    recording.current = null;
    setListening('off');
  };
  // Leaving the chat, or switching to another, stops the microphone.
  useEffect(() => () => dropVoice(), []);
  const firstChat = useRef(true);
  useEffect(() => {
    if (firstChat.current) {
      firstChat.current = false;
      return;
    }
    dropVoice();
    // A picture belongs to the chat it was picked in.
    setAttached(null);
    setPhotoError('');
    setPreparing(false);
  }, [ticket.switches]);

  const startVoice = async () => {
    setVoiceError('');
    if (!voiceAccepted.value) {
      if (!confirm(`Voice input turns speech into text on this device, with a ${SPEECH_MODEL_MB} MB speech model downloaded once. Download it and start?`)) return;
      acceptVoice();
    }
    if (starting.current || recording.current) return;
    starting.current = true;
    const live = ticket.take();
    try {
      const rec = await record(
        () => void stopVoice(),
        (err) => {
          // Not this recording any more, or the chat changed (its cleanup stops the microphone).
          if (recording.current !== rec || !live()) return;
          recording.current = null;
          setListening('off');
          setVoiceError(`Recording stopped: ${err instanceof Error ? err.message : 'the microphone failed'}.`);
        },
      );
      // Cancelled, or the chat changed, while the microphone was being asked for.
      if (!live()) return rec.cancel();
      recording.current = rec;
      setListening('recording');
    } catch (err) {
      // An attempt dropped meanwhile (chat switch, cancel) has nothing to say in this chat.
      if (live())
        setVoiceError(
          err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError')
            ? 'EdgeChat isn’t allowed to use the microphone. Allow it in the browser’s site settings to speak a message.'
            : 'The microphone couldn’t be started.',
        );
    } finally {
      starting.current = false;
    }
  };

  const stopVoice = async () => {
    const rec = recording.current;
    recording.current = null;
    if (!rec) return;
    const live = ticket.take();
    setListening('transcribing');
    try {
      const heard = await hear(rec, live, (audio) => transcribe(audio, !!caps.value?.oldSafari));
      // The chat changed meanwhile: this text belongs to the one that was left.
      if (heard === null) return;
      if (!heard) setVoiceError('Nothing was heard. Try again, a little closer to the microphone.');
      else {
        setText((t) => (t.trim() ? `${t.replace(/\s+$/, '')} ${heard}` : heard));
        ref.current?.focus();
      }
    } catch (err) {
      if (live()) setVoiceError(err instanceof Error ? `Speech couldn’t be turned into text: ${err.message}` : 'Speech couldn’t be turned into text.');
    } finally {
      if (live()) setListening('off');
    }
  };

  const cancelVoice = dropVoice;

  useLayoutEffect(() => {
    const el = ref.current;
    const sel = selection.current;
    if (!el || !sel) return;
    selection.current = null;
    el.setSelectionRange(sel.start, sel.end);
  }, [text, selectAsk]);

  // Keep the option that Enter would pick in view when the list scrolls.
  useEffect(() => {
    if (current) document.getElementById(`slash-${current.command}`)?.scrollIntoView({ block: 'nearest' });
  }, [current?.command]);

  // Grow with the content, up to a cap set in CSS.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  useEffect(() => {
    if (!prefill) return;
    const end = prefill.end ?? prefill.text.length;
    selection.current = { start: prefill.start ?? end, end };
    setSelectAsk((n) => n + 1);
    picked.current = prefill.text;
    template.current = isUnfilled(prefill.text);
    setText(prefill.text);
    ref.current?.focus();
    onPrefilled?.();
  }, [prefill]);

  const submit = () => {
    if (disabled || busy || preparing || (!text.trim() && !photo)) return;
    if (photo) {
      onSend(text, photo);
      setAttached(null);
      setText('');
      return;
    }
    // A picked template with no subject typed into it, even after edits: wait for the subject.
    if (template.current && isUnfilled(text)) {
      ref.current?.focus();
      return;
    }
    // Still inside the tap or key press, the only time a browser lets a page start its audio.
    const out = picked.current === text ? pickedAlone(text) : text;
    picked.current = null;
    template.current = false;
    primeTimerSound(expandSlash(out));
    onSend(out);
    setText('');
    setHiddenFor(null);
  };

  const pick = (cmd: HelpCommand) => {
    const p = pickedText(cmd);
    selection.current = { start: p.start, end: p.end };
    setSelectAsk((n) => n + 1);
    picked.current = p.text;
    template.current = isUnfilled(p.text);
    setText(p.text);
    ref.current?.focus();
  };

  return (
    <form
      class="composer"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label class="sr-only" for="prompt">
        Message
      </label>
      {open && (
        <ul class="slash-menu" id="slash-menu" role="listbox" aria-label="Shortcuts">
          {matches.map((m) => (
            <li
              key={m.command}
              id={`slash-${m.command}`}
              role="option"
              aria-selected={m === current}
              class={m === current ? 'active' : undefined}
              // Keep the focus in the box, so the keyboard stays up on a phone.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => pick(m)}
            >
              <span class="slash-cmd">/{m.command}</span>
              <span class="slash-title">{m.title}</span>
              <span class="slash-example">{m.arg ? `/${m.command} ${m.arg}` : m.examples[0]}</span>
            </li>
          ))}
        </ul>
      )}
      <textarea
        id="prompt"
        ref={ref}
        rows={1}
        value={text}
        placeholder={placeholder}
        enterkeyhint={phone ? 'enter' : 'send'}
        aria-controls={open ? 'slash-menu' : undefined}
        aria-activedescendant={current ? `slash-${current.command}` : undefined}
        onInput={(e) => {
          // Typing wins over a selection still waiting to be applied, and brings a hidden list back.
          selection.current = null;
          picked.current = null;
          setHiddenFor(null);
          setText(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          // Keys while an input method is composing are its own: Enter confirms, arrows pick a candidate.
          if (e.isComposing) return;
          if (open && current) {
            const i = matches.indexOf(current);
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
              return;
            }
            if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) {
              e.preventDefault();
              pick(current);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setHiddenFor(text);
              return;
            }
          }
          if (enterSends(e, phone)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div class="composer-above">
        {photo && (
          <div class="photo-chip">
            <img src={photo} alt="Picture to ask about" />
            <span>{text.trim() ? 'Asking about this picture' : 'Ask about this picture, or send to describe it'}</span>
            <button type="button" class="icon-btn" onClick={() => setAttached(null)} aria-label="Remove the picture">
              <CloseIcon size={16} />
            </button>
          </div>
        )}
        {photoError && (
          <p class="voice-status error" role="alert">
            {photoError}{' '}
            <button type="button" class="link-btn inline" onClick={() => setPhotoError('')}>
              Dismiss
            </button>
          </p>
        )}
        {busy && visionProgress.value && visionProgress.value.loaded < visionProgress.value.total && (
          <p class="voice-status" role="status">
            Downloading {VISION_MODEL_LABEL}…{' '}
            {visionProgress.value.total ? Math.floor((visionProgress.value.loaded / visionProgress.value.total) * 100) : 0}%
          </p>
        )}
        {preparing && (
          <p class="voice-status" role="status">
            Preparing the picture…
          </p>
        )}
        {(listening !== 'off' || voiceError) && (
          <p class={`voice-status${voiceError ? ' error' : ''}`} role={voiceError ? 'alert' : 'status'}>
            {voiceError ||
              (listening === 'recording'
                ? `Listening… ${seconds}s of ${MAX_SECONDS}s. Tap the square when you’re done.`
                : speechProgress.value
                  ? `Downloading the speech model… ${speechProgress.value.total ? Math.floor((speechProgress.value.loaded / speechProgress.value.total) * 100) : 0}%`
                  : 'Turning speech into text…')}
            {voiceError && (
              <button type="button" class="link-btn inline" onClick={() => setVoiceError('')}>
                Dismiss
              </button>
            )}
          </p>
        )}
      </div>
      {!busy && listening === 'off' && (
        <>
          <button type="button" class="icon-btn voice-btn" onClick={pickPhoto} disabled={preparing} aria-label="Ask about a picture">
            <PhotoIcon size={20} />
          </button>
          <input ref={photoInput} type="file" accept="image/*" hidden onChange={(e) => void attach(e.currentTarget.files)} />
        </>
      )}
      {voice && listening === 'recording' && (
        <button type="button" class="icon-btn voice-cancel" onClick={cancelVoice} aria-label="Cancel recording">
          <CloseIcon size={18} />
        </button>
      )}
      {/* While a reply runs, a recording already going keeps its controls; a new one waits. */}
      {voice && (!busy || listening === 'recording') && (
        <button
          type="button"
          class={`icon-btn voice-btn${listening === 'recording' ? ' recording' : ''}`}
          onClick={() => void (listening === 'recording' ? stopVoice() : startVoice())}
          disabled={listening === 'transcribing'}
          aria-label={listening === 'recording' ? 'Stop recording and turn it into text' : 'Speak a message'}
          aria-pressed={listening === 'recording'}
        >
          {listening === 'recording' ? <StopIcon size={20} /> : <MicIcon size={20} />}
        </button>
      )}
      {busy ? (
        <button type="button" class="send-btn" onClick={onStop} aria-label="Stop generating">
          <StopIcon />
        </button>
      ) : (
        <button type="submit" class="send-btn" disabled={disabled || preparing || (!text.trim() && !photo)} aria-label="Send message">
          <SendIcon />
        </button>
      )}
    </form>
  );
}
