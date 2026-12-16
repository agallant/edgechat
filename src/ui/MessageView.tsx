import { useState } from 'preact/hooks';
import type { ChatMessage } from '../chat/store';
import { TOOL_LABELS } from '../onebox/router';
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
        <div class="tool-headline">{card.headline}</div>
      </div>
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
  // A tool's card says everything its prose would; the prose stays in the chat for the model.
  const showText = !meta?.card;
  const by = meta?.tool && !meta.model ? TOOL_LABELS[meta.tool] : meta?.model;
  const via = meta?.tool && meta.model ? `with ${TOOL_LABELS[meta.tool]}` : null;

  return (
    <div class="msg assistant" aria-busy={streaming ? 'true' : undefined}>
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
