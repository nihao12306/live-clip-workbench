const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root='D:/codex/outputs/live-text-pilot-20261106';
const original=fs.readFileSync(path.join(root,'刘老师文字选稿_对照评审.html'),'utf8');
const articles=[...original.matchAll(/<article>[\s\S]*?<\/article>/g)].map(x=>x[0]);
const style=original.match(/<style>[\s\S]*?<\/style>/)[0];
const script=original.match(/<script>[\s\S]*?<\/script>/)[0];
const bank=articles.find(x=>x.includes('data-review="with-reference-0-grade"'));
const actuarial=articles.find(x=>x.includes('data-review="with-reference-4-grade"'));
assert(bank&&actuarial);
const intro=`<p>来源：你提供的<a href="https://dcnlxoe63d0p.feishu.cn/wiki/B9kdwRBmdiwQSAkUcDHcFxd7nGh?from=from_copylink">《文科刘切片》</a>中内嵌的<a href="https://tingwu.aliyun.com/doc/transcripts/3kprql84aokynxgd?sl=1#">听悟《直播回放-09月01日》</a>链接。读取的是听悟已有的带时间码转写，没有下载视频或重新识别音频。测试窗口为原直播54—70分钟。</p><p>以下是B组模型原始输出，未重新生成或润色，疑似错字也保留。绿色为选定开头，紫色为保留正文；原稿对照默认折叠。看完直接在聊天里说修改意见即可，也可填写文末评审。</p>`;
for(const [name,title,items]of [
 ['B组_银行与精算_两条单独评审.html','B组｜银行与精算，仅两条',[bank,actuarial]],
 ['B组_银行话题.html','B组｜银行话题',[bank]],
 ['B组_精算话题.html','B组｜精算话题',[actuarial]]
]){
 const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${style}<h1>${title}</h1>${intro}<button onclick="exportReview()">导出我的评审</button>${items.join('')}${script}</html>`;
 assert.equal((html.match(/<article>/g)||[]).length,items.length);
 fs.writeFileSync(path.join(root,name),html);
 console.log(name+' '+items.length+'条');
}
