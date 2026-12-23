import assert from "node:assert/strict";
import { test } from "node:test";
import { createAnchor, locate } from "../src/anchor.ts";

test("跨行摘录在中文和表情符号后使用 UTF-16 位置，前文增删后仍能定位", () => {
  const quote = "注意📌\n下一行";
  const text = `开头🙂${quote}。结尾`;
  const start = text.indexOf(quote);
  const anchor = createAnchor(text, start, start + quote.length);
  assert.equal(anchor.quote, quote);
  for (const before of ["", "更长的前言。\n开头🙂"]) {
    assert.deepEqual(locate(before + quote + "。结尾", anchor), {
      from: before.length,
      to: before.length + quote.length,
    });
  }
  assert.equal(locate("注意📌\n原文已变", anchor), null);
});

test("另一处重复摘录出现在旧位置时，使用上下文定位", () => {
  const text = "甲：检查\n乙：检查";
  const start = text.lastIndexOf("检查");
  const anchor = createAnchor(text, start, start + 2);
  const shifted = "新的标题\n" + text;
  assert.equal(shifted.indexOf("检查"), start);
  assert.deepEqual(locate(shifted, anchor), { from: shifted.length - 2, to: shifted.length });
  assert.equal(locate("甲：检查", anchor), null);
});

test("两个相同段落都符合原有上下文时，保留批注但不猜测位置", () => {
  const text = "请先确认时间。";
  const anchor = createAnchor(text, 2, 4);
  assert.equal(locate(text + "\n" + text, anchor), null);
});

test("重复字符的重叠选区可原位恢复，存储的上下文长度有限", () => {
  const text = "哈".repeat(180);
  const anchor = createAnchor(text, 80, 82);
  assert.equal(anchor.occurrences, 179);
  assert.ok(anchor.prefix.length < 80 && anchor.suffix.length < 98);
  assert.deepEqual(locate(text, anchor), { from: 80, to: 82 });
  assert.equal(locate(text.slice(1), anchor), null);
});

test("拒绝无效选区，遇到空摘录时停止定位", () => {
  assert.throws(() => createAnchor("文字", 0, 0), RangeError);
  assert.throws(() => createAnchor("文字", 1, 3), RangeError);
  const anchor = createAnchor("文字", 0, 1);
  assert.equal(locate("文字", { ...anchor, quote: "" }), null);
});

test("不能仅凭两侧相同的标点把第二处批注移到第一处", () => {
  const text = "甲：检查。\n乙：检查。";
  const anchor = createAnchor(text, 8, 10);
  assert.equal(locate("甲：检查。\n乙：请检查结果。", anchor), null);
});
