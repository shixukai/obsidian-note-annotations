import { MarkdownView, Notice, Plugin, TFolder, type TFile } from "obsidian";
import type { Anchor } from "./anchor.ts";
import { editorMarks } from "./marks.ts";
import { selectionButton } from "./selection-button.ts";
import { capture } from "./selection.ts";
import { AnnotationStore, Conflict, InvalidData, type Annotation, type Reply } from "./store.ts";
import { AnnotationPanel, PANEL } from "./panel.ts";

export type Draft = {
  anchor: Anchor;
  text: string;
  busy: boolean;
} & (
  | { original?: Annotation; reply?: never }
  | { original: Annotation; reply: { editing?: Reply } }
);

export default class AnnotationPlugin extends Plugin {
  private readonly fs = this.app.vault.adapter;
  readonly store = new AnnotationStore({
    exists: path => this.fs.exists(path),
    read: path => this.fs.read(path),
    create: (path, data) => this.app.vault.create(path, data),
    process: (path, fn) => this.fs.process(path, fn),
    rename: (from, to) => this.fs.rename(from, to),
  });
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
      const dir = this.manifest.dir ?? this.app.vault.configDir + "/plugins/" + this.manifest.id;
      const count = await this.store.migrate(dir + "/data.json");
      if (count) {
        const skipped = count.missing ? "另有 " + count.missing + " 条找不到原笔记，已保留在备份中。" : "";
        new Notice("已迁移 " + count.migrated + " 条批注，旧数据已备份。" + skipped, 8000);
      }
    } catch {
      new Notice("旧批注迁移未完成，原数据已保留。请检查笔记路径、同名批注文件和写入权限，再重新启用插件。", 10000);
      return;
    }
    const { workspace, vault } = this.app;
    this.registerView(PANEL, leaf => new AnnotationPanel(leaf, this));
    this.registerEditorExtension(this.marks.extension);
    this.registerEditorExtension(selectionButton(view => void this.add(view)));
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
    const load = (file: TFile | null) => {
      if (file?.extension.toLowerCase() === "md") {
        void this.persist(this.store.reload(file.path), "无法读取这篇笔记的批注文件。");
      }
    };
    this.registerEvent(workspace.on("file-open", file => { switchNote(); load(file); }));
    const reloadSidecar = (path: string) => {
      if (!path.endsWith(".annotations.json")) return;
      const note = path.slice(0, -".annotations.json".length) + ".md";
      load(vault.getFileByPath(note));
    };
    this.registerEvent(vault.on("modify", file => reloadSidecar(file.path)));
    this.registerEvent(vault.on("create", file => {
      if (workspace.layoutReady) reloadSidecar(file.path);
    }));
    this.registerEvent(workspace.on("layout-change", switchNote));
    this.registerEvent(vault.on("rename", (file, oldPath) => {
      if (file instanceof TFolder || (/\.md$/i.test(oldPath) && /\.md$/i.test(file.path))) {
        void this.persist(this.store.rename(oldPath, file.path, file instanceof TFolder),
          "批注文件移动失败，请检查原路径和目标路径。");
      }
    }));
    let timer: number | undefined;
    this.registerEvent(workspace.on("editor-change", (_editor, info) => {
      if (info.file !== this.current()?.file || !this.panels().length) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => this.renderPanels(), 240);
    }));
    this.register(() => window.clearTimeout(timer));
    workspace.onLayoutReady(() => {
      for (const leaf of workspace.getLeavesOfType("markdown")) {
        if (leaf.view instanceof MarkdownView) load(leaf.view.file);
      }
      this.refresh();
    });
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
        new Notice("批注文件缺失或格式异常。请检查笔记同目录的 .annotations.json 文件。", 9000);
      } else new Notice(failure, 7000);
      return false;
    }
    this.refresh();
    return true;
  }
}
