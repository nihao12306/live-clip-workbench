const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { escapeHtml } = require('./text-selection.cjs');

const directory = 'D:/codex/outputs/live-text-pilot-20261106/bank-coherence-v6';
const read = name => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
const { sequence } = read('readthrough.json');
const review = read('review.json');
const meta = read('call-meta.json');
const source = JSON.parse(fs.readFileSync(path.join(directory, '..', 'bank-dedup-v5', 'source-units.json'), 'utf8'));
const bridge = source.find(unit => unit.id === 'S066');
const anchors = sequence.map(({ position, text }) =>
  `<span id="part-${position}" tabindex="-1">${escapeHtml(text)}</span>`).join('');
assert.equal(anchors.replace(/<[^>]*>/g, ''), escapeHtml(sequence.map(part => part.text).join('')));

const issues = review.issues.map(issue => {
  const before = sequence[issue.from - 1];
  const after = sequence[issue.to - 1];
  return `<li class="issue"><h3>${escapeHtml(issue.kind)} <small>${escapeHtml(issue.severity)}</small></h3>
    <div class="excerpt">${escapeHtml(before.text)}${before === after ? '' : `<span class="join" aria-label="接缝">｜</span>${escapeHtml(after.text)}`}</div>
    <p>${escapeHtml(issue.why)}</p><p>${escapeHtml(issue.suggestion)}</p>
    ${before.sourceId === 'S064' && after.sourceId === 'S067' && bridge ? `<p class="note">原文回查发现一句可回听的过渡：“${escapeHtml(bridge.text)}”</p>` : ''}
    <a href="#part-${after.position}">在通读稿中定位</a></li>`;
}).join('');

const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>银行柜员｜拟剪稿通读与衔接检查</title>
<style>
* { box-sizing: border-box; font-family: SimHei, '黑体', sans-serif; }
body { max-width: 960px; margin: auto; padding: 24px; color: #212a25; background: #f5f5ef; line-height: 1.8; }
article { background: #fff; border: 1px solid #d4ded5; border-radius: 12px; margin-block: 20px; padding: 24px; }
h2, h3 { line-height: 1.4; margin-top: 0; } .read { font-size: 19px; line-height: 2.05; }
.read span { scroll-margin-top: 70px; } .read span:target { background: #ffe9a4; }
a { color: #1c5b43; } .note, small { color: #536259; font-size: 14px; }
.issues { list-style: none; padding: 0; } .issue { border-top: 1px solid #d4ded5; padding-top: 18px; margin-top: 18px; }
.excerpt { padding: 12px 16px; background: #f1f4ef; } .join { color: #8f5422; padding: 0 5px; }
nav { display: flex; flex-wrap: wrap; gap: 16px; }
</style>
<h1>银行柜员｜拟剪稿通读与衔接检查</h1>
<p>按上一版绿色开头、紫色正文的成片顺序通读。检查结果单独列出，便于回看和决定是否改剪。</p>
<nav><a href="#readthrough">通读拟剪稿</a><a href="#review">看 ${review.issues.length} 处复核意见</a></nav>
<article id="readthrough"><h2>通读拟剪稿</h2><p class="read">${anchors}</p></article>
<article id="review"><h2>DeepSeek 衔接复核</h2>
<p>${escapeHtml(review.summary)}</p>
${issues ? `<ol class="issues">${issues}</ol>` : '<p>模型未标出明显断点。</p>'}
${review.strengths.length ? `<h3>衔接顺畅的地方</h3><ul>${review.strengths.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : ''}
<p class="note">基于文字和拟剪顺序复核。语气、停顿与实际接缝需回听。模型 ${escapeHtml(meta.model)}，耗时 ${(meta.latencyMs / 1000).toFixed(1)} 秒。</p>
</article></html>`;

const file = path.join(directory, '银行柜员_拟剪通读与衔接检查_v6.html');
fs.writeFileSync(file, html);
console.log(JSON.stringify({ file, parts: sequence.length, issues: review.issues.length }, null, 2));
