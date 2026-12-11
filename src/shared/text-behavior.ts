import { allHookPicks, editRanges } from './text-selection';
import type { TextBodyComparison, TextClip, TextEdit } from './text-selection';

/** Full, reproducible body comparison. Nothing is inferred about the user's motive. */
export function compareTextBody(clip: TextClip, before: TextEdit, after: TextEdit): TextBodyComparison {
  const render = (edit: TextEdit) => edit.body.map(pick => ({ id: pick.id,
    text: pick.ranges.map(([start, end]) => clip.units.find(unit => unit.id === pick.id)!.text.slice(start, end)).join('') }));
  const beforeBody = render(before), afterBody = render(after);
  const subtract = (ranges: [number, number][], other: [number, number][]) => other.reduce((rest, range) => editRanges(rest, range, false), ranges);
  const intersect = (a: [number, number][], b: [number, number][]) => a.flatMap(([x, y]) => b.flatMap(([u, v]) => Math.max(x, u) < Math.min(y, v) ? [[Math.max(x, u), Math.min(y, v)] as [number, number]] : []));
  const beforeCommon = before.body.filter(p => after.body.some(other => other.id === p.id)).map(p => p.id);
  const afterCommon = after.body.filter(p => before.body.some(other => other.id === p.id)).map(p => p.id);
  const mergedRanges = (edit: TextEdit, id: string) => edit.body
    .filter(p => p.id === id)
    .reduce((acc, p) => p.ranges.reduce((cur, r) => editRanges(cur, r, true), acc), [] as [number, number][]);
  const joinedText = (rendered: Array<{ id: string; text: string }>, id: string) =>
    rendered.filter(p => p.id === id).map(p => p.text).join('');
  return { before: beforeBody, after: afterBody, changes: clip.units.flatMap(unit => {
    const oldRanges = mergedRanges(before, unit.id), nextRanges = mergedRanges(after, unit.id);
    if (!oldRanges.length && !nextRanges.length) return [];
    const removedRanges = subtract(oldRanges, nextRanges);
    const addedRanges = subtract(nextRanges, oldRanges);
    const afterHookRanges = allHookPicks(after).find(p => p.id === unit.id)?.ranges ?? [];
    const beforeHookRanges = allHookPicks(before).find(p => p.id === unit.id)?.ranges ?? [];
    const toHookRanges = intersect(removedRanges, afterHookRanges);
    const fromHookRanges = intersect(addedRanges, beforeHookRanges);
    const removed = subtract(removedRanges, toHookRanges).map(([a, b]) => unit.text.slice(a, b));
    const added = subtract(addedRanges, fromHookRanges).map(([a, b]) => unit.text.slice(a, b));
    const toHook = toHookRanges.map(([a, b]) => unit.text.slice(a, b));
    const fromHook = fromHookRanges.map(([a, b]) => unit.text.slice(a, b));
    const moved = !!oldRanges.length && !!nextRanges.length && beforeCommon.indexOf(unit.id) !== afterCommon.indexOf(unit.id);
    return [{ id: unit.id, sourceText: unit.text, before: joinedText(beforeBody, unit.id),
      after: joinedText(afterBody, unit.id), removed, added, toHook, fromHook, moved }];
  }) };
}

export function finalVersionMatches(clip: TextClip) {
  const version = clip.confirmedFinal;
  const currentEdit = {
    title: clip.title,
    hook: clip.hook,
    ...(clip.hookPicks?.length ? { hookPicks: clip.hookPicks } : {}),
    repeatHook: clip.repeatHook,
    body: clip.body,
  };
  return !!version && version.status === 'confirmed' && JSON.stringify(version.edit) === JSON.stringify(currentEdit);
}
