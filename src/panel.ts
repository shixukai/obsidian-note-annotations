import { ItemView, Menu, Modal, Notice, setIcon, setTooltip, type TFile, type WorkspaceLeaf } from "obsidian";
import { locate, type Anchor } from "./anchor.ts";
import { capture, jump, markdown } from "./selection.ts";
import type AnnotationPlugin from "./main.ts";
import type { Draft } from "./main.ts";
import type { Annotation } from "./store.ts";

export const PANEL = "note-annotations-panel";
const RELOCATE = "重新指定批注位置";
interface Relocation {
  item: Annotation;
  busy: boolean;
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

function iconButton(parent: HTMLElement, name: string, icon: string, run: (event: MouseEvent) => void) {
  const el = parent.createEl("button", { cls: "clickable-icon na-icon", attr: { "aria-label": name } });
  setIcon(el, icon);
  setTooltip(el, name);
  el.onclick = run;
  return el;
}

export class AnnotationPanel extends ItemView {
  private readonly plugin: AnnotationPlugin;
  private file?: TFile | null;
  private mode?: string;
  private resolved = false;
  private draft?: Draft;
  private relocation?: Relocation;
  private input?: HTMLTextAreaElement;
  private readonly header = this.contentEl.createDiv("na-header");
  private readonly scroller = this.contentEl.createDiv("na-scroller");
  private readonly form = this.scroller.createDiv("na-form");
  private readonly list = this.scroller.createDiv("na-list");
  private readonly cards = new Map<string, HTMLElement>();

  constructor(leaf: WorkspaceLeaf, plugin: AnnotationPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() { return PANEL; }
  getDisplayText() { return "批注"; }
  getIcon() { return "messages-square"; }

  async onOpen() {
    this.contentEl.addClass("na-panel");
    // 只在当前批注输入框内抢先处理，避免编辑器的同名快捷键改动正文。
    this.registerDomEvent(this.contentEl.win, "keydown", event => {
      if (event.target !== this.input || event.isComposing || event.altKey || event.shiftKey) return;
      const submit = (event.metaKey || event.ctrlKey) && event.key === "Enter";
      if (!submit && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      this.form.querySelector<HTMLButtonElement>(submit ? ".mod-cta" : ".mod-muted")?.click();
    }, true);
    this.sync(true);
  }

  sync(force = false) {
    const view = this.plugin.current();
    const file = view?.file ?? null;
    const draft = file ? this.plugin.drafts.get(file) : undefined;
    const changed = this.file !== file;
    if (!force && !changed && this.mode === view?.getMode() && this.draft === draft) return;
    if (changed) {
      this.resolved = false;
      this.scroller.scrollTop = 0;
    }
    if (changed || draft) this.relocation = undefined;
    this.file = file;
    this.mode = view?.getMode();
    if (changed || this.draft !== draft) {
      this.draft = draft;
      this.form.empty();
      this.input = undefined;
      if (file && draft) this.drawForm(file, draft);
    }

    const items = file ? this.plugin.store.forPath(file.path) : [];
    this.drawHeader(file, items);
    this.cards.clear();
    this.list.empty();
    if (!file || !view) {
      this.emptyState("打开一篇 Markdown 笔记即可查看批注。");
      return;
    }
    if (this.relocation) {
      this.drawRelocation(file, this.relocation);
      return;
    }
    const visible = items.filter(item => item.resolved === this.resolved && item.id !== draft?.original?.id);
    if (!visible.length) {
      if (!draft) this.emptyState(this.resolved ? "还没有已解决的批注。" :
        this.mode === "preview" ? "切换到编辑模式，选中文字后右键添加批注。" :
        "选中笔记中的文字，右键选择「添加批注」。");
      return;
    }
    const text = markdown(view);
    const entries = visible.map(item => ({ item, pos: locate(text, item.anchor) }));
    entries.sort((a, b) => (a.pos?.from ?? Infinity) - (b.pos?.from ?? Infinity) || a.item.createdAt - b.item.createdAt);
    let line = 1;
    let cursor = 0;
    for (const { item, pos } of entries) {
      if (pos) {
        while (cursor < pos.from) if (text[cursor++] === "\n") line++;
      }
      this.drawCard(file, item, pos ? line : null);
    }
  }

  private drawHeader(file: TFile | null, items: Annotation[]) {
    this.header.empty();
    const row = this.header.createDiv("na-row");
    row.createEl("strong", { text: this.relocation ? RELOCATE : "批注", cls: "na-heading" });
    if (this.relocation) return;
    const add = row.createEl("button", { cls: "na-add" });
    setIcon(add.createSpan(), "plus");
    add.createSpan({ text: "新建批注" });
    add.disabled = !file || this.mode !== "source";
    if (this.mode === "preview") setTooltip(add, "请切换到编辑模式");
    add.onclick = () => {
      const view = this.plugin.current();
      if (view) void this.plugin.add(view);
    };
    if (!file) return;
    const filters = this.header.createDiv("na-filters");
    for (const value of [false, true]) {
      const count = items.filter(item => item.resolved === value).length;
      const button = filters.createEl("button", { cls: "na-filter", attr: { "aria-pressed": String(this.resolved === value) } });
      button.createSpan({ text: value ? "已解决" : "未解决" });
      button.createSpan({ cls: "na-count", text: String(count) });
      button.onclick = () => {
        if (this.resolved === value) return;
        this.resolved = value;
        this.plugin.select();
        this.sync(true);
        this.scroller.scrollTop = 0;
      };
    }
  }

  private emptyState(text: string) {
    const empty = this.list.createDiv("na-empty");
    setIcon(empty.createDiv(), this.resolved ? "circle-check" : "message-square-text");
    empty.createDiv({ text });
  }

  compose(file: TFile, anchor: Anchor, original?: Annotation) {
    const draft = this.plugin.drafts.get(file);
    if (draft && (draft.busy || draft.text.trim()) && (!original || draft.original?.id !== original.id)) {
      new Notice("请先保存或取消正在编辑的批注。");
    } else if (!draft || !original || draft.original?.id !== original.id) {
      this.plugin.drafts.set(file, { anchor, original, text: original?.body ?? "", busy: false });
      this.resolved = original?.resolved ?? false;
      this.plugin.select(original?.id);
    }
    this.sync(true);
    this.scroller.scrollTop = 0;
    this.input?.focus();
  }

  private drawForm(file: TFile, draft: Draft) {
    const block = this.form.createDiv("na-draft");
    const title = draft.original ? "编辑批注" : "新建批注";
    block.createDiv({ cls: "na-form-label", text: title });
    block.createDiv({ cls: "na-quote", text: draft.anchor.quote });
    const input = this.input = block.createEl("textarea", {
      placeholder: "写下批注…", attr: { rows: "4", "aria-label": "批注内容" },
    });
    input.value = draft.text;
    const actions = block.createDiv("na-actions");
    const cancel = actions.createEl("button", { text: "取消", cls: "mod-muted" });
    const save = actions.createEl("button", { text: "保存", cls: "mod-cta" });
    setTooltip(save, "⌘ / Ctrl + Enter");
    const update = () => {
      cancel.disabled = input.disabled = draft.busy;
      save.disabled = draft.busy || !draft.text.trim();
    };
    update();
    input.oninput = () => { draft.text = input.value; update(); };
    cancel.onclick = () => {
      this.plugin.drafts.delete(file);
      this.plugin.select();
      this.sync(true);
    };
    save.onclick = async () => {
      const body = draft.text.trim();
      if (!body || draft.busy) return;
      if (this.app.vault.getAbstractFileByPath(file.path) !== file) {
        new Notice("原笔记已移除，请先复制批注内容。");
        return;
      }
      draft.busy = true;
      update();
      const now = Date.now();
      const item: Annotation = draft.original ?? {
        id: crypto.randomUUID(), path: file.path, anchor: draft.anchor,
        body, resolved: false, createdAt: now, updatedAt: now,
      };
      const store = this.plugin.store;
      const ok = await this.plugin.persist(draft.original ? store.revise({ ...item, path: file.path }, { body }) : store.add(item));
      draft.busy = false;
      if (ok) {
        this.plugin.drafts.delete(file);
        if (this.plugin.current()?.file === file) this.reveal(item);
      } else {
        if (this.file === file) {
          this.draft = undefined;
          this.sync(true);
          this.input?.focus();
        }
      }
    };
  }

  reveal(item: Annotation) {
    this.resolved = item.resolved;
    this.plugin.select(item.id);
    this.sync(true);
    const el = this.cards.get(item.id) ?? this.form;
    el.scrollIntoView({ block: "nearest" });
  }

  private drawCard(file: TFile, item: Annotation, line: number | null) {
    const card = this.list.createEl("article", { cls: "na-card" });
    this.cards.set(item.id, card);
    card.toggleClass("na-active", this.plugin.activeId === item.id);
    const row = card.createDiv("na-row");
    row.createSpan({ cls: line ? "na-line" : "na-lost", text: line ? "第 " + line + " 行" : "原文已变化" });
    row.createSpan({ cls: "na-date", text: dateFormat.format(item.updatedAt) });
    iconButton(row, item.resolved ? "重新打开" : "标记为已解决", item.resolved ? "rotate-ccw" : "check", async () => {
      if (await this.plugin.persist(this.plugin.store.revise(item, { resolved: !item.resolved }))) {
        if (this.plugin.activeId === item.id) this.plugin.select();
      }
    });
    iconButton(row, "更多操作", "ellipsis", event => {
      const menu = new Menu();
      menu.addItem(entry => entry.setTitle("编辑批注").setIcon("pencil").onClick(() => this.compose(file, item.anchor, item)));
      menu.addItem(entry => entry.setTitle(RELOCATE).setIcon("link").onClick(() => this.rebind(file, item)));
      menu.addSeparator();
      menu.addItem(entry => entry.setTitle("删除批注").setIcon("trash-2").onClick(() => {
        new DeleteDialog(this.plugin, item).open();
      }));
      menu.showAtMouseEvent(event);
    });

    const content = card.createDiv("na-content");
    content.createDiv({ cls: "na-quote", text: item.anchor.quote });
    content.createDiv({ cls: "na-body", text: item.body });
    if (line === null) {
      const rebind = card.createEl("button", { cls: "na-rebind", text: RELOCATE });
      rebind.onclick = () => this.rebind(file, item);
      return;
    }
    content.setAttribute("role", "button");
    content.setAttribute("aria-label", "跳到第 " + line + " 行，" + item.body);
    content.tabIndex = 0;
    content.onclick = () => {
      const view = this.plugin.current();
      const selection = content.ownerDocument.getSelection();
      if (!view || view.file !== file || (selection && !selection.isCollapsed && content.contains(selection.anchorNode))) return;
      this.plugin.select(item.id);
      for (const [id, el] of this.cards) el.toggleClass("na-active", id === item.id);
      void jump(view, item).catch(() => new Notice("无法打开这段原文，请重试。"));
    };
    content.onkeydown = event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        content.click();
      }
    };
  }

  private rebind(file: TFile, item: Annotation) {
    if (this.plugin.current()?.file !== file || file.path !== item.path) {
      new Notice("请回到原笔记，再重新指定批注位置。");
      return;
    }
    if (this.plugin.drafts.has(file)) {
      new Notice("请先保存或取消正在编辑的批注。");
      return;
    }
    this.relocation = { item, busy: false };
    this.sync(true);
    this.scroller.scrollTop = 0;
  }

  private drawRelocation(file: TFile, state: Relocation) {
    const { item } = state;
    const block = this.list.createDiv("na-draft na-relocate");
    block.createDiv({ cls: "na-quote", text: item.anchor.quote });
    block.createDiv({ cls: "na-relocate-hint", attr: { role: "status" },
      text: (this.mode === "preview" ? "请先切换到编辑模式。" : "") +
        "在当前笔记中选中新的原文，再点「确认位置」。" });
    const actions = block.createDiv("na-actions");
    const cancel = actions.createEl("button", { text: "取消", cls: "na-cancel-position" });
    const confirm = actions.createEl("button", { text: "确认位置", cls: "mod-cta na-confirm-position" });
    cancel.disabled = state.busy;
    confirm.disabled = state.busy || this.mode !== "source";
    cancel.onclick = () => {
      if (this.relocation !== state || state.busy) return;
      this.relocation = undefined;
      this.reveal(item);
    };
    confirm.onclick = async () => {
      if (this.relocation !== state || state.busy) return;
      const view = this.plugin.current();
      if (view?.file !== file || file.path !== item.path || this.app.vault.getAbstractFileByPath(file.path) !== file) {
        this.relocation = undefined;
        this.sync(true);
        new Notice("原笔记已切换或移动，未更改批注位置。");
        return;
      }
      if (view.getMode() !== "source") {
        this.sync(true);
        return;
      }
      const anchor = capture(view.editor);
      if (!anchor) return;
      state.busy = cancel.disabled = confirm.disabled = true;
      const ok = await this.plugin.persist(this.plugin.store.revise(item, { anchor }));
      if (this.relocation !== state) return;
      state.busy = false;
      if (ok) {
        this.relocation = undefined;
        this.reveal(item);
      } else this.sync(true);
    };
  }
}

class DeleteDialog extends Modal {
  private readonly plugin: AnnotationPlugin;
  private readonly item: Annotation;

  constructor(plugin: AnnotationPlugin, item: Annotation) {
    super(plugin.app);
    this.plugin = plugin;
    this.item = item;
  }

  onOpen() {
    this.setTitle("删除这条批注？");
    this.contentEl.createDiv({ cls: "na-delete-body", text: this.item.body });
    const row = this.contentEl.createDiv("modal-button-container");
    row.createEl("button", { text: "取消" }).onclick = () => this.close();
    const remove = row.createEl("button", { cls: "mod-warning", text: "删除批注" });
    remove.onclick = async () => {
      remove.disabled = true;
      if (await this.plugin.persist(this.plugin.store.revise(this.item, null))) {
        if (this.plugin.activeId === this.item.id) this.plugin.select();
        this.close();
      } else remove.disabled = false;
    };
  }
}
