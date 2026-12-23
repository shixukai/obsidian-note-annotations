import { test } from "node:test";
import assert from "node:assert/strict";
import { AnnotationStore, Conflict, type Annotation } from "../src/store.ts";
import { createAnchor } from "../src/anchor.ts";

function item(id: string, path = "记录/会议.md"): Annotation {
  return { id, path, body: "补充时间", resolved: false, anchor: createAnchor("明天开会", 0, 2), createdAt: 1, updatedAt: 1 };
}

test("连续保存并改名后，重启可读回批注，保留同名前缀的其他文件夹", async () => {
  let disk: unknown = null;
  const store = new AnnotationStore(async () => disk, async data => { disk = structuredClone(data); });
  await store.reload();
  const first = item("一");
  await Promise.all([store.add(first), store.add(item("二", "记录本/会议.md")),
    store.rename("记录", "归档"), store.rename("归档/会议.md", "归档/周会.md")]);
  await store.revise(first, { body: "补充地点", resolved: true });
  await store.reload();
  const saved = store.forPath("归档/周会.md")[0]!;
  assert.equal(saved.body, "补充地点");
  assert.equal(saved.resolved, true);
  assert.equal(store.forPath("记录本/会议.md").length, 1);
  await assert.rejects(store.revise(first, null), Conflict);
  await store.revise(saved, null);
  await store.reload();
  assert.deepEqual(store.forPath("归档/周会.md"), []);
});

test("保存失败不改写内存，也不阻塞重试", async () => {
  let offline = true;
  const store = new AnnotationStore(async () => null, async () => { if (offline) throw new Error("磁盘写入失败"); });
  await store.reload();
  const first = item("一");
  await assert.rejects(store.add(first));
  assert.deepEqual(store.forPath(first.path), []);
  offline = false;
  await store.add(first);
  assert.deepEqual(store.forPath(first.path), [first]);
});

test("遇到异常或未知版本的数据，保留上次成功读取的批注并停止写入", async () => {
  const first = item("一");
  let disk: unknown = { version: 1, items: [first] };
  let writes = 0;
  const store = new AnnotationStore(async () => disk, async () => { writes++; });
  await store.reload();
  for (disk of [null, { version: 2, items: [] }, { version: 1, items: [{ ...first, anchor: {} }] },
    { version: 1, items: [{ ...first, updatedAt: Number.MAX_SAFE_INTEGER }] }, { version: 1, items: [first, first] }]) {
    await assert.rejects(store.reload());
    await assert.rejects(store.revise(first, null));
    assert.deepEqual(store.forPath(first.path), [first]);
  }
  assert.equal(writes, 0);
});

test("磁盘数据已被外部更新时，新增保留外部修改，旧编辑不能覆盖新内容", async () => {
  const first = item("一");
  let disk = { version: 1, items: [first] };
  const store = new AnnotationStore(async () => disk, async data => { disk = data; });
  await store.reload();
  disk = { version: 1, items: [{ ...first, body: "外部修改" }] };
  await store.add(item("二"));
  await assert.rejects(store.revise(first, { body: "已过时" }), Conflict);
  assert.deepEqual(disk.items.map(entry => entry.body), ["外部修改", "补充时间"]);
});
