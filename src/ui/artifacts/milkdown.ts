/**
 * The Milkdown editor, loaded only when a document is opened. Markdown in, Markdown out: the
 * document is always stored as Markdown, and this is just a way to edit it with formatting.
 */
import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from '@milkdown/kit/core';
import { clipboard } from '@milkdown/kit/plugin/clipboard';
import { history, redoCommand, undoCommand } from '@milkdown/kit/plugin/history';
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener';
import {
  commonmark,
  createCodeBlockCommand,
  insertHrCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  linkSchema,
  toggleStrongCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from '@milkdown/kit/preset/commonmark';
import { gfm, toggleStrikethroughCommand } from '@milkdown/kit/preset/gfm';
import { callCommand, getHTML } from '@milkdown/kit/utils';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import '@milkdown/kit/prose/tables/style/tables.css';
import { safeHref, safeImageSrc } from '../../artifacts/export';

export type Format =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'text'
  | 'bullets'
  | 'numbers'
  | 'quote'
  | 'codeblock'
  | 'rule'
  | 'undo'
  | 'redo';

export interface DocEditor {
  format(f: Format): void;
  /** Turn the selection into a link to `href`, or remove the link when `href` is empty. */
  link(href: string): void;
  focus(): void;
  /** Report pending edits through `onChange` now, rather than after the editor's short pause. */
  flush(): void;
  destroy(): Promise<void>;
}

export async function createEditor(root: HTMLElement, markdown: string, onChange: (markdown: string) => void): Promise<DocEditor> {
  const editor = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, markdown);
      ctx.get(listenerCtx).markdownUpdated((_ctx, md, prev) => {
        if (md !== prev) onChange(md);
      });
    })
    .use(commonmark)
    .use(gfm)
    .use(history)
    .use(listener)
    .use(clipboard)
    .create();

  const run = (key: Parameters<typeof callCommand>[0], payload?: unknown) => {
    editor.action(callCommand(key, payload));
  };
  const flush = () => editor.action((ctx) => ctx.get(listenerCtx).flush());
  return {
    format(f) {
      switch (f) {
        case 'bold':
          return run(toggleStrongCommand.key);
        case 'italic':
          return run(toggleEmphasisCommand.key);
        case 'strike':
          return run(toggleStrikethroughCommand.key);
        case 'code':
          return run(toggleInlineCodeCommand.key);
        case 'h1':
          return run(wrapInHeadingCommand.key, 1);
        case 'h2':
          return run(wrapInHeadingCommand.key, 2);
        case 'h3':
          return run(wrapInHeadingCommand.key, 3);
        case 'text':
          return run(turnIntoTextCommand.key);
        case 'bullets':
          return run(wrapInBulletListCommand.key);
        case 'numbers':
          return run(wrapInOrderedListCommand.key);
        case 'quote':
          return run(wrapInBlockquoteCommand.key);
        case 'codeblock':
          return run(createCodeBlockCommand.key);
        case 'rule':
          return run(insertHrCommand.key);
        case 'undo':
          return run(undoCommand.key);
        case 'redo':
          return run(redoCommand.key);
      }
    },
    link(href) {
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const type = linkSchema.type(ctx);
        const { from, to, empty } = view.state.selection;
        const tr = view.state.tr.removeMark(from, to, type);
        if (href && empty) {
          // Nothing selected: insert the address itself as the link text.
          tr.insert(from, view.state.schema.text(href, [type.create({ href })]));
        } else if (href) tr.addMark(from, to, type.create({ href }));
        view.dispatch(tr.scrollIntoView());
      });
    },
    focus() {
      editor.action((ctx) => ctx.get(editorViewCtx).focus());
    },
    flush,
    async destroy() {
      try {
        flush();
      } finally {
        await editor.destroy();
      }
    },
  };
}

/** Attributes an exported document keeps; everything else (classes, data-*, styles) goes. */
const KEEP = new Set(['href', 'src', 'alt', 'title', 'start', 'colspan', 'rowspan', 'align', 'type', 'checked', 'disabled']);

/**
 * A document's HTML for export and printing, rendered by the same schema the editor uses, with
 * unsafe links and images removed and only plain attributes kept.
 */
export async function markdownToHtml(markdown: string): Promise<string> {
  const root = document.createElement('div');
  const editor = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, markdown);
    })
    .use(commonmark)
    .use(gfm)
    .create();
  try {
    const html = editor.action(getHTML());
    return cleanHtml(html);
  } finally {
    await editor.destroy();
  }
}

export function cleanHtml(html: string): string {
  const t = document.createElement('template');
  t.innerHTML = html;
  for (const el of t.content.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const keep =
        KEEP.has(attr.name) &&
        !(attr.name === 'href' && !safeHref(attr.value)) &&
        !(attr.name === 'src' && !safeImageSrc(attr.value));
      if (!keep) el.removeAttribute(attr.name);
    }
    if (/^(script|style|iframe|object|embed|form)$/i.test(el.tagName)) el.remove();
  }
  return t.innerHTML;
}
