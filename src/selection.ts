import { MarkdownView, Notice, type Editor } from "obsidian";
import { createAnchor, locate } from "./anchor.ts";
import type { Annotation } from "./store.ts";

export function markdown(view: MarkdownView): string {
  return (view.getMode() === "source" ? view.editor.getValue() : view.getViewData()).replace(/\r\n?/g, "\n");
}

export function capture(editor: Editor) {
  if (!editor.somethingSelected() || !editor.getSelection().trim()) {
    new Notice("请先在笔记中选中要批注的文字。");
    return null;
  }
  if (editor.listSelections().length !== 1) {
    new Notice("请一次选择一段连续的文字。");
    return null;
  }
  const text = editor.getValue().replace(/\r\n?/g, "\n");
  const from = editor.posToOffset(editor.getCursor("from"));
  const to = editor.posToOffset(editor.getCursor("to"));
  if (from < 0 || to > text.length || text.slice(from, to) !== editor.getSelection().replace(/\r\n?/g, "\n")) {
    new Notice("选区已变化，请重新选择原文。");
    return null;
  }
  return createAnchor(text, from, to);
}

export async function jump(view: MarkdownView, item: Annotation) {
  const leaf = view.leaf;
  if (view.getMode() === "preview") {
    const state = leaf.getViewState();
    await leaf.setViewState({ ...state, state: { ...state.state, mode: "source" } });
  }
  const current = leaf.view;
  if (!(current instanceof MarkdownView) || current.file?.path !== item.path || current.getMode() !== "source") {
    new Notice("当前笔记已切换，请重新打开原笔记。");
    return;
  }
  const pos = locate(markdown(current), item.anchor);
  if (!pos) {
    new Notice("找不到原文，请在批注侧栏选择「重新指定批注位置」。");
    return;
  }
  const editor = current.editor;
  const from = editor.offsetToPos(pos.from);
  const to = editor.offsetToPos(pos.to);
  current.app.workspace.setActiveLeaf(leaf, { focus: true });
  editor.setSelection(from, to);
  editor.scrollIntoView({ from, to }, true);
  editor.focus();
}
