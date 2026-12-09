import { useEffect, useRef, useState } from 'preact/hooks';
import { primeTimerSound } from '../onebox/timers';
import { SendIcon, StopIcon } from './icons';
import { enterSends, isPhone } from './keys';

interface Props {
  disabled: boolean;
  busy: boolean;
  placeholder: string;
  onSend: (text: string) => void;
  onStop: () => void;
  /** Text to put in the box, e.g. from a suggestion chip. */
  prefill?: { text: string; n: number };
}

const phone = isPhone();

export function Composer({ disabled, busy, placeholder, onSend, onStop, prefill }: Props) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  // Grow with the content, up to a cap set in CSS.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  useEffect(() => {
    if (!prefill) return;
    setText(prefill.text);
    ref.current?.focus();
  }, [prefill]);

  const submit = () => {
    if (disabled || busy || !text.trim()) return;
    // Still inside the tap or key press, the only time a browser lets a page start its audio.
    primeTimerSound(text);
    onSend(text);
    setText('');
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
      <textarea
        id="prompt"
        ref={ref}
        rows={1}
        value={text}
        placeholder={placeholder}
        enterkeyhint={phone ? 'enter' : 'send'}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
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
