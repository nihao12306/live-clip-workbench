import {
  allHookPicks,
  type TextClip,
  type TextPick,
  type TextRange,
  type TextUnit,
} from "../shared/text-selection";

export interface WordTimingToken {
  startMs: number;
  endMs: number;
  text: string;
}

export interface WordSlice {
  startSec: number; // relative to this segment's startSec (0..duration)
  endSec: number;
  text: string;
}

export interface AccurateCutSegment {
  unitId: string;
  startSec: number;
  endSec: number;
  text: string;
  isHook: boolean;
  hasWordTimings: boolean;
  /** Word-level timings in source timeline (seconds) for exact subtitle mapping */
  sourceWords: Array<{ startSec: number; endSec: number; text: string }>;
}

export interface TimedSubtitleCue {
  id: number;
  startSec: number;
  endSec: number;
  text: string;
  isHook: boolean;
  /** Exact normalized-character onset timings (seconds in final clip timeline) for word-synced effect pop-in */
  charTimings?: Array<{ ch: string; startSec: number; endSec: number }>;
}

const PUNCT_ONLY_RE = /^[\s，。！？；：、,.!?;:·—…“”‘’"'（）()《》【】\[\]\-]+$/;

function normalizeMatchText(s: string): string {
  return String(s || "").replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "").toLowerCase();
}

function stripEdgePunctuation(s: string): string {
  return String(s || "")
    .replace(/^[\s，。！？；：、,.!?;:]+/, "")
    .replace(/[\s，。；：、,]+$/, "")
    .trim();
}

/**
 * Map a character range [charStart, charEnd] inside unit.text to exact source timestamps
 * using word-level tokens (e.g. Tingwu result.pg[].sc[]), falling back to weighted character proportion.
 */
function resolveRangeTiming(
  unit: TextUnit,
  range: TextRange,
  wordTokens: WordTimingToken[],
): {
  startMs: number;
  endMs: number;
  hasWordTimings: boolean;
  matchedWords: Array<{ startSec: number; endSec: number; text: string }>;
} {
  const [rawStart, rawEnd] = range;
  const fullText = unit.text;
  const sliceText = fullText.slice(rawStart, rawEnd);
  const unitDur = Math.max(300, unit.endMs - unit.startMs);

  // Filter candidate word tokens belonging to this unit's time window
  const unitTokens = wordTokens.filter(
    (t) => t.endMs > unit.startMs - 300 && t.startMs < unit.endMs + 300 && normalizeMatchText(t.text).length > 0,
  );

  if (unitTokens.length > 0) {
    // Build normalized character -> token mapping for both unit.text and unitTokens
    const unitNormChars: Array<{ origIdx: number; ch: string }> = [];
    for (let i = 0; i < fullText.length; i += 1) {
      const ch = normalizeMatchText(fullText[i]!);
      if (ch) unitNormChars.push({ origIdx: i, ch });
    }

    const tokenCharTimings: Array<{ ch: string; startMs: number; endMs: number; tokenIdx: number }> = [];
    unitTokens.forEach((tok, tokenIdx) => {
      const norm = normalizeMatchText(tok.text);
      if (!norm) return;
      const step = Math.max(1, tok.endMs - tok.startMs) / norm.length;
      for (let i = 0; i < norm.length; i += 1) {
        tokenCharTimings.push({
          ch: norm[i]!,
          startMs: tok.startMs + i * step,
          endMs: tok.startMs + (i + 1) * step,
          tokenIdx,
        });
      }
    });

    // Find kept norm chars inside [rawStart, rawEnd)
    const keptNormText = normalizeMatchText(sliceText);
    const fullTokenStr = tokenCharTimings.map((c) => c.ch).join("");

    if (keptNormText.length > 0 && fullTokenStr.length > 0) {
      // Estimate expected normalized offset in fullTokenStr based on position in unit.text
      const prefixNormLen = normalizeMatchText(fullText.slice(0, rawStart)).length;
      let bestMatchPos = -1;
      let bestDist = Infinity;
      let searchFrom = 0;
      while (true) {
        const pos = fullTokenStr.indexOf(keptNormText, searchFrom);
        if (pos < 0) break;
        const dist = Math.abs(pos - prefixNormLen);
        if (dist < bestDist) {
          bestDist = dist;
          bestMatchPos = pos;
        }
        searchFrom = pos + 1;
      }

      // If exact substring didn't match (minor ASR punctuation/char diff), align anchors greedily
      if (bestMatchPos < 0 && keptNormText.length >= 4) {
        const headProbe = keptNormText.slice(0, Math.min(6, keptNormText.length));
        const tailProbe = keptNormText.slice(-Math.min(6, keptNormText.length));
        const headPos = fullTokenStr.indexOf(headProbe, Math.max(0, prefixNormLen - 12));
        const tailPos = fullTokenStr.indexOf(
          tailProbe,
          headPos >= 0 ? headPos : Math.max(0, prefixNormLen - 6),
        );
        if (headPos >= 0 && tailPos >= headPos) {
          const endIdx = Math.min(tokenCharTimings.length - 1, tailPos + tailProbe.length - 1);
          const startMs = Math.max(unit.startMs, Math.round(tokenCharTimings[headPos]!.startMs));
          const endMs = Math.min(unit.endMs, Math.round(tokenCharTimings[endIdx]!.endMs));
          if (endMs > startMs + 80) {
            const usedTokIds = new Set<number>();
            for (let i = headPos; i <= endIdx; i += 1) usedTokIds.add(tokenCharTimings[i]!.tokenIdx);
            const matchedWords = [...usedTokIds]
              .sort((a, b) => a - b)
              .map((tid) => ({
                startSec: unitTokens[tid]!.startMs / 1000,
                endSec: unitTokens[tid]!.endMs / 1000,
                text: unitTokens[tid]!.text,
              }));
            return { startMs, endMs, hasWordTimings: true, matchedWords };
          }
        }
      }

      if (bestMatchPos >= 0) {
        const endIdx = Math.min(tokenCharTimings.length - 1, bestMatchPos + keptNormText.length - 1);
        const startMs = Math.max(unit.startMs - 80, Math.round(tokenCharTimings[bestMatchPos]!.startMs));
        const endMs = Math.min(unit.endMs + 80, Math.round(tokenCharTimings[endIdx]!.endMs));
        if (endMs > startMs + 60) {
          const usedTokIds = new Set<number>();
          for (let i = bestMatchPos; i <= endIdx; i += 1) usedTokIds.add(tokenCharTimings[i]!.tokenIdx);
          const matchedWords = [...usedTokIds]
            .sort((a, b) => a - b)
            .map((tid) => ({
              startSec: unitTokens[tid]!.startMs / 1000,
              endSec: unitTokens[tid]!.endMs / 1000,
              text: unitTokens[tid]!.text,
            }));
          return { startMs, endMs, hasWordTimings: true, matchedWords };
        }
      }
    }
  }

  // Fallback: weighted character proportion (ignores punctuation, weights spoken characters)
  const fullNormLen = Math.max(1, normalizeMatchText(fullText).length);
  const beforeNormLen = normalizeMatchText(fullText.slice(0, rawStart)).length;
  const keptNormLen = Math.max(1, normalizeMatchText(sliceText).length);

  const isWholeUnit = beforeNormLen === 0 && keptNormLen >= fullNormLen - 1;
  const startMs = isWholeUnit
    ? unit.startMs
    : Math.round(unit.startMs + (unitDur * beforeNormLen) / fullNormLen);
  const endMs = isWholeUnit
    ? unit.endMs
    : Math.round(unit.startMs + (unitDur * Math.min(fullNormLen, beforeNormLen + keptNormLen)) / fullNormLen);

  return {
    startMs: Math.max(0, startMs),
    endMs: Math.max(startMs + 250, endMs),
    hasWordTimings: false,
    matchedWords: [
      {
        startSec: Math.max(0, startMs) / 1000,
        endSec: Math.max(startMs + 250, endMs) / 1000,
        text: stripEdgePunctuation(sliceText),
      },
    ],
  };
}

/**
 * Build word-accurate cut segments from a finalized TextClip.
 * Respects every character-level edit/deletion in hookPicks and body ranges!
 */
export function buildWordAccurateCutSegments(
  clip: TextClip,
  wordTokens: WordTimingToken[] = [],
): AccurateCutSegment[] {
  const unitById = new Map(clip.units.map((u) => [u.id, u]));
  const hookPicks = allHookPicks(clip);
  const taggedPicks: Array<{ pick: TextPick; isHook: boolean }> = [
    ...hookPicks.map((pick) => ({ pick, isHook: true })),
    ...clip.body.map((pick) => ({ pick, isHook: false })),
  ];

  const raw: AccurateCutSegment[] = [];

  for (const { pick, isHook } of taggedPicks) {
    const unit = unitById.get(pick.id);
    if (!unit) continue;

    // Filter out stray punctuation-only micro-ranges (e.g. a lone comma left behind after deleting words)
    const meaningfulRanges = pick.ranges.filter(([a, b]) => {
      if (b <= a) return false;
      const sub = unit.text.slice(a, b);
      return !PUNCT_ONLY_RE.test(sub) && normalizeMatchText(sub).length > 0;
    });

    for (const range of meaningfulRanges) {
      const text = stripEdgePunctuation(unit.text.slice(range[0], range[1]));
      if (!text) continue;
      const resolved = resolveRangeTiming(unit, range, wordTokens);

      // Gentle 45ms breathing pad on edges so consonants aren't clipped harshly,
      // but only pad outward if it won't invade a deleted neighboring phrase.
      const isAtUnitStart = normalizeMatchText(unit.text.slice(0, range[0])).length === 0;
      const isAtUnitEnd = normalizeMatchText(unit.text.slice(range[1])).length === 0;
      const startPad = isAtUnitStart ? 0.05 : 0.03;
      const endPad = isAtUnitEnd ? 0.07 : 0.04;

      const startSec = Math.max(0, resolved.startMs / 1000 - startPad);
      const endSec = Math.max(startSec + 0.28, resolved.endMs / 1000 + endPad);

      raw.push({
        unitId: unit.id,
        startSec,
        endSec,
        text,
        isHook,
        hasWordTimings: resolved.hasWordTimings,
        sourceWords: resolved.matchedWords,
      });
    }
  }

  // Merge strictly adjacent in-order segments ONLY when gap <= 0.22s AND same hook/body phase
  // (never merge across deleted words or reordered jumps!).
  const merged: AccurateCutSegment[] = [];
  for (const seg of raw) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.isHook === seg.isHook &&
      seg.startSec >= prev.endSec - 0.08 &&
      seg.startSec - prev.endSec <= 0.22
    ) {
      prev.endSec = Math.max(prev.endSec, seg.endSec);
      prev.text = `${prev.text}，${seg.text}`.replace(/[，。！？；：]+，/g, (m) => m[0]!);
      prev.hasWordTimings = prev.hasWordTimings && seg.hasWordTimings;
      prev.sourceWords = [...prev.sourceWords, ...seg.sourceWords];
    } else {
      merged.push({ ...seg, sourceWords: [...seg.sourceWords] });
    }
  }

  return merged;
}

/**
 * Split Chinese text into balanced, readable subtitle lines (8–15 chars),
 * never leaving an awkward 1–3 char orphan tail like "的".
 */
export function splitBalancedSubtitleLines(text: string, maxChars = 15): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  // 1. First split by natural Chinese sentence/clause punctuation
  const rawClauses = cleaned
    .split(/(?<=[，。！？；：,.!?;:])/)
    .map((c) => stripEdgePunctuation(c))
    .filter(Boolean);

  // Merge tiny trailing/standalone fragments (<= 3 chars) into neighbor if combined <= maxChars + 2
  const clauses: string[] = [];
  for (const c of rawClauses) {
    const prev = clauses[clauses.length - 1];
    if (prev && c.length <= 3 && prev.length + c.length <= maxChars + 2) {
      clauses[clauses.length - 1] = `${prev}${c}`;
    } else if (prev && prev.length <= 3 && prev.length + c.length <= maxChars + 2) {
      clauses[clauses.length - 1] = `${prev}${c}`;
    } else {
      clauses.push(c);
    }
  }

  // 2. Balance any clause still longer than maxChars into near-equal halves/thirds
  // Preferring natural Chinese break characters and NEVER splitting inside common multi-char terms.
  const out: string[] = [];
  const preferBreakAfter = new Set(["的", "了", "呢", "吧", "啊", "、", "，", " ", "个", "家", "厂"]);
  const preferBreakBefore = new Set(["在", "是", "和", "与", "跟", "把", "就", "都", "也", "但", "而", "比", "然", "所", "如", "你", "我", "他", "互", "社", "数", "计", "用", "字", "腾", "市", "心"]);
  const protectedTerms = [
    "互联网", "社会学", "数据分析", "计算机", "用户研究", "字节跳动", "市场营销", "心理学",
    "校招官网", "大厂校招", "高分段", "冷门专业", "同等重要", "任何一个", "认认真真",
  ];

  const isInsideProtectedTerm = (clause: string, idx: number): boolean => {
    for (const term of protectedTerms) {
      let from = 0;
      while (true) {
        const pos = clause.indexOf(term, from);
        if (pos < 0) break;
        if (idx > pos && idx < pos + term.length) return true;
        from = pos + 1;
      }
    }
    return false;
  };

  const splitClauseBalanced = (clause: string): string[] => {
    if (clause.length <= maxChars) return [clause];
    const numParts = Math.ceil(clause.length / maxChars);
    const parts: string[] = [];
    let cursor = 0;

    for (let p = 0; p < numParts - 1; p += 1) {
      const remaining = clause.length - cursor;
      const partsLeft = numParts - p;
      const ideal = cursor + Math.round(remaining / partsLeft);
      const lo = Math.max(cursor + 4, ideal - 3);
      const hi = Math.min(clause.length - 4, ideal + 3);
      let best = ideal;
      let bestScore = -999;

      for (let idx = lo; idx <= hi; idx += 1) {
        let score = -Math.abs(idx - ideal) * 2;
        if (preferBreakAfter.has(clause[idx - 1]!)) score += 6;
        if (preferBreakBefore.has(clause[idx]!)) score += 5;
        if (isInsideProtectedTerm(clause, idx)) score -= 24;
        if (score > bestScore) {
          bestScore = score;
          best = idx;
        }
      }
      const chunk = stripEdgePunctuation(clause.slice(cursor, best));
      if (chunk) parts.push(chunk);
      cursor = best;
    }
    const tail = stripEdgePunctuation(clause.slice(cursor));
    if (tail) parts.push(tail);
    return parts;
  };

  for (const clause of clauses) {
    out.push(...splitClauseBalanced(clause));
  }

  return out.filter(Boolean);
}

export function formatSrtTime(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

/**
 * Build word-aligned, zero-drift subtitle cues using MEASURED actual segment durations
 * from the rendered rough cut!
 */
export function buildTimedSubtitleCues(
  segments: AccurateCutSegment[],
  actualDurationsSec?: number[],
): { cues: TimedSubtitleCue[]; srt: string; totalDurationSec: number } {
  const cues: TimedSubtitleCue[] = [];
  let timelineCursor = 0;
  let cueId = 1;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const plannedDur = Math.max(0.28, seg.endSec - seg.startSec);
    const actualDur = Math.max(0.25, actualDurationsSec?.[i] ?? plannedDur);
    const timeScale = actualDur / plannedDur;

    const lines = splitBalancedSubtitleLines(seg.text, 15);
    if (lines.length === 0) {
      timelineCursor += actualDur;
      continue;
    }

    // Build character-level timeline inside this segment using real sourceWords if present
    const charTimings: Array<{ ch: string; relStart: number; relEnd: number }> = [];
    for (const w of seg.sourceWords) {
      const norm = normalizeMatchText(w.text);
      if (!norm) continue;
      const wStart = Math.max(0, Math.min(plannedDur, w.startSec - seg.startSec)) * timeScale;
      const wEnd = Math.max(wStart + 0.04, Math.min(plannedDur, w.endSec - seg.startSec) * timeScale);
      const step = (wEnd - wStart) / norm.length;
      for (let k = 0; k < norm.length; k += 1) {
        charTimings.push({ ch: norm[k]!, relStart: wStart + k * step, relEnd: wStart + (k + 1) * step });
      }
    }

    const segNormStr = charTimings.map((c) => c.ch).join("");
    const totalLineChars = lines.reduce((sum, ln) => sum + Math.max(1, normalizeMatchText(ln).length), 0);
    let searchCursor = 0;
    let fallbackCursor = 0;

    for (let li = 0; li < lines.length; li += 1) {
      const lineText = lines[li]!;
      const lineNorm = normalizeMatchText(lineText);
      const fracDur = (actualDur * Math.max(1, lineNorm.length)) / totalLineChars;

      let relStart = fallbackCursor;
      let relEnd = Math.min(actualDur, fallbackCursor + fracDur);
      let cueCharTimings: Array<{ ch: string; startSec: number; endSec: number }> | undefined;

      if (seg.hasWordTimings && lineNorm.length > 0 && segNormStr.length > 0) {
        const probe = lineNorm.slice(0, Math.min(4, lineNorm.length));
        const pos = segNormStr.indexOf(probe, searchCursor);
        if (pos >= 0) {
          const endPos = Math.min(charTimings.length - 1, pos + lineNorm.length - 1);
          relStart = charTimings[pos]!.relStart;
          relEnd = charTimings[endPos]!.relEnd;
          cueCharTimings = charTimings.slice(pos, endPos + 1).map((ct) => ({
            ch: ct.ch,
            startSec: Number((timelineCursor + ct.relStart).toFixed(3)),
            endSec: Number((timelineCursor + ct.relEnd).toFixed(3)),
          }));
          searchCursor = Math.min(segNormStr.length, endPos + 1);
        }
      }

      if (li === 0) relStart = Math.min(relStart, 0.08);
      if (li === lines.length - 1) relEnd = Math.max(relEnd, actualDur - 0.04);

      const absStart = Number((timelineCursor + Math.max(0, relStart)).toFixed(3));
      const absEnd = Number((timelineCursor + Math.min(actualDur, Math.max(relStart + 0.25, relEnd))).toFixed(3));

      cues.push({
        id: cueId,
        startSec: absStart,
        endSec: absEnd,
        text: lineText,
        isHook: seg.isHook,
        ...(cueCharTimings ? { charTimings: cueCharTimings } : {}),
      });
      cueId += 1;
      fallbackCursor = Math.min(actualDur, fallbackCursor + fracDur);
    }

    timelineCursor += actualDur;
  }

  // Smoothly resolve tiny overlaps and seamlessly bridge tiny gaps <= 0.42s (LiveClip style!)
  for (let i = 0; i < cues.length - 1; i += 1) {
    const cur = cues[i]!;
    const next = cues[i + 1]!;
    if (cur.endSec > next.startSec) {
      const mid = Number(((cur.endSec + next.startSec) / 2).toFixed(3));
      cur.endSec = Math.max(cur.startSec + 0.2, mid);
      next.startSec = cur.endSec;
    } else if (next.startSec - cur.endSec <= 0.42) {
      cur.endSec = next.startSec;
    }
  }
  if (cues.length > 0) {
    cues[cues.length - 1]!.endSec = Number(Math.max(cues[cues.length - 1]!.startSec + 0.3, timelineCursor).toFixed(3));
  }

  const srt = cues
    .map((c) => `${c.id}\n${formatSrtTime(c.startSec)} --> ${formatSrtTime(c.endSec)}\n${c.text}\n`)
    .join("\n");

  return {
    cues,
    srt,
    totalDurationSec: Number(timelineCursor.toFixed(3)),
  };
}
