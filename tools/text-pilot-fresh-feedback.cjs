const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { selectedText, validate } = require('./text-selection.cjs');

const directory = 'D:/codex/outputs/live-text-pilot-20261106/fresh-ro84nrxrzrepnkb3';
const read = name => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
const law = read('clip-2.json');
const languages = read('clip-4-refined.json');
const question = law.units.find(unit => unit.id === 'S61');
assert.equal(question.text, '法大和吉大法学专业保研率哪个高？');
const previousHook = law.plan.hooks[law.plan.selectedHook];
assert.equal(previousHook.id, 'S65');
const hook = { id: question.id, ranges: [[0, question.text.length - 1]], criterion: '自然点题', reason: '原问句直接给出比较对象和保研率问题' };
const plan = { ...law.plan, selectedHook: 0, hooks: [hook, ...law.plan.hooks], body: [previousHook, ...law.plan.body] };
assert.deepEqual(validate(plan, law.units), []);
const sequence = [hook, ...plan.body].map((part, i) => ({ position: i + 1, id: part.id, text: selectedText(part, law.units) }));
assert.deepEqual(sequence.slice(1).map(part => part.text), law.sequence.map(part => part.text));

const revisedLaw = { ...law, plan, sequence, moves: [{ id: 'S65', afterId: 'S61' }], reviewBy: '换开头后的通读核对',
  review: { summary: '先问两校法学保研率谁高，正文再回答联培与实验班，并区分普通班。上一版先抛出的“百分百保研”放回答案部分，正文内容和顺序沿用上一版。具体班名、数字、年份与口径需回听并核对。',
    issues: [{ from: 3, to: 4, why: '联培项目的报考入口说明接到“再往下”，需要听清这是按班型比较。', suggestion: '回听后保留自然停顿，再进入下一档实验班。' }] } };

const feedback = {
  decisions: [
    { number: 1, accepted: false, reason: '话题度不足' },
    { number: 2, accepted: true, reason: '两校法学保研率比较成立，原问句自然点题', hook: question.text, hookStartMs: question.startMs, hookEndMs: question.endMs },
    { number: 3, accepted: false, reason: '题目成立，主播在这段原话里讲得不够清楚，不能作为完整切片' },
    { number: 4, accepted: true, reason: '用户认可该选题' }
  ],
  clips: [revisedLaw, languages]
};
fs.writeFileSync(path.join(directory, 'user-reviewed.json'), JSON.stringify(feedback, null, 2));
