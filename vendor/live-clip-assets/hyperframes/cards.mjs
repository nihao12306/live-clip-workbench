import {readFile,copyFile,mkdir} from "node:fs/promises";
import {constants} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const library = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(path.join(library,"cards.json"),"utf8"));
const usage = [
  "node cards.mjs list",
  "node cards.mjs show <name>",
  "node cards.mjs add <name> [--project PATH] [--params FILE] [--start SECONDS]",
  "                   [--duration SECONDS] [--track INTEGER] [--instance ID] [--json]",
  "                   [--aspect auto|16:9|9:16] [--scale 0.35–1] [--position ANCHOR]",
  "                   [--face-box x,y,width,height]",
].join("\n");
const flagNames = new Set(["project","params","start","duration","track","instance","json","aspect","scale","position","face-box"]);
const anchors = {
  "top-left":[0,0], "top":[.5,0], "top-right":[1,0], "left":[0,.5], "center":[.5,.5],
  "right":[1,.5], "bottom-left":[0,1], "bottom":[.5,1], "bottom-right":[1,1],
};
const palette = ["background","foreground","muted","accent","secondary"];
const numbers = value => typeof value === "number" && Number.isFinite(value) && value>=0;
const text = value => typeof value === "string";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function validData(name,data) {
  if (name === "mk-progress-stat") {
    return record(data) && numbers(data.value) && numbers(data.max) && data.max>0 &&
      data.value<=data.max && text(data.unit) && text(data.caption);
  }
  if (name === "mk-specs-list") {
    return Array.isArray(data) && data.length>=1 && data.length<=6 &&
      data.every(row=>record(row) && text(row.label) && text(row.value));
  }
  if (name === "flowchart") {
    return record(data) && text(data.root) && Array.isArray(data.branches) &&
      data.branches.length===2 && data.branches.every(branch=>record(branch) &&
        text(branch.title) && Array.isArray(branch.items) && branch.items.length===2 && branch.items.every(text));
  }
  if (name === "lt-dark-card") return record(data) && text(data.organization);
  if (name === "yt-comment-card") {
    return Array.isArray(data) && data.length>=1 && data.length<=3 &&
      data.every(item=>record(item) && text(item.name) && text(item.text) && text(item.time) &&
        (item.initial===undefined || text(item.initial)) && (item.likes===undefined || numbers(item.likes)));
  }
  if (!record(data) || !Array.isArray(data.labels) || data.labels.length<2 ||
      data.labels.length>12 || !data.labels.every(text)) return false;
  const validSeries = series=>record(series) && text(series.name) &&
    Array.isArray(series.values) && series.values.length===data.labels.length && series.values.every(numbers);
  if (name === "data-chart") {
    return [data.bars,data.line].every(series=>validSeries(series) && text(series.unit) &&
      (series.max===undefined || (numbers(series.max) && series.max>0)));
  }
  const maxSeries = name==="mk-line-graph" ? 2 : 7;
  return text(data.unit) && Array.isArray(data.series) && data.series.length>=1 &&
    data.series.length<=maxSeries && data.series.every(validSeries);
}

async function variables(file,card) {
  if (!file) return {};
  const values = JSON.parse((await readFile(file,"utf8")).replace(/^\uFEFF/,""));
  if (!record(values)) throw Error("参数文件必须是 JSON 对象。");
  for (const [key,value] of Object.entries(values)) {
    if (key === "data") {
      const data = text(value) ? JSON.parse(value) : value;
      if (!validData(card.name,data)) throw Error("data 的结构或数值不适用。请参照 show 输出和 README。");
      values.data = JSON.stringify(data);
    } else if (palette.includes(key)) {
      if (!text(value) || !/^(#[0-9a-f]{6}|transparent)$/i.test(value)) throw Error(key+" 必须为 #RRGGBB 或 transparent。");
    } else if (key === "title" || key === "subtitle") {
      if (!text(value)) throw Error(key+" 必须为文本。");
    } else if (key === "scale") {
      if (!numbers(value) || value<.35 || value>1) throw Error("scale 必须为 0.35–1 的数值。");
    } else if (key === "position") {
      if (!Object.hasOwn(anchors,value)) throw Error("未知卡片位置 "+value);
    } else if (key === "camera") {
      if (!["auto","on","off"].includes(value)) throw Error("camera 只接受 auto、on 或 off。");
    } else {
      throw Error("未知参数 "+key);
    }
  }
  return values;
}

function options(args) {
  const flags = {};
  for (let i=0;i<args.length;i++) {
    const name=args[i].startsWith("--") ? args[i].slice(2) : "";
    if (!flagNames.has(name) || Object.hasOwn(flags,name)) throw Error("未知或重复选项 "+args[i]);
    if (name==="json") {
      flags.json=true;
    } else {
      const value=args[++i];
      if (value===undefined || value.startsWith("--")) throw Error("选项 --"+name+" 缺少值");
      flags[name]=value;
    }
  }
  return flags;
}

function finite(option,fallback,min,max=Infinity) {
  const value = option===undefined ? fallback : Number(option);
  if (!Number.isFinite(value) || value<min || value>max) throw Error("时间或轨道参数超出范围。");
  return value;
}

function escapeAttr(value) {
  return value.replace(/[&<>'"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[c]));
}

async function selectAspect(project,requested="auto") {
  if (requested==="16:9" || requested==="9:16") return requested;
  if (requested!=="auto") throw Error("--aspect 只接受 auto、16:9 或 9:16。");
  let html;
  try { html=await readFile(path.join(project,"index.html"),"utf8"); }
  catch (error) { if (error.code==="ENOENT") return "16:9"; throw error; }
  const tags=html.replace(/<!--[\s\S]*?-->/g,"").match(/<[a-z][^<>]*\bdata-composition-id\s*=\s*[^<>]+>/gi) ?? [];
  const first=tags.find(tag=>!/\bdata-composition-src\s*=/.test(tag) && /\bdata-width\s*=/.test(tag) && /\bdata-height\s*=/.test(tag));
  if (!first) return "16:9";
  const width=Number(first.match(/\bdata-width\s*=\s*["']?(\d+)/i)?.[1]);
  const height=Number(first.match(/\bdata-height\s*=\s*["']?(\d+)/i)?.[1]);
  return height>width ? "9:16" : "16:9";
}

function positionCard(values,flags) {
  if (flags.scale!==undefined) values.scale=finite(flags.scale,1,.35,1);
  const requested=flags.position ?? (flags["face-box"] ? undefined : values.position);
  if (requested && requested!=="auto" && !Object.hasOwn(anchors,requested)) throw Error("未知卡片位置 "+requested);
  if (!flags["face-box"]) {
    if (requested==="auto") throw Error("自动避脸需要通过 --face-box 提供人脸区域。");
    if (requested) values.position=requested;
    return;
  }
  const parts=flags["face-box"].split(",").map(value=>value.trim());
  const [x,y,w,h]=parts.map(Number);
  if (parts.length!==4 || parts.some(value=>!value) || ![x,y,w,h].every(numbers) ||
      !w || !h || x+w>1.000001 || y+h>1.000001) {
    throw Error("人脸框使用画面比例 x,y,width,height，例如 0.28,0.12,0.44,0.36。");
  }
  const clearance=.03;
  const search = requested && requested!=="auto" ? [requested] :
    ["bottom","bottom-left","bottom-right","left","right","top","top-left","top-right","center"];
  const max=values.scale ?? 1;
  for (let number=Math.round(max*100);number>=35;number--) {
    const scale=Math.min(number/100,max);
    for (const position of search) {
      const [anchorX,anchorY]=anchors[position];
      const left=anchorX*(1-scale), top=anchorY*(1-scale);
      if (left+scale<=x-clearance || left>=x+w+clearance ||
          top+scale<=y-clearance || top>=y+h+clearance) {
        values.position=position;
        values.scale=scale;
        return;
      }
    }
  }
  throw Error("卡片在允许的大小与位置范围内无法避开人脸。请切换出场区间或采用独立信息画面。");
}

async function installFile(from,to) {
  try { await copyFile(from,to,constants.COPYFILE_EXCL); }
  catch (error) {
    if (error.code!=="EEXIST") throw error;
    const [original,current] = await Promise.all([readFile(from),readFile(to)]);
    if (!original.equals(current)) throw Error("目标文件已有不同内容，请先移开或保留旧版本："+to);
  }
}

async function add(card,flags) {
  const project = path.resolve(flags.project ?? ".");
  const start = finite(flags.start,0,0);
  const duration = finite(flags.duration,card.duration,.01,card.duration);
  const track = finite(flags.track,1,0);
  if (!Number.isInteger(track)) throw Error("轨道必须是非负整数。");
  const id = flags.instance ?? card.compositionId;
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) throw Error("实例 ID 以英文字母开头，仅用英文字母、数字、短横或下划线。");
  const values = await variables(flags.params,card);
  positionCard(values,flags);
  const aspect=await selectAspect(project,flags.aspect);
  const layout=card.layouts[aspect];
  const source = "compositions/hf-cards/"+layout.file;
  const gsap = "assets/hf-cards/gsap.min.js";
  const license = "assets/hf-cards/HYPERFRAMES-LICENSE.txt";
  const notice = "assets/hf-cards/NOTICE.txt";
  await Promise.all([
    mkdir(path.dirname(path.join(project,source)),{recursive:true}),
    mkdir(path.dirname(path.join(project,gsap)),{recursive:true}),
  ]);
  await installFile(path.join(library,"assets/gsap.min.js"),path.join(project,gsap));
  await installFile(path.join(library,"HYPERFRAMES-LICENSE.txt"),path.join(project,license));
  await installFile(path.join(library,"NOTICE.txt"),path.join(project,notice));
  await installFile(path.join(library,"blocks",layout.file),path.join(project,source));
  const attrs = [
    'class="clip"', 'id="'+id+'-host"', 'data-composition-id="'+id+'"',
    'data-composition-src="'+source+'"', 'data-start="'+start+'"', 'data-duration="'+duration+'"',
    'data-track-index="'+track+'"', 'data-track-kind="graphics"',
    'data-width="'+layout.width+'"', 'data-height="'+layout.height+'"',
  ];
  if (Object.keys(values).length) attrs.push("data-variable-values='"+escapeAttr(JSON.stringify(values))+"'");
  const result = {
    name:card.name,aspect,width:layout.width,height:layout.height,variables:values,files:[source,gsap,license,notice],
    script:'<script src="'+gsap+'"></script>',
    snippet:"<div\n  "+attrs.join("\n  ")+"\n></div>",
  };
  console.log(flags.json ? JSON.stringify(result,null,2) : result.script+"\n\n"+result.snippet);
}

async function main() {
  const [command,name,...args] = process.argv.slice(2);
  if (command===undefined || command==="--help") { console.log(usage); return; }
  if (command==="list" && name===undefined) {
    for (const card of manifest) console.log(card.name+"\t"+card.label+"\t"+card.duration+" 秒");
    return;
  }
  const card = manifest.find(card=>card.name===name);
  if (!card) throw Error("找不到组件 "+(name ?? "")+"\n"+usage);
  if (command==="show" && args.length===0) {
    console.log(JSON.stringify(card,null,2));
    return;
  }
  if (command==="add") { await add(card,options(args)); return; }
  throw Error(usage);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
