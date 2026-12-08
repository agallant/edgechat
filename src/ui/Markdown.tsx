import { useState } from 'preact/hooks';
import { parseMarkdown, type Block, type Inline } from '../chat/markdown';
import { CheckIcon, CopyIcon } from './icons';

export function Markdown({ text }: { text: string }) {
  return <div class="md">{parseMarkdown(text).map((b, i) => renderBlock(b, i))}</div>;
}

function renderBlock(b: Block, key: number) {
  switch (b.t) {
    case 'p':
      return <p key={key}>{renderInlines(b.c)}</p>;
    case 'h': {
      // Model headings sit inside a message, so keep them below the page's own headings.
      const Tag = (['h3', 'h4', 'h5', 'h6', 'h6', 'h6'] as const)[b.level - 1] ?? 'h6';
      return <Tag key={key}>{renderInlines(b.c)}</Tag>;
    }
    case 'code':
      return <CodeBlock key={key} lang={b.lang} code={b.v} />;
    case 'quote':
      return <blockquote key={key}>{b.c.map((c, i) => renderBlock(c, i))}</blockquote>;
    case 'list': {
      const items = b.items.map((it, i) => <li key={i}>{renderInlines(it)}</li>);
      return b.ordered ? (
        <ol key={key} start={b.start}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case 'table':
      return (
        <div class="table-wrap" key={key} tabIndex={0}>
          <table>
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i} class={b.align[i] ? `align-${b.align[i]}` : undefined}>
                    {renderInlines(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((c, i) => (
                    <td key={i} class={b.align[i] ? `align-${b.align[i]}` : undefined}>
                      {renderInlines(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'think':
      return (
        <details key={key} class="think" open={b.open}>
          <summary>{b.open ? 'Thinking…' : 'Reasoning'}</summary>
          {b.c.map((c, i) => renderBlock(c, i))}
        </details>
      );
    case 'hr':
      return <hr key={key} />;
  }
}

function renderInlines(items: Inline[]) {
  return items.map((n, i) => renderInline(n, i));
}

function renderInline(n: Inline, key: number) {
  switch (n.t) {
    case 'text':
      return n.v;
    case 'code':
      return <code key={key}>{n.v}</code>;
    case 'strong':
      return <strong key={key}>{renderInlines(n.c)}</strong>;
    case 'em':
      return <em key={key}>{renderInlines(n.c)}</em>;
    case 'del':
      return <del key={key}>{renderInlines(n.c)}</del>;
    case 'link':
      return (
        <a key={key} href={n.href} target="_blank" rel="noopener noreferrer nofollow">
          {renderInlines(n.c)}
        </a>
      );
    case 'br':
      return <br key={key} />;
  }
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked; nothing useful to do.
    }
  };
  return (
    <div class="code">
      <div class="code-bar">
        <span>{lang || 'code'}</span>
        <button type="button" class="icon-btn small" onClick={copy} aria-label={copied ? 'Copied' : 'Copy code'}>
          {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
        </button>
      </div>
      <pre tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
