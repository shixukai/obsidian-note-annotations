import { MarkdownView, Notice, Plugin, type TFile } from "obsidian";
import type { Anchor } from "./anchor.ts";
import { editorMarks } from "./marks.ts";
import { capture } from "./selection.ts";
import { AnnotationStore, Conflict, InvalidData, type Annotation } from "./store.ts";
import { AnnotationPanel, PANEL } from "./panel.ts";

export interface Draft {
  anchor: Anchor;
  original?: Annotation;
  text: string;
  busy: boolean;
}

export default class AnnotationPlugin extends Plugin {
  readonly store = new AnnotationStore(async () => {
    const data: unknown = await this.loadData();
    // Obsidian 也会为无法解析的 JSON 返回 null，不能把损坏的文件当作首次使用。
    if (data == null) {
      const dir = this.manifest.dir ?? this.app.vault.configDir + "/plugins/" + this.manifest.id;
      if (await this.app.vault.adapter.exists(dir + "/data.json")) throw new InvalidData();
    }
    return data;
  }, data => this.saveData(data));
  readonly drafts = new WeakMap<TFile, Draft>();
  activeId?: string;
  private readonly marks = editorMarks(
    path => this.store.forPath(path),
    path => {
      const file = this.app.vault.getFileByPath(path);
      const draft = file && this.drafts.get(file);
      return draft && !draft.original ? draft.anchor : undefined;
    },
    () => this.activeId,
    (path, id) => void this.showMark(path, id)
  );

  async onload() {
    try {
      await this.store.reload();
    } catch {
      new Notice("无法读取批注。请检查划词批注目录里的 data.json 后重新启用插件。", 10000);
      return;
    }
    const { workspace, vault } = this.app;
    this.registerView(PANEL, leaf => new AnnotationPanel(leaf, this));
    this.registerEditorExtension(this.marks.extension);
    this.addRibbonIcon("messages-square", "查看批注", () => void this.panel());
    this.addCommand({ id: "show", name: "查看批注", callback: () => this.panel() });
    this.addCommand({
      id: "add", name: "添加批注", icon: "message-square-plus",
      editorCheckCallback: (checking, editor, info) => {
        if (!(info instanceof MarkdownView) || !info.file || !editor.somethingSelected()) return false;
        if (!checking) void this.add(info);
        return true;
      },
    });
    this.registerEvent(workspace.on("editor-menu", (menu, editor, info) => {
      if (!(info instanceof MarkdownView) || !info.file || !editor.somethingSelected()) return;
      menu.addItem(item => item.setIcon("message-square-plus").setTitle("添加批注")
        .onClick(() => this.add(info)));
    }));

    const switchNote = () => {
      const path = this.current()?.file?.path;
      if (this.activeId && (!path || !this.store.forPath(path).some(item => item.id === this.activeId))) {
        this.select(undefined);
      }
      for (const panel of this.panels()) panel.sync();
    };
    this.registerEvent(workspace.on("active-leaf-change", switchNote));
    this.registerEvent(workspace.on("file-open", switchNote));
    this.registerEvent(workspace.on("layout-change", switchNote));
    this.registerEvent(vault.on("rename", (file, oldPath) => {
      void this.persist(this.store.rename(oldPath, file.path), "笔记已改名，但批注路径更新失败。");
    }));
    let timer: number | undefined;
    this.registerEvent(workspace.on("editor-change", (_editor, info) => {
      if (info.file !== this.current()?.file || !this.panels().length) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => this.renderPanels(), 240);
    }));
    this.register(() => window.clearTimeout(timer));
    workspace.onLayoutReady(() => this.refresh());
  }

  async onExternalSettingsChange() {
    try {
      await this.store.reload();
    } catch {
      new Notice("外部修改后的批注数据无法读取，已暂停保存。请检查 data.json。", 10000);
      return;
    }
    this.refresh();
  }

  current() {
    const workspace = this.app.workspace;
    const view = workspace.getActiveViewOfType(MarkdownView) ?? workspace.getMostRecentLeaf()?.view;
    return view instanceof MarkdownView ? view : null;
  }

  private panels(): AnnotationPanel[] {
    return this.app.workspace.getLeavesOfType(PANEL)
      .flatMap(leaf => leaf.view instanceof AnnotationPanel ? [leaf.view] : []);
  }

  async panel() {
    try {
      const leaf = await this.app.workspace.ensureSideLeaf(PANEL, "right", { active: false, reveal: true });
      if (leaf.view instanceof AnnotationPanel) {
        leaf.view.sync();
        return leaf.view;
      }
    } catch {
      new Notice("无法打开批注侧栏。请重新启用划词批注。");
      return null;
    }
    new Notice("批注侧栏尚未就绪，请重试。");
    return null;
  }

  async add(view: MarkdownView) {
    const file = view.file;
    if (!file || view.getMode() !== "source") {
      new Notice("请在编辑模式下选择文字。");
      return;
    }
    const anchor = capture(view.editor);
    if (!anchor) return;
    const panel = await this.panel();
    if (!panel || this.current()?.file !== file) return;
    panel.compose(file, anchor);
  }

  private async showMark(path: string, id: string) {
    const item = this.store.forPath(path).find(item => item.id === id);
    if (!item) return;
    const panel = await this.panel();
    if (panel && this.current()?.file?.path === path) panel.reveal(item);
  }

  select(id?: string) {
    this.activeId = id;
    this.marks.refresh();
  }

  private renderPanels() {
    for (const panel of this.panels()) panel.sync(true);
  }

  refresh() {
    this.marks.refresh();
    this.renderPanels();
  }

  async persist(write: Promise<void>, failure = "批注未保存，请检查目录写入权限和存储空间后重试。") {
    try {
      await write;
    } catch (error) {
      if (error instanceof Conflict) {
        this.refresh();
        new Notice("该批注已被修改或删除。如有草稿，请先复制，再取消编辑并核对最新内容。", 7000);
      } else if (error instanceof InvalidData) {
        new Notice("批注未保存。请先备份并检查划词批注目录里的 data.json，再重新启用插件。", 9000);
      } else new Notice(failure, 7000);
      return false;
    }
    this.refresh();
    return true;
  }
}
