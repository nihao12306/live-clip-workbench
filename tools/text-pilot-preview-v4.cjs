const fs=require('node:fs'),http=require('node:http'),assert=require('node:assert/strict');
const root='D:/codex/outputs/live-text-pilot-20261106/bank-rerun-v4/';
const html=fs.readFileSync(root+'银行柜员_模型重跑原文标注稿_v4.html','utf8');
const block=html.match(/<p data-source-id="S067">(.*?)<\/p>/)[1];
assert(block.includes('</span>对吧？'));assert.equal((html.match(/data-source-id=/g)||[]).length,68);
console.log('68个原文单元已显示；对吧可见且不高亮');
http.createServer((q,r)=>{if(q.url!=='/'){r.writeHead(404);return r.end()}r.setHeader('Content-Type','text/html; charset=utf-8');r.end(html)}).listen(8767,'127.0.0.1');
