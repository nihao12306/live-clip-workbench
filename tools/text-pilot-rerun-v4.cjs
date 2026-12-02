const fs=require('node:fs'),path=require('node:path');
const {app,safeStorage}=require('electron');
const {tokenize,validate,selectedText}=require('./text-selection.cjs');
app.setPath('userData',path.join(process.env.APPDATA,'live-clip-workbench'));
const base='D:/codex/outputs/live-text-pilot-20261106',root=path.join(base,'bank-rerun-v4');fs.mkdirSync(root,{recursive:true});
const write=(n,x)=>fs.writeFileSync(path.join(root,n),JSON.stringify(x,null,2));
app.whenReady().then(async()=>{
 if(fs.existsSync(path.join(root,'raw-response.json')))throw Error('输出已存在，拒绝覆盖原始试跑');
 const units=tokenize(JSON.parse(fs.readFileSync(path.join(base,'test-input.json'),'utf8')).units.filter(u=>Number(u.id.slice(1))>=16&&Number(u.id.slice(1))<=83));write('source-units.json',units);
 const system=`你是升学直播文字剪辑编辑。这是同题反馈落实测试，不是独立盲测。用户认可银行柜员话题及上轮正文的大概范围；请保留完整论证，精修句内口癖，不做概括改写。正文绝不输出自写文字，只选择输入 tokens 的编号范围，由程序直接给完整原文上色，未选字依然显示。编号从0开始，范围两端都包含。必须保护可能、之一、一般情况下、人群限定。清理无意义的家长朋友们、我要说、重复确认、句尾对吧/对不对/好不好等；不能误删有意义的反问和逻辑连接。句内也必须精修，不能只选整句。
用户指定首选开头应来自S017，表达低分段金融经济、银行可能是最佳出路之一，去前置寒暄，不新增字。S067句末对吧不保留。给多个标题候选、至少两个有价值的原话开头；标题可以吸引人但不能虚构或取消关键条件。主稿保留原文完整，颜色由程序生成。
先在内部检查删减后的句子能否接上，尤其S040-S043：不能删除被否定的前文却留下悬空的不是。也不要删除不确定性让建议变为保证。成片正文按源顺序；本轮不测试黄色移动。开头放最前且不重复，除非明确repeatInBody=true。原转写错字不要修正，写notes。只输出JSON：{titles:[{text,reason}],hooks:[{id,ranges:[[起token编号,止token编号]],criterion,reason,repeatInBody:false}],selectedHook:0,body:[{id,ranges:[[起token编号,止token编号],...]}],checks:{coherenceNotes:[...],fillerNotes:[...]},notes:[...]}。所有 ranges 必须在对应句子 tokens 内递增、不重叠。不输出正文字符串，不调用任何外部知识填充原话。`;
 const previous=JSON.parse(fs.readFileSync(path.join(base,'with-reference.raw.json'),'utf8')).topics[0];
 const payload={task:'精修银行柜员话题',previousBodyIds:previous.body.map(b=>b.id),source:units.map(u=>({id:u.id,tokens:u.tokens.map(t=>[t.index,t.text])}))};write('request.json',{system,payload});
 const SQL=await require('sql.js')(),home=path.join(process.env.APPDATA,'live-clip-workbench');const db=new SQL.Database(fs.readFileSync(path.join(home,'workbench.sqlite')));const cfg=JSON.parse(db.exec("SELECT value FROM settings WHERE key='app-settings'")[0].values[0][0]);db.close();
 const bytes=fs.readFileSync(path.join(home,'deepseek.key'));let key;try{key=safeStorage.decryptString(bytes)}catch{const v=bytes.toString('utf8').trim();if(!v.startsWith('sk-'))throw Error('无法使用现有模型凭据');key=v;}
 const {DeepSeekModelAdapter}=require('../dist-electron/main/model-adapter.js');const model=new DeepSeekModelAdapter(async()=>({apiKey:key,baseUrl:cfg.deepseekBaseUrl,model:'deepseek-v4-flash'}));write('status.json',{status:'running',startedAt:new Date().toISOString()});
 const raw=await model.complete(system,JSON.stringify(payload),'analysis');fs.writeFileSync(path.join(root,'raw-response.json'),raw);write('call-meta.json',{...model.getLastCallInfo(),requestedModel:'deepseek-v4-flash'});
 const plan=JSON.parse(raw),errors=validate(plan,units);write('validation.json',{errors,selectedHook:errors.length?null:selectedText(plan.hooks[plan.selectedHook],units),bodyUnits:plan.body?.length});write('status.json',{status:errors.length?'validation_failed':'completed',finishedAt:new Date().toISOString()});app.quit();
}).catch(e=>{write('error.json',{message:String(e.message).slice(0,500)});app.quit()});
