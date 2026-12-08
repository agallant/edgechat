import { useState } from 'preact/hooks';
import type { ChatMessage } from '../chat/store';
import { CheckIcon, CopyIcon, RetryIcon } from './icons';
import { Markdown } from './Markdown';

interface Props {
  message: ChatMessage;
  streaming?: boolean;
  onRegenerate?: () => void;
}

export function MessageView({ message, streaming, onRegenerate }: Props) {
  const [copied, setCopied] = useState(false);
  const meta = message.meta;

  if (message.role === 'user') {
    return (
      <div class="msg user">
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

  return (
    <div class="msg assistant" aria-busy={streaming ? 'true' : undefined}>
      {message.content ? (
        <Markdown text={message.content} />
      ) : streaming ? (
        <div class="typing" aria-label="Thinking">
          <span />
          <span />
          <span />
        </div>
      ) : null}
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
            {[meta?.model, speed, meta?.interrupted ? 'stopped' : null].filter(Boolean).join(' · ')}
          </span>
        </div>
      )}
    </div>
  );
}
