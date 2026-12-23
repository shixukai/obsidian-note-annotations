import { StateEffect, StateField } from "@codemirror/state";
import { EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import { editorInfoField, MarkdownView, setIcon, setTooltip } from "obsidian";

export function selectionButton(add: (view: MarkdownView) => void) {
  const dismiss = StateEffect.define<null>();
  const create = (editor: EditorView) => {
    const dom = editor.dom.ownerDocument.createElement("button");
    dom.type = "button";
    dom.className = "na-selection-add";
    dom.setAttribute("aria-label", "添加批注");
    setIcon(dom, "message-square-plus");
    setTooltip(dom, "添加批注");
    // 保持焦点和选区，直到插件读取选中文字。
    dom.onpointerdown = event => event.preventDefault();
    dom.onclick = event => {
      event.stopPropagation();
      const view = editor.state.field(editorInfoField, false);
      if (!(view instanceof MarkdownView) || !editor.hasFocus || !editor.state.field(button, false)) return;
      editor.dispatch({ effects: dismiss.of(null) });
      add(view);
    };
    return {
      dom,
      offset: { x: 3, y: 4 },
      getCoords() {
        // 对折行、跨段和反向选择，取可见选中文字的右上角。
        const { from, to } = editor.state.selection.main;
        if (from > editor.viewport.to || to < editor.viewport.from) {
          return { left: -1, right: -1, top: -1, bottom: -1 };
        }
        const start = editor.domAtPos(Math.max(from, editor.viewport.from));
        const end = editor.domAtPos(Math.min(to, editor.viewport.to));
        const range = dom.ownerDocument.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const rect = range.getBoundingClientRect();
        return { left: rect.right, right: rect.right, top: rect.top, bottom: rect.bottom };
      },
    };
  };

  const button: StateField<Tooltip | null> = StateField.define<Tooltip | null>({
    create: () => null,
    update(previous, tr) {
      if (tr.docChanged || tr.effects.some(effect => effect.is(dismiss))) return null;
      if (!tr.selection || tr.selection.eq(tr.startState.selection)) return previous;
      // 侧栏定位原文时也会产生选区，只响应用户主动划选。
      const { main, ranges } = tr.selection;
      if (!tr.isUserEvent("select") || main.empty || ranges.length !== 1) return null;
      const view = tr.state.field(editorInfoField, false);
      if (!(view instanceof MarkdownView) || !view.file || !tr.newDoc.sliceString(main.from, main.to).trim()) return null;
      return { pos: main.to, above: true, create };
    },
    provide: field => showTooltip.from(field),
  });

  return [
    button,
    EditorView.focusChangeEffect.of((state, focused) => !focused && state.field(button) ? dismiss.of(null) : null),
    EditorView.domEventHandlers({
      keydown(event, editor) {
        if (event.key === "Escape" && editor.state.field(button)) editor.dispatch({ effects: dismiss.of(null) });
      },
    }),
  ];
}
