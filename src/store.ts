import type { Anchor } from "./anchor.ts";

export interface Annotation {
  id: string;
  path: string;
  anchor: Anchor;
  body: string;
  resolved: boolean;
  createdAt: number;
  updatedAt: number;
}

interface SavedData {
  version: 1;
  items: Annotation[];
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function natural(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function validItem(item: unknown): item is Annotation {
  if (!object(item) || !object(item.anchor)) return false;
  const a = item.anchor;
  return nonempty(item.id) && nonempty(item.path) && nonempty(item.body) &&
    typeof item.resolved === "boolean" && natural(item.createdAt) && item.createdAt < 8.64e15 &&
    natural(item.updatedAt) && item.updatedAt < 8.64e15 &&
    natural(a.start) && nonempty(a.quote) && typeof a.prefix === "string" &&
    typeof a.suffix === "string" && natural(a.occurrences) && natural(a.ordinal) && a.ordinal < a.occurrences;
}

export class InvalidData extends Error {}
export class Conflict extends Error {}

function parseData(data: unknown, previouslyPopulated: boolean): Annotation[] {
  if (data == null && !previouslyPopulated) return [];
  if (!object(data) || data.version !== 1 || !Array.isArray(data.items) ||
    !data.items.every(validItem) || new Set(data.items.map(item => item.id)).size !== data.items.length) {
    throw new InvalidData();
  }
  return data.items;
}

// 串行读写。失败会返回给发起操作的界面，后续操作仍可重试。
export class AnnotationStore {
  private items: Annotation[] = [];
  private pending = Promise.resolve();
  private readable = false;
  private readonly load: () => Promise<unknown>;
  private readonly save: (data: SavedData) => Promise<void>;

  constructor(load: () => Promise<unknown>, save: (data: SavedData) => Promise<void>) {
    this.load = load;
    this.save = save;
  }

  forPath(path: string): Annotation[] {
    return this.items.filter(item => item.path === path);
  }

  private run(action: () => Promise<void>) {
    const result = this.pending.then(action);
    this.pending = result.catch(() => undefined);
    return result;
  }

  reload() {
    return this.run(async () => {
      this.readable = false;
      this.items = parseData(await this.load(), this.items.length > 0);
      this.readable = true;
    });
  }

  private change(transform: (items: Annotation[]) => Annotation[], affected?: (item: Annotation) => boolean) {
    return this.run(async () => {
      if (!this.readable) throw new Error("批注数据无法读取");
      if (affected && !this.items.some(affected)) return;
      // 同步工具可能已写入新数据，而 Obsidian 尚未通知插件。
      this.items = parseData(await this.load(), this.items.length > 0);
      const next = transform(this.items);
      await this.save({ version: 1, items: next });
      this.items = next;
    });
  }

  add(item: Annotation) {
    return this.change(items => {
      if (items.some(other => other.id === item.id)) throw new Conflict();
      return [...items, item];
    });
  }

  // 编辑期间文件可能已改名。保留最新路径，但不覆盖其他窗口对同一条批注的修改。
  revise(original: Annotation, patch: Partial<Pick<Annotation, "anchor" | "body" | "resolved">> | null) {
    return this.change(items => {
      const index = items.findIndex(item => item.id === original.id);
      const current = items[index];
      if (!current || current.updatedAt !== original.updatedAt || current.body !== original.body ||
          current.resolved !== original.resolved || JSON.stringify(current.anchor) !== JSON.stringify(original.anchor)) {
        throw new Conflict();
      }
      const next = items.slice();
      if (patch === null) next.splice(index, 1);
      else next[index] = { ...current, ...patch, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
      return next;
    });
  }

  rename(oldPath: string, path: string) {
    const matches = (item: Annotation) => item.path === oldPath || item.path.startsWith(oldPath + "/");
    return this.change(items => items.map(item =>
      matches(item) ? { ...item, path: path + item.path.slice(oldPath.length) } : item), matches);
  }
}
