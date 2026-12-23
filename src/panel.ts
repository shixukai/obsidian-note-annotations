import { ItemView, Menu, Modal, Notice, setIcon, setTooltip, type TFile, type WorkspaceLeaf } from "obsidian";
import { locate, type Anchor } from "./anchor.ts";
import { capture, jump, markdown } from "./selection.ts";
import type AnnotationPlugin from "./main.ts";
import type { Draft } from "./main.ts";
import type { Annotation, Reply } from "./store.ts";

export const PANEL = "note-annotations-panel";
const RELOCATE = "重新指定批注位置";
interface Relocation {
  item: Annotation;
  busy: boolean;
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

function submitOnEnter(draft: Draft) {
  return draft.reply ? !draft.reply.editing : !draft.original;
}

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
  private batch?: Map<string, Annotation>;
  private pendingJump?: number;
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
    const cancelJump = () => window.clearTimeout(this.pendingJump);
    this.register(cancelJump);
    this.registerDomEvent(this.contentEl.win, "pointerdown", cancelJump, true);
    this.registerDomEvent(this.contentEl.win, "blur", cancelJump);
    this.contentEl.addClass("na-panel");
    // 只在当前批注输入框内抢先处理，避免编辑器的同名快捷键改动正文。
    this.registerDomEvent(this.contentEl.win, "keydown", event => {
      cancelJump();
      if (event.target !== this.input || !this.draft || event.altKey || event.shiftKey) return;
      // 部分输入法在确认候选词时只报告键码 229。
      if (event.isComposing || event.keyCode === 229) return;
      const submit = event.key === "Enter" && (submitOnEnter(this.draft) || event.metaKey || event.ctrlKey);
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
    if (changed || draft) {
      this.relocation = undefined;
      this.batch = undefined;
    }
    this.file = file;
    this.mode = view?.getMode();
    if (changed || this.draft !== draft) {
      this.draft = draft;
      this.form.empty();
      this.input = undefined;
      if (file && draft) this.drawForm(file, draft);
    }

    const items = file ? this.plugin.store.forPath(file.path) : [];
    if (this.batch) {
      const selected = this.batch;
      // 外部修改过的批注必须重新勾选，不能沿用旧的删除授权。
      const matching = items.filter(item => selected.has(item.id) &&
        JSON.stringify(selected.get(item.id)) === JSON.stringify(item));
      if (matching.length !== selected.size) {
        this.batch = new Map(matching.map(item => [item.id, item]));
      }
      if (!items.some(item => item.resolved === this.resolved)) this.batch = undefined;
    }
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
    this.list.onchange = null;
    const row = this.header.createDiv("na-row");
    if (this.batch && file) {
      this.drawBatchHeader(row, file, items.filter(item => item.resolved === this.resolved), this.batch);
      return;
    }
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
    if (!this.draft && items.some(item => item.resolved === this.resolved)) {
      const start = filters.createEl("button", { cls: "na-batch-start", text: "批量删除" });
      start.onclick = () => {
        this.batch = new Map();
        this.sync(true);
      };
    }
  }

  private drawBatchHeader(row: HTMLElement, file: TFile, visible: Annotation[], selected: Map<string, Annotation>) {
    const path = file.path;
    const status = this.resolved ? "已解决" : "未解决";
    row.createEl("strong", { text: status + "批注 · " + visible.length });
    row.createEl("button", { text: "取消", cls: "na-batch-cancel" }).onclick = () => {
      this.batch = undefined;
      this.sync(true);
    };
    const bar = this.header.createDiv("na-row na-batch-bar");
    const label = bar.createEl("label");
    const all = label.createEl("input", { type: "checkbox", cls: "na-batch-all" });
    label.createSpan({ text: "全选" });
    const remove = bar.createEl("button", { cls: "mod-warning na-batch-delete" });
    const update = () => {
      all.checked = selected.size === visible.length;
      all.indeterminate = selected.size > 0 && !all.checked;
      remove.disabled = !selected.size;
      remove.textContent = "删除所选（" + selected.size + "）";
    };
    update();
    all.onchange = () => {
      selected.clear();
      if (all.checked) for (const item of visible) selected.set(item.id, item);
      for (const card of this.cards.values()) {
        const box = card.querySelector<HTMLInputElement>(".na-batch-check");
        if (box) box.checked = all.checked;
      }
      update();
    };
    this.list.onchange = update;
    remove.onclick = () => {
      const chosen = [...selected.values()];
      if (!chosen.length) return;
      new DeleteDialog(this.plugin, chosen, async () => {
        if (this.batch !== selected || file.path !== path || this.plugin.current()?.file !== file ||
            this.app.vault.getFileByPath(path) !== file || this.plugin.drafts.has(file)) {
          new Notice("笔记或批注已变化，请重新选择。");
          return;
        }
        const ok = await this.plugin.persist(this.plugin.store.removeMany(chosen), "批量删除失败，请检查批注文件后重试。");
        if (ok) {
          if (chosen.some(item => item.id === this.plugin.activeId)) this.plugin.select();
          if (this.file === file) this.batch = undefined;
          new Notice("已删除 " + chosen.length + " 条批注。");
          this.sync(true);
        }
      }).open();
    };
  }

  private emptyState(text: string) {
    const empty = this.list.createDiv("na-empty");
    setIcon(empty.createDiv(), this.resolved ? "circle-check" : "message-square-text");
    empty.createDiv({ text });
  }

  compose(file: TFile, anchor: Anchor, original?: Annotation) {
    this.beginDraft(file, { anchor, original, text: original?.body ?? "", busy: false });
  }

  private beginDraft(file: TFile, next: Draft) {
    if (this.plugin.current()?.file !== file) return;
    const draft = this.plugin.drafts.get(file);
    if (draft && (draft.busy || draft.text.trim())) {
      new Notice("请先保存或取消正在编辑的内容。");
    } else {
      this.plugin.drafts.set(file, next);
      this.resolved = next.original?.resolved ?? false;
      this.plugin.select(next.original?.id);
    }
    this.sync(true);
    this.scroller.scrollTop = 0;
    this.input?.focus();
  }

  private drawForm(file: TFile, draft: Draft) {
    const block = this.form.createDiv("na-draft");
    const title = draft.reply ? (draft.reply.editing ? "编辑回复" : "回复批注") :
      (draft.original ? "编辑批注" : "新建批注");
    block.createDiv({ cls: "na-form-label", text: title });
    block.createDiv({ cls: "na-quote", text: draft.anchor.quote });
    if (draft.reply) {
      const context = block.createDiv("na-reply-context");
      context.createDiv({ cls: "na-body", text: draft.original.body });
      if (!draft.reply.editing) {
        for (const previous of draft.original.replies ?? []) {
          context.createDiv({ cls: "na-reply-body", text: previous.body });
        }
        context.scrollTop = context.scrollHeight;
      }
    }
    const input = this.input = block.createEl("textarea", {
      placeholder: draft.reply ? "写下回复…" : "写下批注…",
      attr: { rows: draft.reply ? "3" : "4", "aria-label": draft.reply ? "回复内容" : "批注内容" },
    });
    input.value = draft.text;
    const actions = block.createDiv("na-actions");
    const cancel = actions.createEl("button", { text: "取消", cls: "mod-muted" });
    const save = actions.createEl("button", { text: draft.reply && !draft.reply.editing ? "添加回复" : "保存", cls: "mod-cta" });
    setTooltip(save, submitOnEnter(draft) ? "Enter 提交，Shift + Enter 换行" : "⌘ / Ctrl + Enter");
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
      const current = { ...item, path: file.path };
      let write: Promise<void>;
      if (draft.reply) {
        write = draft.reply.editing
          ? store.reviseReply(current, draft.reply.editing, body)
          : store.addReply(current, { id: crypto.randomUUID(), body, createdAt: now, updatedAt: now });
      } else {
        write = draft.original ? store.revise(current, { body }) : store.add(item);
      }
      const ok = await this.plugin.persist(write);
      draft.busy = false;
      if (ok) {
        this.plugin.drafts.delete(file);
        if (this.plugin.current()?.file === file) {
          this.reveal(current);
          if (draft.reply && !draft.reply.editing) {
            this.cards.get(item.id)?.querySelector(".na-reply:last-of-type")?.scrollIntoView({ block: "nearest" });
          }
        }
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
    this.batch = undefined;
    this.resolved = item.resolved;
    this.plugin.select(item.id);
    this.sync(true);
    const el = this.cards.get(item.id) ?? this.form;
    el.scrollIntoView({ block: "nearest" });
  }

  private drawCard(file: TFile, item: Annotation, line: number | null) {
    const card = this.list.createEl("article", { cls: "na-card" });
    this.cards.set(item.id, card);
    const selected = this.batch;
    if (selected) {
      const label = card.createEl("label", { cls: "na-batch-item" });
      const box = label.createEl("input", { type: "checkbox", cls: "na-batch-check" });
      box.checked = selected.has(item.id);
      box.onchange = () => {
        if (box.checked) selected.set(item.id, item);
        else selected.delete(item.id);
      };
      const info = label.createSpan();
      info.createSpan({ cls: "na-quote", text: item.anchor.quote });
      info.createSpan({ cls: "na-body", text: item.body });
      if (item.replies?.length) info.createSpan({ cls: "na-reply-count", text: item.replies.length + " 条回复" });
      return;
    }
    card.toggleClass("na-active", this.plugin.activeId === item.id);
    const row = card.createDiv("na-row");
    row.createSpan({ cls: line ? "na-line" : "na-lost", text: line ? "第 " + line + " 行" : "原文已变化" });
    row.createSpan({ cls: "na-date", text: dateFormat.format(item.updatedAt) });
    iconButton(row, "回复", "reply", () => this.beginDraft(file, {
      original: item, anchor: item.anchor, reply: {}, text: "", busy: false,
    })).addClass("na-reply-add");
    iconButton(row, item.resolved ? "重新打开" : "标记为已解决", item.resolved ? "rotate-ccw" : "check", async () => {
      if (await this.plugin.persist(this.plugin.store.revise(item, { resolved: !item.resolved }))) {
        if (this.plugin.activeId === item.id) this.plugin.select();
      }
    });
    const edit = () => this.compose(file, item.anchor, item);
    iconButton(row, "更多操作", "ellipsis", event => {
      const menu = new Menu();
      menu.addItem(entry => entry.setTitle("编辑批注").setIcon("pencil").onClick(edit));
      menu.addItem(entry => entry.setTitle(RELOCATE).setIcon("link").onClick(() => this.rebind(file, item)));
      menu.addSeparator();
      menu.addItem(entry => entry.setTitle("删除批注").setIcon("trash-2").onClick(() => {
        new DeleteDialog(this.plugin, [item], async () => {
          if (await this.plugin.persist(this.plugin.store.revise(item, null)) && this.plugin.activeId === item.id) {
            this.plugin.select();
          }
        }).open();
      }));
      menu.showAtMouseEvent(event);
    });

    const content = card.createDiv("na-content");
    content.createDiv({ cls: "na-quote", text: item.anchor.quote });
    const body = content.createDiv({ cls: "na-body", text: item.body });
    body.ondblclick = edit;
    this.drawReplies(card, file, item);
    if (line === null) {
      const rebind = card.createEl("button", { cls: "na-rebind", text: RELOCATE });
      rebind.onclick = () => this.rebind(file, item);
      return;
    }
    content.setAttribute("role", "button");
    content.setAttribute("aria-label", "跳到第 " + line + " 行，" + item.body);
    content.tabIndex = 0;
    const navigate = () => {
      if (!content.isConnected) return;
      const view = this.plugin.current();
      const selection = content.ownerDocument.getSelection();
      if (!view || view.file !== file || (selection && !selection.isCollapsed && content.contains(selection.anchorNode))) return;
      this.plugin.select(item.id);
      for (const [id, el] of this.cards) el.toggleClass("na-active", id === item.id);
      void jump(view, item).catch(() => new Notice("无法打开这段原文，请重试。"));
    };
    content.onclick = event => {
      window.clearTimeout(this.pendingJump);
      // 只为批注正文留出双击时间，摘录和键盘操作仍立即定位。
      if (event.target !== body || event.detail === 0) navigate();
      else if (event.detail === 1) this.pendingJump = window.setTimeout(navigate, 350);
    };
    content.onkeydown = event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        content.click();
      }
    };
  }

  private drawReplies(card: HTMLElement, file: TFile, item: Annotation) {
    if (item.replies?.length) {
      const thread = card.createDiv("na-thread");
      for (const reply of item.replies) {
        const entry = thread.createDiv("na-reply");
        const row = entry.createDiv("na-row");
        row.createSpan({ cls: "na-date", text: dateFormat.format(reply.createdAt) +
          (reply.updatedAt > reply.createdAt ? " · 已编辑" : "") });
        const editReply = () => this.beginDraft(file, {
          original: item, anchor: item.anchor, reply: { editing: reply }, text: reply.body, busy: false,
        });
        iconButton(row, "编辑回复", "pencil", editReply);
        iconButton(row, "删除回复", "trash-2", () => {
          new DeleteDialog(this.plugin, [item], async () => {
            if (file.path !== item.path || this.app.vault.getFileByPath(item.path) !== file) {
              new Notice("原笔记已移动或删除，请重新打开笔记。");
              return;
            }
            await this.plugin.persist(this.plugin.store.reviseReply(item, reply, null));
          }, reply).open();
        });
        entry.createDiv({ cls: "na-reply-body", text: reply.body }).ondblclick = editReply;
      }
    }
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
  private readonly items: Annotation[];
  private readonly confirmDeletion: () => Promise<void>;

  private readonly reply?: Reply;

  constructor(plugin: AnnotationPlugin, items: Annotation[], confirmDeletion: () => Promise<void>, reply?: Reply) {
    super(plugin.app);
    this.items = items;
    this.reply = reply;
    this.confirmDeletion = confirmDeletion;
  }

  onOpen() {
    const first = this.items[0]!;
    this.setTitle(this.reply ? "删除这条回复？" : "删除 " + this.items.length + " 条批注？");
    this.contentEl.createEl("p", { text: first.path, cls: "na-delete-path" });
    this.contentEl.createDiv({ cls: "na-delete-body", text: this.reply?.body ?? this.items.map(item => item.body).join("\n\n") });
    const count = this.items.reduce((sum, item) => sum + (item.replies?.length ?? 0), 0);
    const warning = this.reply ? "原批注和其他回复会保留。" :
      (count ? "同时删除 " + count + " 条回复。笔记正文会保留。" : "笔记正文会保留。");
    this.contentEl.createEl("p", { text: warning + "删除后无法撤销。" });
    const row = this.contentEl.createDiv("modal-button-container");
    const cancel = row.createEl("button", { text: "取消" });
    cancel.onclick = () => this.close();
    const remove = row.createEl("button", { cls: "mod-warning", text: this.reply ? "删除回复" : "删除批注" });
    remove.onclick = async () => {
      remove.disabled = cancel.disabled = true;
      await this.confirmDeletion();
      this.close();
    };
    cancel.focus();
  }
}
