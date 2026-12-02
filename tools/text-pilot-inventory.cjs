const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const root = 'D:/codex/outputs/live-text-pilot-20261106';
app.whenReady().then(async () => {
  fs.mkdirSync(root,{recursive:true});
  const home=path.join(process.env.APPDATA,'live-clip-workbench');
  const SQL=await require('sql.js')();
  const db=new SQL.Database(fs.readFileSync(path.join(home,'workbench.sqlite')));
  const rows=db.exec("SELECT * FROM settings WHERE key='app-settings'");
  const summary={settings:rows, keyPresent:fs.existsSync(path.join(home,'deepseek.key'))};
  fs.writeFileSync(path.join(root,'inventory.json'),JSON.stringify(summary,null,2));
  const {TingwuSourceAdapter}=require('../dist-electron/main/source-adapters.js');
  try {
    const asset=await new TingwuSourceAdapter().resolve('https://tingwu.aliyun.com/doc/transcripts/3kprql84aokynxgd?sl=1#');
    fs.writeFileSync(path.join(root,'source-transcript.json'),JSON.stringify(asset.paragraphs,null,2));
    summary.transcriptCount=asset.paragraphs.length;
    summary.firstParagraph=asset.paragraphs[0];
  } catch(e) {summary.sourceError=e.message;}
  delete summary.settings;
  fs.writeFileSync(path.join(root,'inventory-status.json'),JSON.stringify(summary,null,2));
  db.close(); app.quit();
}).catch(e=>{fs.writeFileSync(path.join(root,'inventory-error.txt'),String(e));app.quit();});
