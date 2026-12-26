/** Also injected into the isolated LiveClip canvas. Keep the function self-contained. */
export function semanticLines(
  text: string,
  width: number,
  names: string[] = [],
  words: Array<{text: string; startSec: number; endSec: number}> = [],
): string[] {
  // A manual layout is authoritative, even when a line exceeds the automatic width.
  if (text.includes("\n")) return text.replace(/\r/g, "").split("\n");
  if (!text) return [];
  const blocked = new Set<number>();
  const hints = new Map<number, number>();
  const prefer = (i: number, weight: number) => hints.set(i, Math.max(weight, hints.get(i) || 0));
  function protect(start: number, end: number) {
    for (let i = start + 1; i < end; i++) blocked.add(i);
  }
  for (const name of names) {
    if (name.length < 2) continue;
    for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) protect(i, i + name.length);
  }
  for (const m of text.matchAll(/\d+(?:[.,]\d+)*(?:\s*[-~～至—]\s*\d+(?:\.\d+)?)?(?:[%％分万亿人年月日名次所个倍]|公里|小时)?|[A-Za-z][A-Za-z0-9.+#-]*/g)) {
    protect(m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/但是|不过|因为|所以|如果|而且|比如|其实|然后/g)) {
    prefer(m.index!, 14);
    protect(m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/[，。！？；：、,.!?;:]+/g)) {
    protect(m.index! - 1, m.index! + m[0].length);
    prefer(m.index! + m[0].length, /[。！？!?]/.test(m[0]) ? 58 : 32);
  }

  // Align monotonically. ASR sometimes emits a complete clause as a single token.
  let cursor = 0, previousEnd: number | undefined;
  for (const w of words) {
    const token = w.text.trim().replace(/[，。！？；：、,.!?;:]+$/g, "");
    if (!token) continue;
    const i = text.indexOf(token, cursor);
    if (i < 0) continue;
    cursor = i + token.length;
    if (token.length <= width) protect(i, cursor);
    // Prefer the next complete word's onset over stranding a one-character suffix.
    if (token.length > 1) { prefer(i, 16); prefer(cursor, 6); }
    if (previousEnd !== undefined && w.startSec - previousEnd >= 0.22 - 1e-6) prefer(i, 80);
    previousEnd = w.endSec;
  }
  for (const {index, segment} of new Intl.Segmenter("zh", {granularity: "word"}).segment(text)) {
    for (let i = index + 1; i < index + segment.length; i++) {
      if (!hints.has(i)) blocked.add(i);
    }
  }

  // Minimise cost over the whole sentence so a local break cannot strand a short tail.
  const cost = [0], prev: number[] = [];
  const target = Math.max(4, width * 0.78);
  for (let end = 1; end <= text.length; end++) {
    if (end < text.length && blocked.has(end)) continue;
    const bonus = end === text.length ? 0 : hints.get(end) || 0;
    for (let start = end - 1; start >= 0; start--) {
      const len = end - start;
      if (len > width + 4 && cost[end] !== undefined) break;
      if (cost[start] === undefined) continue;
      const penalty = (len < 4 ? 250 : 0) + Math.max(0, len - width) ** 2 * 9;
      const contentLength = len - (/[，。！？；：、,.!?;:]/.test(text[end-1]!) ? 1 : 0);
      const orphan = contentLength < 4 && len >= 4 ? 250 : 0;
      const score = cost[start] + 22 + penalty + orphan + ((len - target) ** 2) / 6 - bonus;
      if (cost[end] === undefined || score < cost[end]!) {
        cost[end] = score;
        prev[end] = start;
      }
    }
  }
  const lines: string[] = [];
  for (let i = text.length; i > 0; i = prev[i]!) lines.push(text.slice(prev[i], i));
  return lines.reverse();
}
