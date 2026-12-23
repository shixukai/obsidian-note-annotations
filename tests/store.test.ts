import { test } from "node:test";
import assert from "node:assert/strict";
import { AnnotationStore, Conflict, InvalidData, type Annotation, type Reply } from "../src/store.ts";
import { createAnchor } from "../src/anchor.ts";

function item(id: string, path = "记录/会议.md"): Annotation {
  return { id, path, body: "补充时间", resolved: false, anchor: createAnchor("明天开会", 0, 2), createdAt: 1, updatedAt: 1 };
}

const legacy = ".obsidian/plugins/note-annotations/data.json";
function setup() {
  const files = new Map<string, string>([["记录/会议.md", "明天开会"], ["其他/会议.md", "明天开会"]]);
  const processed: string[] = [];
  const store = new AnnotationStore({
    exists: async path => files.has(path),
    read: async path => files.get(path)!,
    process: async (p, fn) => {
      processed.push(p);
      const data = fn(files.get(p)!);
      files.set(p, data);
      return data;
    },
    create: async (p, text) => { assert.ok(!files.has(p)); files.set(p, text); },
    rename: async (from, to) => { assert.ok(!files.has(to)); files.set(to, files.get(from)!); files.delete(from); },
  });
  return { files, store, processed };
}
const note = "记录/会议.md", json = "记录/会议.annotations.json";
test("旧批注按完整路径拆分，保留状态和原始备份，重启不会复活已删除记录", async () => {
  const { files, store } = setup();
  const a = item("一"), b = { ...item("二","其他/会议.md"), resolved: true };
  const raw = JSON.stringify({version:1,items:[a,b]});
  files.set(legacy,raw);
  assert.deepEqual(await store.migrate(legacy),{migrated:2, missing:0});
  assert.equal(files.get(legacy.replace("data.json","data-v1.backup.json")),raw);
  assert.deepEqual(store.forPath(note),[a]);
  assert.deepEqual(store.forPath(b.path),[b]);
  assert.ok(!files.get(json)!.includes(note));
  await store.revise(a,null);
  assert.equal(await store.migrate(legacy),null);
  files.set(legacy,raw);
  assert.equal(await store.migrate(legacy),null);
  await store.reload(note);
  assert.deepEqual(store.forPath(note),[]);
});

test("迁移遇到损坏文件不覆盖，修复后可重试，已写入的数据不重复",async()=>{
  const {files,store}=setup();
  const second="其他/会议.annotations.json";
  files.set(legacy,JSON.stringify({version:1,items:[item("一"),item("二","其他/会议.md")]}));
  files.set(second,"bad");
  await assert.rejects(store.migrate(legacy));
  assert.equal(files.get(second),"bad");
  assert.ok(files.has(legacy));
  files.set(second,JSON.stringify({version:2,items:[]}));
  await store.migrate(legacy);
  assert.equal(store.forPath(note).length,1);
});

test("复制后相互独立，重命名保留批注，目标已存在时拒绝覆盖",async()=>{
  const {files,store}=setup();
  const a=item("一");
  await store.add(a);
  const target="其他/会议.md", other="其他/会议.annotations.json";
  files.set(other,files.get(json)!);
  await store.reload(target);
  await store.revise(store.forPath(target)[0]!,{body:"新内容"});
  await assert.rejects(store.rename(note,target),/目标批注文件已存在/);
  await store.rename(note,"记录/新名.md");
  assert.ok(!files.has(json));
  assert.equal(store.forPath("记录/新名.md")[0]?.body,a.body);
  assert.equal(store.forPath(target)[0]?.body,"新内容");
});

test("连续写入保留外部更新，旧编辑和异常文件均不能覆盖",async()=>{
  const {files,store}=setup();
  const a=item("一");
  await Promise.all([store.add(a),store.add(item("二"))]);
  files.set(json,files.get(json)!.replace("补充时间","外部修改"));
  await assert.rejects(store.revise(a,null),Conflict);
  assert.equal(store.forPath(note).length,2);
  assert.equal(store.forPath(note)[0]?.body,"外部修改");
  for(const content of ["bad", '{"version":3,"items":[]}',files.get(json)!.replace('"updatedAt": 1','"updatedAt": 9999999999999999')]){
    files.set(json,content);
    await assert.rejects(store.add(item("三")));
    assert.equal(files.get(json),content);
  }
  files.delete(json);
  await assert.rejects(store.add(item("三")));
});

test("拒绝越界路径，迁移失败原数据仍在",async()=>{
  const {files,store}=setup();
  files.set(legacy,JSON.stringify({version:1,items:[item("一","../坏.md")]}));
  await assert.rejects(store.migrate(legacy));
  assert.ok(files.has(legacy));
});

test("原笔记已被删除时，其他笔记正常迁移，缺失项保留在备份中", async () => {
  const { files, store } = setup();
  const raw = JSON.stringify({version:1,items:[item("一","不存在.md"),item("二")]});
  files.set(legacy,raw);
  assert.deepEqual(await store.migrate(legacy),{migrated:1,missing:1});
  assert.equal(files.get(legacy.replace("data.json","data-v1.backup.json")),raw);
  assert.equal(store.forPath(note)[0]?.id,"二");
  assert.ok(!files.has("不存在.annotations.json"));
});

test("首次写入失败时不显示未保存数据，恢复后可重试", async () => {
  const {files,store}=setup();
  files.delete(note);
  await assert.rejects(store.add(item("一")));
  assert.deepEqual(store.forPath(note),[]);
  files.set(note,"明天开会");
  await store.add(item("一"));
  assert.equal(store.forPath(note).length,1);
});

test("一批只写一次，保留未选中的外部更新和其他笔记的同名批注", async () => {
  const { files, store, processed } = setup();
  const a = item("一"), b = item("二"), c = item("三"), other = item("一", "其他/会议.md");
  await Promise.all([a, b, c, other].map(value => store.add(value)));
  files.set(json, files.get(json)!.replace("补充时间", "外部修改"));
  processed.length = 0;
  const selection = [c, b];
  const deletion = store.removeMany(selection);
  selection.push(a);
  await deletion;
  assert.deepEqual(processed, [json]);
  await store.reload(note);
  assert.deepEqual(store.forPath(note), [{ ...a, body: "外部修改" }]);
  assert.deepEqual(store.forPath(other.path), [other]);
});

test("批量删除遇到任一条变化或缺失时拒绝整批，批注文件消失后不重建", async () => {
  const { files, store } = setup();
  const a = item("一"), b = { ...item("二"), body: "原始内容" };
  await store.add(a);
  await store.add(b);
  const changed = files.get(json)!.replace("原始内容", "外部修改");
  files.set(json, changed);
  await assert.rejects(store.removeMany([a, b]), Conflict);
  assert.equal(files.get(json), changed);
  await store.revise(store.forPath(note)[1]!, null);
  const before = files.get(json);
  await assert.rejects(store.removeMany([a, b]), Conflict);
  assert.equal(files.get(json), before);
  files.delete(json);
  await assert.rejects(store.removeMany([a]), Conflict);
  assert.equal(files.has(json), false);
});

test("空选区、重复 ID 和跨笔记删除在读写前被拒绝", async () => {
  const { store, processed } = setup();
  const a = item("一"), b = item("二");
  await store.add(a);
  await store.add(b);
  processed.length = 0;
  for (const batch of [[], [a, a], [a, { ...b, path: "其他/会议.md" }]]) {
    await assert.rejects(store.removeMany(batch), Conflict);
  }
  assert.deepEqual(processed, []);
  assert.deepEqual(store.forPath(note), [a, b]);
});

const first: Reply = { id: "r1", body: "上午十点", createdAt: 2, updatedAt: 2 };
const second: Reply = { id: "r2", body: "我会参加。", createdAt: 3, updatedAt: 3 };

test("旧版批注能追加回复，修改和删除仅影响指定回复，父批注时间不变", async () => {
  const { files, store } = setup();
  const a = item("一");
  await store.add(a);
  await store.reload(note);
  const current = () => store.forPath(note)[0]!;
  assert.equal(current().replies, undefined);
  await store.addReply(current(), first);
  await store.addReply(current(), second);
  assert.deepEqual(current(), { ...a, replies: [first, second] });
  await store.reviseReply(current(), first, "改为下午两点");
  const edited = current().replies![0]!;
  assert.ok(edited.updatedAt > first.updatedAt);
  assert.deepEqual(edited, { ...first, body: "改为下午两点", updatedAt: edited.updatedAt });
  await store.reviseReply(current(), second, null);
  await store.reload(note);
  assert.deepEqual(current(), { ...a, replies: [edited] });
  assert.equal(JSON.parse(files.get(json)!).version, 2);
  await store.reviseReply(current(), edited, null);
  assert.deepEqual(current(), { ...a, replies: [] });
});

test("回复并发更新后，旧快照不能覆盖讨论或删除整条批注", async () => {
  const { files, store } = setup();
  const a = item("一");
  await store.add(a);
  const added = store.addReply(a, first);
  const concurrent = store.addReply(a, second);
  await added;
  await assert.rejects(concurrent, Conflict);
  await assert.rejects(store.revise(a, null), Conflict);
  await assert.rejects(store.removeMany([a]), Conflict);
  const before = store.forPath(note)[0]!;
  const changed = files.get(json)!.replace(first.body, "外部修改");
  files.set(json, changed);
  await assert.rejects(store.reviseReply(before, first, "我的修改"), Conflict);
  const latest = store.forPath(note)[0]!;
  await assert.rejects(store.reviseReply(latest, first, null), Conflict);
  await assert.rejects(store.reviseReply(latest, second, "不存在"), Conflict);
  assert.equal(files.get(json), changed);
});

test("拒绝空白回复、重复标识和损坏的回复数据，保留原文件", async () => {
  const { files, store } = setup();
  const a = { ...item("一"), replies: [first] };
  await store.add(a);
  const before = files.get(json);
  await assert.rejects(store.addReply(a, first), Conflict);
  await assert.rejects(store.addReply(a, { ...second, body: "  " }), InvalidData);
  await assert.rejects(store.reviseReply(a, first, "\n"), InvalidData);
  assert.equal(files.get(json), before);
  for (const replies of [null, {}, [first, first], [{ ...first, id: "" }], [{ ...first, updatedAt: -1 }]]) {
    const raw = JSON.stringify({ version: 2, items: [{ ...a, replies }] });
    files.set(json, raw);
    await assert.rejects(store.reload(note), InvalidData);
    await assert.rejects(store.addReply(a, second), InvalidData);
    assert.equal(files.get(json), raw);
  }
});
