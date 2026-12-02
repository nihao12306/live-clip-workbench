const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { annotate, escapeHtml: esc, selectedText, validate } = require('./text-selection.cjs');

const sourceId = process.argv.find(value => value.startsWith('--source-id='))?.split('=')[1] ?? 'ro84nrxrzrepnkb3';
if (!/^[a-z0-9]+$/i.test(sourceId)) throw new Error('来源编号不合法');
const directory = path.join('D:/codex/outputs/live-text-pilot-20261106', `fresh-${sourceId}`);
const read = name => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
const { sourceUrl } = read('source.json');
const progress = read('progress.json');
const editorial = fs.existsSync(path.join(directory, 'editorial-check.json')) ? read('editorial-check.json') : null;
assert.equal(progress.stage, 'finished');
const userReviewed = process.argv.includes('--user-reviewed') ? read('user-reviewed.json') : null;
const clips = userReviewed?.clips ?? progress.summary.filter(item => item.status === 'fulfilled').map(item => {
  const refined = `clip-${item.number}-refined.json`;
  return read(fs.existsSync(path.join(directory, refined)) ? refined : `clip-${item.number}.json`);
});

function time(ms, end = false) {
  const s = end ? Math.ceil(ms / 1000) : Math.floor(ms / 1000);
  const parts = [Math.floor(s / 60) % 60, s % 60];
  if (s >= 3600) parts.unshift(Math.floor(s / 3600));
  return parts.map(value => String(value).padStart(2, '0')).join(':');
}

function renderClip(clip) {
  const { number, plan, units, sequence, review, candidate } = clip;
  assert.deepEqual(validate(plan, units), []);
  const hook = plan.hooks[plan.selectedHook];
  const body = new Map(plan.body.map(part => [part.id, part]));
  const moves = clip.moves ?? [];
  const marked = units.map(unit => {
    const marks = [];
    const moved = moves.find(move => move.id === unit.id);
    if (body.has(unit.id)) marks.push({ selection: body.get(unit.id), className: moved ? 'yellow underline' : 'purple' });
    if (unit.id === hook.id) marks.push({ selection: hook, className: 'green' });
    const text = annotate(unit, marks);
    assert.equal(text.replace(/<[^>]*>/g, ''), esc(unit.text));
    const inserted = moves.filter(move => move.afterId === unit.id).map(move =>
      `<p><span class="yellow">${esc(selectedText(body.get(move.id), units))}</span> <small class="note">从原位置移入此处</small></p>`).join('');
    return `<p>${text}</p>${inserted}`;
  }).join('');
  const through = sequence.map(({ text }) => esc(text)).join('');
  assert.equal(through, esc([hook, ...plan.body].map(part => selectedText(part, units)).join('')));
  const reviewItems = review.issues.map(issue => {
    const first = sequence[issue.from - 1];
    const second = sequence[issue.to - 1];
    return `<li><blockquote>${esc(first.text)}${first === second ? '' : ` <b>｜</b> ${esc(second.text)}`}</blockquote><p>${esc(issue.why)}</p><p>${esc(issue.suggestion)}</p></li>`;
  }).join('');
  const titles = plan.titles.map(title => `<li>${esc(title.text)}</li>`).join('');
  const hookTime = units.find(unit => unit.id === hook.id);
  const otherHooks = plan.hooks.filter((_, i) => i !== plan.selectedHook).map(part => `<li>${esc(selectedText(part, units))}</li>`).join('');
  return `<article id="clip-${number}">
    <p class="eyebrow">候选 ${number} · 原直播约 ${time(units[0].startMs)}–${time(units.at(-1).endMs, true)}</p>
    <h2>${esc(plan.titles[0].text)}</h2><p class="note">${esc(candidate.name)}</p>
    ${editorial?.notes[number] ? `<p class="note"><b>人工初审</b> ${esc(editorial.notes[number])}</p>` : ''}
    ${candidate.topicValue ? `<details><summary>DeepSeek 的入选理由</summary><p><b>话题度</b> ${esc(candidate.topicValue)}<br><b>原话完整度</b> ${esc(candidate.completeness)}</p></details>` : ''}
    <p class="hook"><b>首选开头 · 原直播约 ${time(hookTime.startMs)}–${time(hookTime.endMs, true)}</b><br>${esc(sequence[0].text)}</p>
    <details><summary>标题候选${otherHooks ? '与备选开头' : ''}</summary><ol>${titles}</ol>${otherHooks ? `<p>备选开头</p><ol>${otherHooks}</ol>` : ''}</details>
    <details><summary>通读拟剪稿与 ${review.issues.length} 处衔接意见</summary><p class="read">${through}</p><h3>${esc(clip.reviewBy ?? 'DeepSeek 通读复核')}</h3><p>${esc(review.summary)}</p>${reviewItems ? `<ol>${reviewItems}</ol>` : ''}</details>
    <h3>原文标注</h3><div class="source">${marked}</div>
    ${plan.notes?.length ? `<details><summary>转写与编辑备注</summary><ul>${plan.notes.map(note => `<li>${esc(note)}</li>`).join('')}</ul></details>` : ''}
  </article>`;
}

const missing = progress.summary.filter(item => item.status !== 'fulfilled');
const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>新场直播｜DeepSeek 拟剪标注稿</title>
<style>
* { box-sizing:border-box; font-family:SimHei,'黑体',sans-serif; }
body { margin:auto; max-width:1040px; padding:24px; background:#f5f5ef; color:#222c25; line-height:1.82; }
article,nav { padding:24px; margin:20px 0; background:white; border:1px solid #d4ded5; border-radius:12px; }
h1,h2,h3 { line-height:1.42; } h2 { margin-top:6px; } a { color:#215744; }
.note,.eyebrow { color:#526359; font-size:14px; } .source,.read { font-size:18px; } .source p { margin:7px 0; }
.green,.hook { background:#a8e499; } .hook,blockquote { padding:12px 16px; border-radius:5px; }
.purple { background:#e9dafa; } .yellow { background:#fff0ab; } .underline { text-decoration:underline; } details { margin:12px 0; padding:10px 14px; background:#f2f5ef; }
summary { cursor:pointer; } blockquote { margin:10px 0; background:white; } nav ol { margin:0; }
</style>
<h1>新场直播｜DeepSeek 拟剪标注稿</h1>
<p>${userReviewed ? '按本轮选题反馈保留第 2、4 条。' : `从全场转写筛选，生成 ${clips.length} 条通过原话位置校验的候选。`}时间为听悟来源区间。绿色为首选开头，紫色为保留正文，未高亮文字留在原位供定位。</p>
${userReviewed ? '<p class="note">黄色加下划线为原位置移出，黄色为移入处。第 1 条话题度不足。第 3 条的题目成立，但原话支撑不够完整。</p>' : ''}
<p class="note">每条都可展开通读拟剪稿与衔接意见。建议补回的过渡需从本场原音取材。招生政策、保研比例与就业信息为直播原话，发布前请以原音和当年官方信息核对。</p>
<p><a href="${esc(sourceUrl)}">打开听悟直播回放</a></p>
${editorial ? `<p><b>先看哪两条</b> ${esc(editorial.priority)}</p>` : ''}
<nav><ol>${clips.map(clip => `<li><a href="#clip-${clip.number}">${esc(clip.plan.titles[0].text)}</a> · ${time(clip.units[0].startMs)}–${time(clip.units.at(-1).endMs, true)}</li>`).join('')}</ol></nav>
${!clips.length && !missing.length ? '<p>本场终筛没有找到同时满足话题度和原话完整度的片段。</p>' : ''}
${missing.length ? `<p class="note">${missing.length} 条候选未完成校验或复核，已排除出交付稿。</p>` : ''}
${clips.map(renderClip).join('')}
</html>`;
const file = path.join(directory, userReviewed ? '新场直播_用户评审修订稿.html' : '新场直播_DeepSeek拟剪标注稿.html');
fs.writeFileSync(file, html);
console.log(JSON.stringify({ file, clips: clips.map(clip => ({
  number: clip.number, start: time(clip.units[0].startMs), end: time(clip.units.at(-1).endMs, true),
  title: clip.plan.titles[0].text, hook: clip.sequence[0].text, issues: clip.review.issues.length
})) }, null, 2));
