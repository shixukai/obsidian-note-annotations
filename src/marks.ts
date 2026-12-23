import { StateEffect } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { locate, type Anchor } from "./anchor.ts";
import type { Annotation } from "./store.ts";

const refresh = StateEffect.define<null>();

export function editorMarks(
  annotations: (path: string) => Annotation[],
  draftFor: (path: string) => Anchor | undefined,
  selected: () => string | undefined,
  open: (path: string, id: string) => void
) {
  const editors = new Set<EditorView>();

  class Marks {
    decorations: DecorationSet = Decoration.none;
    private path?: string;
    private timer?: number;
    private readonly view: EditorView;

    constructor(view: EditorView) {
      this.view = view;
      editors.add(view);
      this.draw();
    }

    private draw() {
      window.clearTimeout(this.timer);
      const state = this.view.state;
      this.path = state.field(editorInfoField, false)?.file?.path;
      const items = this.path ? annotations(this.path) : [];
      const draft = this.path ? draftFor(this.path) : undefined;
      if (!items.length && !draft) {
        this.decorations = Decoration.none;
        return;
      }

      const text = state.doc.toString();
      const active = selected();
      const ranges = items.flatMap(item => {
        if (item.resolved && item.id !== active) return [];
        const pos = locate(text, item.anchor);
        if (!pos) return [];
        const mark = Decoration.mark({
          class: item.id === active ? "na-mark na-mark-active" : "na-mark",
          attributes: { "data-na-id": item.id, title: item.body.slice(0, 160) },
        });
        return [mark.range(pos.from, pos.to)];
      });
      const selection = draft && locate(text, draft);
      if (selection) {
        ranges.push(Decoration.mark({ class: "na-mark na-mark-active na-pending" })
          .range(selection.from, selection.to));
      }
      this.decorations = Decoration.set(ranges, true);
    }

    update(update: ViewUpdate) {
      if (this.path !== update.state.field(editorInfoField, false)?.file?.path ||
        update.transactions.some(tr => tr.effects.some(effect => effect.is(refresh)))) {
        this.draw();
      } else if (update.docChanged && this.path && (annotations(this.path).length || draftFor(this.path))) {
        // 打字时先跟随编辑器移动高亮，停顿后再检查原文是否仍匹配。
        this.decorations = this.decorations.map(update.changes);
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => this.view.dispatch({ effects: refresh.of(null) }), 180);
      }
    }

    destroy() {
      window.clearTimeout(this.timer);
      editors.delete(this.view);
    }
  }

  const extension = ViewPlugin.fromClass(Marks, {
    decorations: plugin => plugin.decorations,
    eventHandlers: {
      click(event, view) {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
          !view.state.selection.main.empty) return;
        const target = event.target;
        if (!(target instanceof view.dom.ownerDocument.defaultView!.HTMLElement) || target.closest("a, .cm-hmd-internal-link")) return;
        const id = target.closest<HTMLElement>(".na-mark")?.dataset.naId;
        const path = view.state.field(editorInfoField, false)?.file?.path;
        if (id && path) open(path, id);
      },
    },
  });

  return {
    extension,
    refresh() {
      for (const view of editors) view.dispatch({ effects: refresh.of(null) });
    },
  };
}
