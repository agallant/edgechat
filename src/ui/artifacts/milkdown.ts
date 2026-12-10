/**
 * The Milkdown editor, loaded only when a document is opened. Markdown in, Markdown out: the
 * document is always stored as Markdown, and this is just a way to edit it with formatting.
 */
import { defaultValueCtx, Editor, editorViewCtx, parserCtx, rootCtx, serializerCtx } from '@milkdown/kit/core';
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
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import { Fragment, Slice } from '@milkdown/kit/prose/model';
import { closeHistory } from '@milkdown/kit/prose/history';
import { TextSelection } from '@milkdown/kit/prose/state';
import { callCommand, getHTML } from '@milkdown/kit/utils';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import '@milkdown/kit/prose/tables/style/tables.css';
import { safeHref, safeImageSrc } from '../../artifacts/export';
import type { WriteContext } from '../../artifacts/suggest';

/** Where a suggestion was asked for: the document as it was then, and the range it replaces. */
export interface Anchor {
  doc: unknown;
  from: number;
  to: number;
  /** Replace the whole document (an outline for an empty one). */
  whole: boolean;
}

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
  /** The text around the cursor, for writing help, and where a suggestion would go. */
  context(): { ctx: Omit<WriteContext, 'title'>; anchor: Anchor };
  /**
   * Put an accepted suggestion in, as one undo step. Returns false (and changes nothing) if the
   * document changed since the suggestion was asked for.
   */
  apply(anchor: Anchor, markdown: string, inline: boolean): boolean;
  /** Whether the document changed since `anchor` was taken. */
  changed(anchor: Anchor): boolean;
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
    context() {
      return editor.action((ctx) => {
        const { state } = ctx.get(editorViewCtx);
        const serialize = ctx.get(serializerCtx);
        const md = (n: ProseNode) => serialize(n).replace(/(?:\s*<br \/>)+\s*$/, '').replace(/\n+$/, '');
        const { doc, selection } = state;
        let { from, to } = selection;
        const $from = doc.resolve(from);
        const $to = doc.resolve(to);
        const inline = selection.empty || ($from.sameParent($to) && $from.parent.isTextblock);
        if (!inline) {
          // A selection across blocks is rewritten as whole blocks.
          if ($from.depth) from = $from.before(1);
          if ($to.depth) to = $to.after(1);
        } else {
          // Spaces at the edges of a selection stay where they are, so a rewrite can't join two
          // sentences.
          // Read once: inside one text block each position is one character (an inline image
          // or break counts as one), so offsets in the string are offsets in the document.
          const text = doc.textBetween(from, to, '\n', '\ufffc');
          if (text.length === to - from) {
            from += text.length - text.trimStart().length;
            to -= text.length - text.trimEnd().length;
            if (to < from) to = from;
          }
        }
        let before = md(doc.cut(0, from));
        if (inline && $from.parentOffset === 0 && before) before += '\n\n';
        // Only a document that is one empty paragraph is replaced whole: a divider or an image
        // has no text, but it stays (an inline image is a child of its paragraph, so "empty"
        // means no children at all).
        const only = doc.childCount === 1 ? doc.firstChild : null;
        const whole = !!only?.isTextblock && only.childCount === 0;
        return {
          ctx: { before, selected: from === to ? '' : md(doc.cut(from, to)), after: md(doc.cut(to)), inline },
          anchor: { doc, from, to, whole },
        };
      });
    },
    apply(anchor, markdown, inline) {
      return editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const { state } = view;
        if (state.doc !== anchor.doc) return false;
        const parsed = ctx.get(parserCtx)(markdown);
        if (!parsed) return false;
        // Its own undo step, even right after typing.
        const tr = closeHistory(state.tr);
        let end: number;
        if (anchor.whole) {
          tr.replaceWith(0, state.doc.content.size, parsed.content);
          end = tr.doc.content.size;
        } else if (inline) {
          const first = parsed.firstChild;
          const content = first?.isTextblock && parsed.childCount === 1 ? first.content : Fragment.from(state.schema.text(parsed.textContent));
          // A continuation starts with the space it needs; a parsed paragraph would drop it.
          const lead = /^\s/.test(markdown) && anchor.from === anchor.to ? Fragment.from(state.schema.text(' ')) : Fragment.empty;
          tr.replaceWith(anchor.from, anchor.to, lead.append(content));
          end = tr.mapping.map(anchor.to, 1);
        } else if (anchor.from === anchor.to) {
          // A new paragraph after the current block, or in place of an empty one.
          const $pos = state.doc.resolve(anchor.from);
          const block = $pos.depth >= 1 ? $pos.node(1) : null;
          // Only a block with nothing in it is replaced: one holding just an image has no text.
          if (block?.isTextblock && block.childCount === 0) {
            tr.replaceWith($pos.before(1), $pos.after(1), parsed.content);
          } else {
            tr.insert($pos.depth >= 1 ? $pos.after(1) : anchor.from, parsed.content);
          }
          end = tr.mapping.map($pos.depth >= 1 ? $pos.after(1) : anchor.from, 1);
        } else {
          tr.replace(anchor.from, anchor.to, new Slice(parsed.content, 0, 0));
          end = tr.mapping.map(anchor.to, 1);
        }
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(end, tr.doc.content.size)), -1));
        view.dispatch(tr.scrollIntoView());
        view.focus();
        return true;
      });
    },
    changed(anchor) {
      return editor.action((ctx) => ctx.get(editorViewCtx).state.doc !== anchor.doc);
    },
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
