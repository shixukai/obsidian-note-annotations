export interface Anchor {
  start: number;
  quote: string;
  prefix: string;
  suffix: string;
  occurrences: number;
  ordinal: number;
}

const CONTEXT = 48;

// 按 UTF-16 偏移逐个查找，允许两个选区部分重叠。
function* positions(text: string, quote: string) {
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) {
    yield i;
  }
}

export function createAnchor(text: string, from: number, to: number): Anchor {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > text.length || from >= to) {
    throw new RangeError("批注选区无效");
  }
  const quote = text.slice(from, to);
  let occurrences = 0;
  let ordinal = 0;
  for (const pos of positions(text, quote)) {
    if (pos < from) ordinal++;
    occurrences++;
  }
  return {
    start: from,
    quote,
    prefix: text.slice(Math.max(0, from - CONTEXT), from),
    suffix: text.slice(to, to + CONTEXT),
    occurrences,
    ordinal,
  };
}

// 从选区两端向外比较，优先采用紧邻原文的线索。
function matchingContext(text: string, from: number, anchor: Anchor): number {
  const { prefix, quote, suffix } = anchor;
  const to = from + quote.length;
  let left = 0;
  let right = 0;
  while (left < prefix.length && text[from - 1 - left] === prefix[prefix.length - 1 - left]) left++;
  while (right < suffix.length && text[to + right] === suffix[right]) right++;
  return left + right;
}

export function locate(text: string, anchor: Anchor): { from: number; to: number } | null {
  const { start, quote, prefix, suffix, occurrences } = anchor;
  if (!quote) return null;

  let count = 0;
  let best = -1;
  let from = -1;
  let tied = false;
  let originalMatches = false;
  let sameOrdinal = -1;
  const full = prefix.length + suffix.length;
  for (const pos of positions(text, quote)) {
    if (count === anchor.ordinal) sameOrdinal = pos;
    count++;
    const score = matchingContext(text, pos, anchor);
    if (pos === start && score === full) originalMatches = true;
    if (score > best) {
      best = score;
      from = pos;
      tied = false;
    } else if (score === best) {
      tied = true;
    }
  }
  if (!count) return null;
  if (count === occurrences && originalMatches && sameOrdinal === start) return { from: start, to: start + quote.length };
  // 相邻标点也可能相同。重复次数没变但上下文指向另一处时，交由用户重新选择。
  if (count === occurrences && sameOrdinal !== from) return null;
  // 同一摘录少了一处，可能删掉的正是被批注的那处。
  if (count < occurrences && best < full) return null;
  if (tied || (count > 1 && best === 0)) return null;
  return { from, to: from + quote.length };
}
