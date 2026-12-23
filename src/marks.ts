import { StateEffect } from "@codemirror/state";
import { Decoration, EditorView, hoverTooltip, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { locate, type Anchor } from "./anchor.ts";
import type { Annotation } from "./store.ts";

const refresh = StateEffect.define<null>();

function preview(view: EditorView, items: Annotation[], pos: number, side: -1 | 1) {
  const dom = view.dom.ownerDocument.createElement("div");
  dom.className = "na-hover";
  for (const item of items) {
    const thread = dom.createDiv("na-hover-thread");
    const header = thread.createDiv("na-hover-header");
    header.createSpan({ text: item.resolved ? "已解决的批注" : "批注" });
    if (item.replies?.length) header.createSpan({ text: item.replies.length + " 条回复" });
    thread.createDiv({ cls: "na-hover-body", text: item.body });
    for (const reply of item.replies ?? []) {
      thread.createDiv({ cls: "na-hover-reply", text: reply.body });
    }
  }
  return {
    dom,
    // 跨行时贴近鼠标所在行，原文滚出视口后隐藏。
    getCoords: () => view.coordsAtPos(pos, side) ?? { top: -1, bottom: -1, left: -1, right: -1 },
  };
}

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
          attributes: { "data-na-id": item.id },
          annotation: item,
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

  const hover = hoverTooltip((view, pos, side) => {
    const marks = view.plugin(extension)?.decorations;
    if (!marks?.size) return null;
    const items: Annotation[] = [];
    const char = side < 0 ? pos - 1 : pos;
    let from = 0, to = view.state.doc.length;
    // 直接查找当前高亮范围，重叠处展示全部讨论，跳过尚未保存的草稿。
    marks.between(pos, pos, (start, end, mark) => {
      const item: Annotation | undefined = mark.spec.annotation;
      if (!item || char < start || char >= end) return;
      items.push(item);
      from = Math.max(from, start);
      to = Math.min(to, end);
    });
    if (!items.length) return null;
    // 指针进入另一条批注的重叠部分时，重新计算当前讨论。
    marks.between(from, to, (start, end, mark) => {
      if (!mark.spec.annotation) return;
      if (end <= char) from = Math.max(from, end);
      if (start > char) to = Math.min(to, start);
    });
    return {
      pos: from, end: to, above: true,
      create: editor => preview(editor, items, pos, side),
    };
  }, {
    hoverTime: 260,
    hideOnChange: true,
    hideOn: tr => tr.effects.some(effect => effect.is(refresh)),
  });

  return {
    extension: [extension, hover],
    refresh() {
      for (const view of editors) view.dispatch({ effects: refresh.of(null) });
    },
  };
}
