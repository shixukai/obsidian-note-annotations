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

interface Files {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  create(path: string, text: string): Promise<unknown>;
  process(path: string, update: (text: string) => string): Promise<string>;
  rename(from: string, to: string): Promise<void>;
}

export function sidecar(path: string) {
  if (!/\.md$/i.test(path) || /[\\:\0]/.test(path) ||
    path.split("/").some(part => !part || part.startsWith("."))) throw new InvalidData();
  return path.slice(0, -3) + ".annotations.json";
}

function parse(raw: string, path?: string): Annotation[] {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new InvalidData(); }
  if (!object(value) || value.version !== (path ? 2 : 1) || !Array.isArray(value.items)) throw new InvalidData();
  const items = value.items.map((entry: unknown) => {
    const item = path && object(entry) ? { ...entry, path } : entry;
    if (!validItem(item)) throw new InvalidData();
    return item;
  });
  if (new Set(items.map(item => item.id)).size !== items.length) throw new InvalidData();
  return items;
}

// 路径由所在目录和文件名决定，两份文件一起复制后，副本只读写自身的批注。
function encode(items: Annotation[]) {
  return JSON.stringify({ version: 2, items: items.map(({path: _path, ...rest}) => rest) }, null, 2) + "\n";
}

export class AnnotationStore {
  private cache = new Map<string, Annotation[]>();
  private pending = Promise.resolve();
  private readonly files: Files;

  constructor(files: Files) { this.files = files; }

  forPath(path: string) { return this.cache.get(path) ?? []; }

  private run<T>(action: () => Promise<T>) {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(path: string) {
    const file = sidecar(path);
    if (await this.files.exists(file)) return parse(await this.files.read(file), path);
    if (this.forPath(path).length) throw new InvalidData();
    return [];
  }

  reload(path: string) {
    return this.run(async () => { this.cache.set(path, await this.read(path)); });
  }

  private async write(path: string, transform: (items: Annotation[]) => Annotation[], requireExisting = false) {
    const file = sidecar(path);
    if (!await this.files.exists(path)) throw new Conflict();
    let next: Annotation[];
    if (await this.files.exists(file)) {
      const result = await this.files.process(file, raw => {
        const current = parse(raw, path);
        this.cache.set(path, current);
        return encode(transform(current));
      });
      next = parse(result, path);
    } else {
      if (requireExisting) throw new Conflict();
      if (this.forPath(path).length) throw new InvalidData();
      next = transform([]);
      await this.files.create(file, encode(next));
    }
    this.cache.set(path, next);
  }

  migrate(legacy: string) {
    return this.run(async () => {
      if (!await this.files.exists(legacy)) return null;
      const raw = await this.files.read(legacy);
      const backup = legacy.replace(/data\.json$/, "data-v1.backup.json");
      if (await this.files.exists(backup)) {
        // 同步工具可能重新下载旧文件。不要恢复用户后来删除的批注。
        if (await this.files.read(backup) === raw) return null;
        throw new Conflict();
      }
      const items = parse(raw);
      let missing = 0;
      const groups = new Map<string, Annotation[]>();
      for (const item of items) {
        sidecar(item.path);
        if (!groups.has(item.path)) groups.set(item.path, []);
        groups.get(item.path)!.push(item);
      }
      for (const [path, incoming] of groups) {
        if (!await this.files.exists(path)) {
          missing += incoming.length;
          continue;
        }
        const merge = (current: Annotation[]) => {
          const seen = new Map(current.map(i => [i.id, i]));
          const added = incoming.filter(item => {
            const old = seen.get(item.id);
            if (old && encode([item]) !== encode([old])) throw new Conflict();
            return !old;
          });
          return added.length ? [...current, ...added] : current;
        };
        const before = await this.read(path);
        if (merge(before) !== before) await this.write(path, merge);
        const saved = await this.read(path);
        if (merge(saved) !== saved) throw new InvalidData();
        this.cache.set(path, saved);
      }
      if (await this.files.read(legacy) !== raw) throw new Conflict();
      if (await this.files.exists(backup)) throw new Conflict();
      await this.files.rename(legacy, backup);
      return { migrated: items.length - missing, missing };
    });
  }

  add(item: Annotation) {
    return this.run(() => this.write(item.path, items => {
      if (items.some(other => other.id === item.id)) throw new Conflict();
      return [...items, item];
    }));
  }

  revise(original: Annotation, patch: Partial<Pick<Annotation, "anchor" | "body" | "resolved">> | null) {
    return this.run(() => this.write(original.path, items => {
      const index = items.findIndex(item => item.id === original.id);
      const current = items[index];
      if (!current || encode([current]) !== encode([original])) throw new Conflict();
      const next = items.slice();
      if (patch === null) next.splice(index, 1);
      else next[index] = { ...current, ...patch, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
      return next;
    }));
  }

  async removeMany(originals: readonly Annotation[]): Promise<void> {
    const path = originals[0]?.path;
    if (!path) throw new Conflict();
    // 在进入写入队列前固定用户确认的范围和内容。
    const snapshots = new Map<string, string>();
    for (const item of originals) {
      if (item.path !== path || snapshots.has(item.id)) throw new Conflict();
      snapshots.set(item.id, encode([item]));
    }
    return this.run(() => this.write(path, items => {
      const kept = items.filter(item => {
        const expected = snapshots.get(item.id);
        if (expected === undefined) return true;
        if (encode([item]) !== expected) throw new Conflict();
        return false;
      });
      if (items.length - kept.length !== snapshots.size) throw new Conflict();
      return kept;
    }, true));
  }

  rename(oldPath: string, path: string, folder = false) {
    return this.run(async () => {
      // 目录移动时系统已一起移动其中的 JSON。
      if (folder) {
        for (const [key, items] of [...this.cache]) {
          if (!key.startsWith(oldPath + "/")) continue;
          const dest = path + key.slice(oldPath.length);
          this.cache.delete(key);
          this.cache.set(dest, items.map(item => ({ ...item, path: dest })));
        }
        return;
      }
      const from = sidecar(oldPath), to = sidecar(path);
      if (from === to) return;
      if (await this.files.exists(from)) {
        if (await this.files.exists(to)) throw new Error("目标批注文件已存在");
        parse(await this.files.read(from), oldPath);
        await this.files.rename(from, to);
      }
      this.cache.delete(oldPath);
      this.cache.delete(path);
      this.cache.set(path, await this.read(path));
    });
  }
}
