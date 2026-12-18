import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { expandSlash, isUnfilled, pickedAlone, pickedText, slashMatches, type HelpCommand } from '../onebox/help';
import { primeTimerSound } from '../onebox/timers';
import { SendIcon, StopIcon } from './icons';
import { enterSends, isPhone } from './keys';

interface Props {
  disabled: boolean;
  busy: boolean;
  placeholder: string;
  onSend: (text: string) => void;
  onStop: () => void;
  /** Text to put in the box, e.g. from a suggestion chip, and what of it to select. */
  prefill?: { text: string; n: number; start?: number; end?: number };
  /** Called once the prefill is in the box, so it isn't put back next time. */
  onPrefilled?: () => void;
}

const phone = isPhone();

export function Composer({ disabled, busy, placeholder, onSend, onStop, prefill, onPrefilled }: Props) {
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
    if (disabled || busy || !text.trim()) return;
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
      {busy ? (
        <button type="button" class="send-btn" onClick={onStop} aria-label="Stop generating">
          <StopIcon />
        </button>
      ) : (
        <button type="submit" class="send-btn" disabled={disabled || !text.trim()} aria-label="Send message">
          <SendIcon />
        </button>
      )}
    </form>
  );
}
