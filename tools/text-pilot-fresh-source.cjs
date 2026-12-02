const fs = require('node:fs');
const path = require('node:path');
const { TingwuSourceAdapter } = require('../dist-electron/main/source-adapters.js');

const sourceUrl = process.argv.find(value => value.startsWith('https://tingwu.aliyun.com/doc/transcripts/')) ??
  'https://tingwu.aliyun.com/doc/transcripts/ro84nrxrzrepnkb3?sl=1#';
const transcriptId = new URL(sourceUrl).pathname.split('/').at(-1);
if (!/^[a-z0-9]+$/i.test(transcriptId)) throw new Error('听悟来源编号不合法');
const output = path.join('D:/codex/outputs/live-text-pilot-20261106', `fresh-${transcriptId}`);
fs.mkdirSync(output, { recursive: true });

async function fetchSource() {
  const asset = await new TingwuSourceAdapter().resolve(sourceUrl);
  const units = asset.paragraphs.filter(p => p.text.trim()).map((p, i) => ({ ...p, id: `P${i + 1}` }));
  if (!units.length) throw new Error('听悟没有返回可用的逐字稿');
  fs.writeFileSync(path.join(output, 'source.json'), JSON.stringify({ sourceUrl, units }, null, 2));
}

fetchSource().catch(error => {
  fs.writeFileSync(path.join(output, 'source-error.json'), JSON.stringify({ error: error.message }));
  process.exitCode = 1;
});
