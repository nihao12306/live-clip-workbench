const $=id=>document.getElementById(id), v=$('v'), cv=$('cv'), g=cv.getContext('2d'), gold='#F3DF87'
let d,current,logos=new Map(),dirty=false,drag=null
const styles={
  schoolgrid:['多校并列',null,gold],
  plain:['无框浅金大字',null,gold],
  major:['奶油金词卡',null,gold],
  white:['白字',null,'white'],
  cream:['浅金字',null,gold],
  yellow:['浅金字',null,gold],
  school:['校徽与数据标',null,gold],
  pair:['并列双项',null,gold],
  compare:['双校对比',null,gold],
  group:['逐词累加标签',null,gold],
  flowchart:['极简步骤卡',null,gold],
  bars:['极简柱状图',null,gold],
  specs:['极简要点卡',null,gold],
  summary:['一图总结卡',null,gold]
}
function active(t){return d.cues.find(c=>c.start<=t&&t<c.end)||(t>=d.duration-.001?d.cues.at(-1):null)}
function roundRect(x,y,w,h,r){
  g.beginPath();g.moveTo(x+r,y);g.lineTo(x+w-r,y);g.quadraticCurveTo(x+w,y,x+w,y+r)
  g.lineTo(x+w,y+h-r);g.quadraticCurveTo(x+w,y+h,x+w-r,y+h);g.lineTo(x+r,y+h)
  g.quadraticCurveTo(x,y+h,x,y+h-r);g.lineTo(x,y+r);g.quadraticCurveTo(x,y,x+r,y);g.closePath()
}
function drawCrest(im,cx,cy,r){
  if(!im)return
  g.save()
  g.beginPath();g.arc(cx,cy,r+5,0,Math.PI*2);g.fillStyle='rgba(255,255,255,0.95)';g.shadowColor='#0008';g.shadowBlur=14;g.shadowOffsetY=4;g.fill()
  g.shadowColor='transparent'
  g.beginPath();g.arc(cx,cy,r,0,Math.PI*2);g.clip()
  g.drawImage(im,cx-r,cy-r,2*r,2*r)
  g.restore()
}
function fontStack(font){
  const pref=d&&d.fontFamily?d.fontFamily:''
  if(pref==='puhuiti'&&d.fonts&&d.fonts.puhuiti)return 'puhuiti, '+font+', "PingFang SC", "Microsoft YaHei", sans-serif'
  if(pref==='douyin'&&d.fonts&&d.fonts.douyin)return 'douyin, '+font+', "PingFang SC", "Microsoft YaHei", sans-serif'
  return font+', puhuiti, "PingFang SC", "Microsoft YaHei", sans-serif'
}
function wrapSemantic(text,width){
  if(text.includes('\n'))return text.replace(/\r/g,'').split('\n')
  if(text.length<=width)return [text]
  if(window.semanticLines)return window.semanticLines(text,width,window.schoolNames)
  // Standalone preview without the workbench bridge.
  const rows=['']
  for(const {segment} of new Intl.Segmenter('zh',{granularity:'word'}).segment(text)){
    if(rows.at(-1)&&rows.at(-1).length+segment.length>width)rows.push('')
    rows[rows.length-1]+=segment
  }
  return rows
}
function line(text,x,y,size,font,color,bg,hi='',limit=910){
  if(!text)return
  const rows=wrapSemantic(text,Math.max(5,Math.floor(limit/size)))
  const px=Math.min(size,Math.max(34,180/rows.length))
  rows.forEach((row,i)=>singleLine(row,x,y+(i-(rows.length-1)/2)*px*1.16,px,font,color,bg,hi,limit))
}
function singleLine(text,x,y,size,font,color,bg,hi='',limit=910){
  if(!text)return
  g.save();g.translate(x,y);g.font=(d.fonts&&d.fonts[font]?'':'bold ')+size+'px '+fontStack(font)
  g.textBaseline='middle';let w=g.measureText(text).width
  g.scale(Math.min(1,limit/(w+30)),Math.min(1,limit/(w+30)))
  if(bg){
    g.fillStyle=bg
    roundRect(-w/2-18,-size*.54-10,w+36,size*1.08+20,14);g.fill()
  }
  if(!bg||color!='black'){g.shadowColor='#000e';g.shadowBlur=bg?4:16;g.shadowOffsetY=bg?2:7}
  let i=hi?text.indexOf(hi):-1,offset=-w/2
  for(let s of i<0?[text]:[text.slice(0,i),hi,text.slice(i+hi.length)]){
    g.fillStyle=s===hi?gold:color;g.fillText(s,offset,0);offset+=g.measureText(s).width
  }
  g.restore()
}
function applyMotionTransform(c,a){
  const m=c.motion||'still'
  if(m==='still')return {p:1,wipe:1}
  const custom=(d.customMotions||{})[m]
  const dur=custom&&custom.duration?custom.duration:(m==='wipe'?0.34:m==='scaleFade'?0.30:0.26)
  const raw=Math.min(1,Math.max(0,a/dur))
  const easeOut=1-Math.pow(1-raw,3)
  if(custom&&custom.from){
    const f=custom.from
    const os=custom.overshoot||1
    const p=os>1?Math.min(os,easeOut*os)-(raw>0.7?(raw-0.7)/0.3*(os-1):0):easeOut
    const tx=(f.tx||0)*(1-easeOut), ty=(f.ty||0)*(1-easeOut)
    const sc=(f.scale!==undefined?f.scale:1)+(1-(f.scale!==undefined?f.scale:1))*p
    const rot=((f.rotateDeg||0)*(1-easeOut))*Math.PI/180
    const al=(f.alpha!==undefined?f.alpha:0)+(1-(f.alpha!==undefined?f.alpha:0))*easeOut
    g.translate(tx,ty);if(rot)g.rotate(rot);g.scale(sc,sc);g.globalAlpha*=al
    return {p:easeOut,wipe:custom.wipeDir?easeOut:1}
  }
  if(m==='pop'){
    const k=raw<0.72?0.68+0.39*(raw/0.72):1.07-0.07*((raw-0.72)/0.28)
    g.scale(k,k);g.globalAlpha*=easeOut
  }else if(m==='rise'){
    g.translate(0,(1-easeOut)*44);g.globalAlpha*=easeOut
  }else if(m==='fade'){
    g.globalAlpha*=easeOut
  }else if(m==='slideLeft'){
    g.translate((1-easeOut)*110,0);g.globalAlpha*=easeOut
  }else if(m==='slideRight'){
    g.translate(-(1-easeOut)*110,0);g.globalAlpha*=easeOut
  }else if(m==='stamp'){
    const k=1.42-0.42*easeOut
    g.scale(k,k);g.globalAlpha*=Math.min(1,raw*2.4)
  }else if(m==='scaleFade'){
    const k=0.90+0.10*easeOut
    g.scale(k,k);g.globalAlpha*=easeOut
  }else if(m==='wipe'){
    g.globalAlpha*=Math.min(1,raw*2.2)
    return {p:easeOut,wipe:easeOut}
  }
  return {p:easeOut,wipe:1}
}
function wrapTextLines(text,maxW,fontSpec,maxLines=2){
  const s=String(text||'').trim()
  if(!s)return []
  g.save();g.font=fontSpec
  const width=Math.max(4,Math.floor(maxW/g.measureText('字').width))
  g.restore()
  const lines=wrapSemantic(s,width)
  if(lines.length>maxLines&&!s.includes('\n'))lines.splice(maxLines-1,Infinity,lines.slice(maxLines-1).join(''))
  return lines
}
function drawFittedText(text,x,y,maxW,fontSpec,color,align='left'){
  if(!text)return
  g.save()
  g.font=fontSpec;g.fillStyle=color;g.textAlign=align;g.textBaseline='middle'
  const w=g.measureText(text).width
  if(w>maxW&&maxW>20){
    const sc=maxW/w
    g.translate(x,y);g.scale(sc,sc);g.fillText(text,0,0)
  }else{
    g.fillText(text,x,y)
  }
  g.restore()
}
function drawWrappedBlock(text,x,y,maxW,lineH,fontSpec,color,maxLines=2,align='left'){
  const lines=wrapTextLines(text,maxW,fontSpec,maxLines)
  if(!lines.length)return 0
  const startY=lines.length===1?y:y-((lines.length-1)*lineH)/2
  lines.forEach((ln,idx)=>{
    drawFittedText(ln,x,startY+idx*lineH,maxW,fontSpec,color,align)
  })
  return lines.length
}
function drawStarfieldBands(){
  // Subtle crisp starlight dust on top (y=0..420) & bottom (y=1524..1920) black bands (matching 曾老师 reference!)
  if(!d||!d.blackBandMode)return
  g.save()
  for(let j=1;j<=72;j++){
    const x=(j*251+37)%1080
    const yTop=(j*j*23+19)%414
    const yBot=1528+((j*j*31+43)%388)
    const r=(j%3===0)?1.9:1.2
    const al=(0.14+(j%5)*0.055).toFixed(2)
    g.fillStyle='rgba(255,255,255,'+al+')'
    g.beginPath();g.arc(x,yTop,r,0,Math.PI*2);g.fill()
    g.beginPath();g.arc((x+413)%1080,yBot,r,0,Math.PI*2);g.fill()
  }
  g.restore()
}
function drawPersistentSidebar(t,c){
  // Persistent Left Big-Picture HUD Rail (matching 锐哥说升学: rock-steady, NEVER flashes, smooth royal-blue highlight!)
  const sb=d&&d.sidebar
  if(!sb||!sb.items||!sb.items.length)return
  if(c&&c.layout==='pip_full')return
  const startCue=d.cues.find(x=>x.id===sb.startCueId)||d.cues[0]
  const startT=(startCue&&d.cues[0]&&startCue.id===d.cues[0].id)?0:(startCue?startCue.start:0)
  if(t<startT)return
  const introP=Math.min(1,Math.max(0,(t-startT)/0.30))
  const introEase=1-Math.pow(1-introP,3)

  const activeArr=(c&&Array.isArray(c.railActive))?c.railActive:[]
  const badges=(c&&c.railBadges&&typeof c.railBadges==='object')?c.railBadges:{}
  const prevCueIdx=c?d.cues.indexOf(c)-1:-1
  const prevCue=prevCueIdx>=0?d.cues[prevCueIdx]:null
  const prevActive=(prevCue&&Array.isArray(prevCue.railActive))?prevCue.railActive:[]
  const transP=c?Math.min(1,Math.max(0,(t-c.start)/0.22)):1
  const transEase=1-Math.pow(1-transP,3)

  const items=sb.items.slice(0,7)
  const x0=26, y0=452, w=296, rowH=items.length>6?56:64, gap=items.length>6?8:10
  g.save()
  g.globalAlpha*=introEase
  g.translate((1-introEase)*-26,0)

  let curY=y0
  if(sb.title){
    roundRect(x0,curY,w,42,10)
    g.fillStyle='rgba(12,16,24,0.72)';g.fill()
    g.strokeStyle='rgba(255,255,255,0.16)';g.lineWidth=1.5;g.stroke()
    drawFittedText(sb.title,x0+18,curY+22,w-36,'800 24px '+fontStack('upper'),'#F3DF87','left')
    curY+=50
  }

  items.forEach((it,idx)=>{
    const isNow=activeArr.includes(idx)
    const wasBefore=prevActive.includes(idx)
    const blend=isNow?(wasBefore?1:transEase):(wasBefore?(1-transEase):0)
    const badge=badges[String(idx)]||''
    const nudgeX=blend*8

    g.save()
    g.translate(nudgeX,0)
    roundRect(x0,curY,w,rowH,12)
    // Smooth crossfade from translucent dark glass to clean Academic Royal Blue (#2563EB)
    const rCol=Math.round(12+(37-12)*blend)
    const gCol=Math.round(16+(99-16)*blend)
    const bCol=Math.round(24+(235-24)*blend)
    const aCol=(0.66+(0.93-0.66)*blend).toFixed(3)
    g.fillStyle='rgba('+rCol+','+gCol+','+bCol+','+aCol+')';g.fill()
    g.strokeStyle=blend>0.4?'rgba(147,197,253,'+(0.35+0.55*blend).toFixed(2)+')':'rgba(255,255,255,0.16)'
    g.lineWidth=blend>0.4?2.2:1.4;g.stroke()

    // Compact code square (1, 2, 3... or A, B, C...)
    const codeX=x0+12, codeY=curY+14, codeS=36
    roundRect(codeX,codeY,codeS,codeS,8)
    g.fillStyle=blend>0.5?'#FFFFFF':'rgba(255,255,255,0.18)';g.fill()
    drawFittedText(it.code||String(idx+1),codeX+codeS/2,codeY+codeS/2+1,codeS-6,'900 23px '+fontStack('upper'),blend>0.5?'#1D4ED8':'#E2E8F0','center')

    // Optional right-side tier badge (T1/T2/T3/首选)
    let badgeW=0
    if(badge){
      const bFont='900 20px '+fontStack('upper')
      g.font=bFont
      badgeW=Math.min(78,Math.max(44,g.measureText(badge).width+18))
      const bx=x0+w-10-badgeW, by=curY+16, bh=32
      roundRect(bx,by,badgeW,bh,7)
      const isTop=/^(T1|首选|推荐|第一|✓)$/.test(badge)
      g.fillStyle=isTop?'#F3DF87':'rgba(255,255,255,0.20)';g.fill()
      drawFittedText(badge,bx+badgeW/2,by+bh/2+1,badgeW-8,bFont,isTop?'#0F172A':'#FFFFFF','center')
    }

    // School/item name
    const nameMaxW=w-64-(badgeW?badgeW+14:12)
    if(it.sub){
      drawFittedText(it.name,x0+58,curY+22,nameMaxW,'900 26px '+fontStack('upper'),'#FFFFFF','left')
      drawFittedText(it.sub,x0+58,curY+47,nameMaxW,'600 19px '+fontStack('caption'),blend>0.5?'rgba(219,234,254,0.95)':'rgba(203,213,225,0.82)','left')
    }else{
      drawFittedText(it.name,x0+58,curY+rowH/2+1,nameMaxW,'900 27px '+fontStack('upper'),'#FFFFFF','left')
    }
    g.restore()
    curY+=rowH+gap
  })
  g.restore()
}
function drawTierBoard(t,c){
  // Chest-level Multi-Row Tiered Ranking Board (sits cleanly above bottom subtitle, supports 12-20+ schools without truncation!)
  const tb=d&&d.tierBoard
  if(!tb||!Array.isArray(tb.rows)||!tb.rows.length)return
  if(c&&c.layout==='pip_full')return
  const startCue=d.cues.find(x=>x.id===tb.startCueId)||d.cues[0]
  const startT=(startCue&&d.cues[0]&&startCue.id===d.cues[0].id)?0:(startCue?startCue.start:0)
  if(t<startT)return
  const introP=Math.min(1,Math.max(0,(t-startT)/0.28))
  const introEase=1-Math.pow(1-introP,3)

  const activeIdx=(c&&typeof c.tierActive==='number')?c.tierActive:-1
  const prevCueIdx=c?d.cues.indexOf(c)-1:-1
  const prevCue=prevCueIdx>=0?d.cues[prevCueIdx]:null
  const prevActive=(prevCue&&typeof prevCue.tierActive==='number')?prevCue.tierActive:-1
  const transP=c?Math.min(1,Math.max(0,(t-c.start)/0.22)):1
  const transEase=1-Math.pow(1-transP,3)

  const rows=tb.rows.slice(0,5)
  const boardW=996
  const x0=Math.round((1080-boardW)/2)
  const rowH=rows.length>=5?58:rows.length===4?64:70
  const gap=rows.length>=5?8:10
  const titleH=tb.title?42:0
  const totalH=titleH+rows.length*rowH+Math.max(0,rows.length-1)*gap
  const baseBottom=(typeof tb.y==='number'&&tb.y>600)?Math.min(1415,tb.y):1386
  const y0=Math.max(660,baseBottom-totalH)
  const fUpper=fontStack('upper')
  const fCap=fontStack('caption')

  g.save()
  g.globalAlpha*=introEase
  g.translate(0,(1-introEase)*22)

  let curY=y0
  if(tb.title){
    const tf='900 26px '+fUpper
    g.font=tf
    const tw=Math.min(boardW,Math.max(180,g.measureText(tb.title).width+42))
    roundRect(540-tw/2,curY,tw,34,17)
    g.fillStyle='rgba(12,16,24,0.78)';g.fill()
    g.strokeStyle='rgba(243,223,135,0.55)';g.lineWidth=1.6;g.stroke()
    drawFittedText(tb.title,540,curY+18,tw-24,tf,gold,'center')
    curY+=titleH
  }

  rows.forEach((row,idx)=>{
    const isNow=idx===activeIdx
    const wasBefore=idx===prevActive
    const blend=isNow?(wasBefore?1:transEase):(wasBefore?(1-transEase):0)
    const bounce=isNow&&!wasBefore?Math.sin(Math.min(1,transP)*Math.PI)*0.032:0
    const sc=1+blend*0.022+bounce

    g.save()
    const cx=x0+boardW/2, cy=curY+rowH/2
    g.translate(cx,cy);g.scale(sc,sc);g.translate(-cx,-cy)

    roundRect(x0,curY,boardW,rowH,13)
    const rCol=Math.round(12+(37-12)*blend)
    const gCol=Math.round(16+(99-16)*blend)
    const bCol=Math.round(24+(235-24)*blend)
    const aCol=(0.74+(0.94-0.74)*blend).toFixed(3)
    g.shadowColor='rgba(0,0,0,0.45)';g.shadowBlur=blend>0.4?16:8;g.shadowOffsetY=4
    g.fillStyle='rgba('+rCol+','+gCol+','+bCol+','+aCol+')';g.fill()
    g.shadowColor='transparent'
    g.strokeStyle=blend>0.4?'rgba(243,223,135,'+(0.55+0.4*blend).toFixed(2)+')':'rgba(255,255,255,0.18)'
    g.lineWidth=blend>0.4?2.4:1.3;g.stroke()

    // Left tier pill (e.g. 第一梯队 / T1)
    const tierLabel=String(row.tier||('T'+(idx+1))).trim()
    const tierFont='900 '+(tierLabel.length>4?22:24)+'px '+fUpper
    g.font=tierFont
    const badgeW=Math.min(156,Math.max(92,g.measureText(tierLabel).width+28))
    const badgeH=rowH-16
    roundRect(x0+10,curY+8,badgeW,badgeH,9)
    g.fillStyle=blend>0.4?gold:(idx===0?'rgba(243,223,135,0.28)':'rgba(255,255,255,0.16)')
    g.fill()
    drawFittedText(tierLabel,x0+10+badgeW/2,curY+rowH/2+1,badgeW-12,tierFont,blend>0.4?'#0F172A':(idx===0?gold:'#F1F5F9'),'center')

    // Right school items (clean horizontal chips or spaced row so ALL schools fit crisply)
    const items=(Array.isArray(row.items)?row.items:[]).map(s=>String(s||'').trim()).filter(Boolean)
    const areaX=x0+badgeW+24
    const areaW=boardW-badgeW-38
    if(items.length<=5){
      const chipGap=10
      const itemFont='900 '+(items.length<=3?28:25)+'px '+fCap
      g.font=itemFont
      const widths=items.map(it=>Math.max(76,g.measureText(it).width+28))
      const rawTotal=widths.reduce((s,w)=>s+w,0)+Math.max(0,items.length-1)*chipGap
      const fitScale=rawTotal>areaW?areaW/rawTotal:1
      let px=areaX
      const chipH=rowH-18
      items.forEach((it,ii)=>{
        const cw=widths[ii]*fitScale
        roundRect(px,curY+9,cw,chipH,8)
        g.fillStyle=blend>0.4?'rgba(255,255,255,0.20)':'rgba(255,255,255,0.09)'
        g.fill()
        drawFittedText(it,px+cw/2,curY+rowH/2+1,cw-12,itemFont,'#FFFFFF','center')
        px+=cw+chipGap*fitScale
      })
    }else{
      const joined=items.join('  ·  ')
      drawFittedText(joined,areaX,curY+rowH/2+1,areaW,'800 24px '+fCap,'#FFFFFF','left')
    }
    g.restore()
    curY+=rowH+gap
  })
  g.restore()
}
function drawFullPipBackdrop(c){
  // Full-screen summary only. Lower cards use text shadows, without a panel.
  g.save()
  const grad=g.createLinearGradient(0,416,0,1532)
  grad.addColorStop(0,'#000')
  grad.addColorStop(1,'#000')
  g.fillStyle=grad
  g.fillRect(0,416,1080,1116)
  const glow=g.createRadialGradient(240,540,30,240,540,600)
  glow.addColorStop(0,'rgba(243,223,135,0.16)')
  glow.addColorStop(1,'rgba(243,223,135,0)')
  g.fillStyle=glow
  g.fillRect(0,416,1080,1116)
  g.fillStyle='rgba(243,223,135,0.36)'
  g.fillRect(48,422,984,2)
  g.fillRect(48,1524,984,2)
  g.restore()
}
function drawVideoPipBackdrop(t){
  const vp=d&&d.videoPip
  if(!vp||!vp.enabled)return false
  const s=Number.isFinite(vp.startSec)?vp.startSec:0
  const e=Number.isFinite(vp.endSec)?vp.endSec:99999
  if(t<s-0.001||t>e+0.001)return false
  g.save()
  const mode=vp.backdrop||'flowing_dark'
  if(mode==='pure_black'){
    g.fillStyle='#05070C'
    g.fillRect(0,0,1080,1920)
  }else if(mode==='starfield'){
    g.fillStyle='#060912'
    g.fillRect(0,0,1080,1920)
    for(let j=1;j<=110;j++){
      const x=(j*251+37)%1080, y=(j*j*41+19)%1920
      const r=(j%3===0)?2.0:1.2
      const al=(0.14+((j+Math.floor(t*2))%5)*0.06).toFixed(2)
      g.fillStyle='rgba(255,255,255,'+al+')'
      g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.fill()
    }
  }else{
    // Flowing dark obsidian/indigo/gold silk gradient (subtle living motion, never dead flat black!)
    const bg=g.createLinearGradient(0,0,1080,1920)
    bg.addColorStop(0,'#060913')
    bg.addColorStop(0.5,'#0C1324')
    bg.addColorStop(1,'#05070E')
    g.fillStyle=bg
    g.fillRect(0,0,1080,1920)
    const cx1=540+Math.sin(t*0.55)*260, cy1=720+Math.cos(t*0.42)*220
    const g1=g.createRadialGradient(cx1,cy1,40,cx1,cy1,740)
    g1.addColorStop(0,'rgba(37,99,235,0.28)')
    g1.addColorStop(0.55,'rgba(30,58,138,0.12)')
    g1.addColorStop(1,'rgba(6,9,19,0)')
    g.fillStyle=g1
    g.fillRect(0,0,1080,1920)
    const cx2=540+Math.cos(t*0.48)*280, cy2=1260+Math.sin(t*0.38)*190
    const g2=g.createRadialGradient(cx2,cy2,30,cx2,cy2,620)
    g2.addColorStop(0,'rgba(243,223,135,0.18)')
    g2.addColorStop(0.55,'rgba(243,223,135,0.06)')
    g2.addColorStop(1,'rgba(6,9,19,0)')
    g.fillStyle=g2
    g.fillRect(0,0,1080,1920)
    for(let j=1;j<=64;j++){
      const x=(j*251+37+Math.round(t*8*(j%3+1)))%1080
      const y=(j*j*43+19)%1920
      g.fillStyle='rgba(255,255,255,'+(0.10+(j%4)*0.05).toFixed(2)+')'
      g.beginPath();g.arc(x,y,(j%3===0)?1.8:1.1,0,Math.PI*2);g.fill()
    }
  }
  g.restore()
  return true
}
function draw(t){
  g.clearRect(0,0,1080,1920)
  const hasVideoPip=drawVideoPipBackdrop(t)
  if(!hasVideoPip)drawStarfieldBands()
  if(d.title&&d.title.length){
    g.fillStyle='#000';g.fillRect(0,0,1080,510)
    d.title.slice(0,2).forEach((s,i)=>line(s,540,i?364:225,91,'upper',i?gold:'white'))
  }
  const c=active(t);if(v)v.style.transform='none'
  if(!c)return
  const isFullPip=c.layout==='pip_full'&&Boolean(c.upper)
  const next=d.cues[d.cues.indexOf(c)+1]
  const continuing=next?.cardContinued&&next.upper===c.upper&&next.start-c.end<0.035
  const ease=p=>{p=Math.min(1,Math.max(0,p));return p*p*(3-2*p)}
  const exit=continuing?1:ease((c.end-t)/0.18)
  if(isFullPip){g.save();g.globalAlpha*=exit;drawFullPipBackdrop(c);g.restore()}
  drawPersistentSidebar(t,c)
  drawTierBoard(t,c)

  const a=t-c.start-(c.delay||0)
  let z=1+((c.zoom||1)-1)*Math.sin(Math.PI*(t-c.start)/Math.max(0.05,c.end-c.start))**2
  if(v)v.style.transform='scale('+z+')'

  const hasChestCustom=Array.isArray(d.customLayers)&&d.customLayers.some(l=>{
    const s=Number.isFinite(l.startSec)?l.startSec:0, e=Number.isFinite(l.endSec)?l.endSec:99999
    return t>=s-0.001&&t<=e+0.001&&/\bzone-(?:chest|center)\b/.test(l.html||'')
  })
  const chestOccupied=!isFullPip&&(hasVideoPip||Boolean(d.tierBoard&&d.tierBoard.rows&&d.tierBoard.rows.length)||hasChestCustom)
  const hasUpper=Boolean(c.upper)&&!chestOccupied&&(a>=0||c.cardContinued)
  const light=['stagger','underline','breathe'].includes(c.motion)
  const multilineUpper=c.upper&&c.upper.includes('\n')
  const captionRows=wrapSemantic(c.caption||'',Math.max(5,Math.floor(910/c.size)))
  const upperY=captionRows.length>1&&c.uy<c.y?Math.min(c.uy,c.y-c.size*captionRows.length*.58-c.us*1.3-22):c.uy
  let solo=false
  if(light&&(a>=0||c.cardContinued)){
    const txt=(c.upper||c.caption||'').replace(/[|^]/g,' · ')
    const enter=c.cardContinued?1:ease(a/0.2)
    const sz=c.upper?c.us:c.size
    g.save()
    g.translate(c.upper?c.ux:c.x,c.upper?upperY:c.y)
    g.globalAlpha*=exit*enter
    if(c.motion==='stagger'){
      let rows=wrapSemantic(txt,Math.max(4,Math.round(txt.length*0.58)))
      if(rows.length===1&&c.upper&&c.caption&&c.caption!==txt){
        rows=[c.caption,txt]
        solo=true
      }
      if(rows.length===1){
        const tokens=Array.from(new Intl.Segmenter('zh',{granularity:'word'}).segment(txt))
        if(tokens.length>1&&!window.schoolNames?.includes(txt)&&!/\d/.test(txt)){
          const i=tokens.at(-1).index
          rows=[txt.slice(0,i),txt.slice(i)]
        }
      }
      if(rows.length>1)line(rows[0],0,-sz*.64,sz*.78,'upper','white',null)
      const p=rows.length===1||c.cardContinued?1:ease((a-.15)/.22)
      g.globalAlpha*=p
      line(rows.length===1?txt:rows.slice(1).join('\n'),0,(rows.length===1?0:sz*.53)+(1-p)*14,sz*1.12,'upper',gold,null)
    }else{
      const k=c.motion==='breathe'?1+.04*Math.sin(Math.PI*Math.max(0,a)/Math.max(.1,c.end-c.start-(c.delay||0)))**2:1
      g.scale(k,k)
      line(txt,0,0,sz,'upper','white',null,c.highlight)
      if(c.motion==='underline'){
        const rows=wrapSemantic(txt,Math.max(5,Math.floor(910/sz)))
        const index=Math.max(0,rows.findIndex(s=>c.highlight&&s.includes(c.highlight)))
        const row=rows[index],key=c.highlight&&row.includes(c.highlight)?c.highlight:row
        g.font=sz+'px '+fontStack('upper')
        const w=g.measureText(row).width,ratio=Math.min(1,910/(w+30))
        const left=(g.measureText(row.slice(0,row.indexOf(key))).width-w/2)*ratio
        g.strokeStyle=gold;g.lineWidth=6;g.lineCap='round';g.beginPath()
        const y=sz*(.62+(index-(rows.length-1)/2)*1.16)
        g.moveTo(left,y);g.lineTo(left+g.measureText(key).width*ratio*ease((a-.08)/.36),y);g.stroke()
      }
    }
    g.restore()
  }else if(hasUpper){
    const anchorX=isFullPip?540:c.ux
    const anchorY=isFullPip?940:upperY
    const stepAnim=c.stepJustRevealed?Math.min(1,Math.max(0,a/0.26)):1
    const stepEase=1-Math.pow(1-stepAnim,3)
    const stepReady=!c.stepJustRevealed||a>=0
    g.save()
    g.globalAlpha*=exit
    g.translate(anchorX,anchorY)
    const outerMotionCue=c.cardContinued?Object.assign({},c,{motion:'still'}):c
    const {p,wipe}=applyMotionTransform(outerMotionCue,Math.max(0,a))
    if(wipe<0.999){
      g.beginPath();g.rect(-540,-540,1080*wipe,1080);g.clip()
    }
    const st=styles[c.style]||styles.plain
    const [,bg,color]=st
    const logo=logos.get(c.upper)
    const revealCap=typeof c.revealCount==='number'&&c.revealCount>0?c.revealCount:999
    // Before word onset of a newly revealed step, hold at previous step count (ZERO early spoiler!)
    const effectiveReveal=c.stepJustRevealed&&!stepReady?Math.max(1,revealCap-1):revealCap

    if(multilineUpper){
      line(c.upper,0,0,c.us,'upper',gold,null)
    }else if(c.style==='schoolgrid'){
      const names=c.upper.split('|')
      const slot=Math.min(310,900/Math.max(1,names.length))
      names.forEach((rawName,i)=>{
        const [name,subTag]=rawName.split('^')
        let x=(i-(names.length-1)/2)*slot,im=logos.get(name),r=Math.min(82,slot*.32)
        g.save()
        if(im)drawCrest(im,x,-18,r)
        line(name,x,im?96:0,Math.min(c.us,44),'school','#FFFFFF',null,'',slot-12)
        if(subTag)line(subTag,x,im?144:52,30,'upper',gold,null,'',slot-12)
        g.restore()
      })
    }else if(c.style==='compare'){
      // FRAMELESS dual-crest or dual-concept comparison (ZERO dark opaque box! Matching 锐哥 00:44 & 曾老师 01:54!)
      const items=c.upper.split('|').slice(0,2)
      const parsedItems=items.map(it=>it.split('^').map(s=>s.trim()))
      const hasCrests=parsedItems.some(([name])=>Boolean(logos.get(name)))
      const secondDelay=(c.second!==undefined)?Math.max(0.08,c.second-(c.delay||0)):0.22
      const showSecond=effectiveReveal>=2&&(c.cardContinued||c.motion==='still'||c.stepJustRevealed||a>=secondDelay)

      if(hasCrests){
        for(let i=0;i<parsedItems.length;i++){
          if(i===1&&!showSecond)continue
          const [name,desc,num]=parsedItems[i], im=logos.get(name)
          const x=i?235:-235
          g.save()
          if(i===1&&(c.stepJustRevealed||(c.motion!=='still'&&!c.cardContinued))){
            const step=c.stepJustRevealed&&stepReady?stepEase:Math.min(1,Math.max(0,(a-secondDelay)/0.22))
            g.globalAlpha*=step
            g.translate((1-step)*32,0)
          }
          if(im)drawCrest(im,x,-52,78)
          line(name,x,im?58:-24,Math.min(c.us,46),'school','#FFFFFF',null,'',400)
          if(desc)line(desc,x,im?108:30,32,'upper',gold,null,'',390)
          if(num){
            // Crisp pure white pill tag underneath
            g.save()
            const tf='900 28px '+fontStack('upper')
            g.font=tf
            const tw=Math.min(360,g.measureText(num).width+36)
            roundRect(x-tw/2,(im?134:64),tw,44,10);g.fillStyle='#FFFFFF';g.fill()
            drawFittedText(num,x,(im?157:87),tw-16,tf,'#0F172A','center')
            g.restore()
          }
          g.restore()
        }
        if(parsedItems.length===2&&showSecond){
          line('VS',0,-52,48,'upper','#FFFFFF',null,'',110)
        }
      }else{
        // Frameless lightweight dual-pill comparison (clean cream-gold + pure white chips, NO dark burgundy/red box!)
        for(let i=0;i<parsedItems.length;i++){
          if(i===1&&!showSecond)continue
          const [badge,head,sub]=parsedItems[i]
          const x=i?240:-240
          g.save()
          if(i===1&&(c.stepJustRevealed||(c.motion!=='still'&&!c.cardContinued))){
            const step=c.stepJustRevealed&&stepReady?stepEase:Math.min(1,Math.max(0,(a-secondDelay)/0.22))
            g.globalAlpha*=step
            g.translate((1-step)*32,0)
          }
          const topLabel=(badge||'').replace(/[❌✅✕✓]/g,'').trim()
          const mainLabel=head||topLabel
          const chipBg=i===0?'#FFFFFF':gold
          g.save()
          const mf='900 38px '+fontStack('upper')
          g.font=mf
          const mw=Math.min(430,Math.max(180,g.measureText(mainLabel).width+48))
          roundRect(x-mw/2,-36,mw,68,14)
          g.shadowColor='rgba(0,0,0,0.45)';g.shadowBlur=14;g.shadowOffsetY=5
          g.fillStyle=chipBg;g.fill()
          g.shadowColor='transparent'
          drawFittedText(mainLabel,x,-1,mw-24,mf,'#0F172A','center')
          g.restore()
          if(sub)line(sub,x,62,32,'caption','#FFFFFF',null,'',420)
          else if(topLabel&&head)line(topLabel,x,-66,28,'upper',i===0?'#FFFFFF':gold,null,'',400)
          g.restore()
        }
      }
    }else if(c.style==='flowchart'){
      // Airy Frosted Glass Step-by-Step Progression (restrained 3-color palette, ZERO thick gold border!)
      const sepF=c.upper.includes('^')?'^':(c.upper.includes('#')?'#':'')
      const [head,body]=sepF?[c.upper.slice(0,c.upper.indexOf(sepF)),c.upper.slice(c.upper.indexOf(sepF)+1)]:['核心路径',c.upper]
      const allSteps=(body||'').split('|').map(s=>s.trim()).filter(Boolean).slice(0,5)
      const totalSteps=allSteps.length
      const visCount=Math.max(1,Math.min(totalSteps,effectiveReveal))
      const visibleSteps=allSteps.slice(0,visCount)
      const hasProgressiveReveal=typeof c.revealCount==='number'&&c.revealCount>0

      const cardW=isFullPip?940:880
      const headerH=isFullPip?92:70
      const activeRowH=isFullPip?124:88
      const doneRowH=isFullPip?78:60
      const rowGap=isFullPip?14:10
      const bottomPad=20
      const rowHeights=visibleSteps.map((_,i)=>{
        if(!hasProgressiveReveal)return isFullPip?112:76
        return i===visCount-1?activeRowH:doneRowH
      })
      const bodyH=rowHeights.reduce((sum,h)=>sum+h,0)+Math.max(0,visibleSteps.length-1)*rowGap
      const cardH=headerH+bodyH+bottomPad
      const anchorBottomOffset=isFullPip?Math.min(340,cardH/2):Math.min(175,1395-anchorY)
      const topY=isFullPip?-cardH/2:(anchorBottomOffset-cardH)

      g.save()
      g.shadowColor='#000d';g.shadowBlur=9;g.shadowOffsetY=3

      drawFittedText(head,-cardW/2+30,topY+headerH/2,cardW-170,'900 '+(isFullPip?42:34)+'px '+fontStack('upper'),'#FFFFFF','left')
      if(totalSteps>1){
        const cntLabel=visCount+'/'+totalSteps
        roundRect(cardW/2-104,topY+headerH/2-18,74,36,10)
        g.fillStyle='rgba(255,255,255,0.12)';g.fill()
        drawFittedText(cntLabel,cardW/2-67,topY+headerH/2+1,64,'800 24px '+fontStack('upper'),gold,'center')
      }

      let curY=topY+headerH
      visibleSteps.forEach((rawStep,i)=>{
        let [stTitle,stDesc]=rawStep.split(':')
        stTitle=(stTitle||'').replace(/^步骤\s*\d+\s*[:：]?\s*/,'').trim()
        stDesc=(stDesc||'').trim()
        if(!stTitle&&stDesc){stTitle=stDesc;stDesc=''}
        const rh=rowHeights[i]
        const cy=curY+rh/2
        const isCurrent=!hasProgressiveReveal||i===visCount-1
        const isCompleted=hasProgressiveReveal&&i<visCount-1

        let animP=1
        if(hasProgressiveReveal&&c.stepJustRevealed&&stepReady&&i===visCount-1){
          animP=stepEase
        }else if(!hasProgressiveReveal&&c.motion!=='still'&&!c.cardContinued){
          animP=Math.min(1,Math.max(0,(a-i*0.14)/0.24))
        }

        g.save()
        g.globalAlpha*=animP*(isCompleted?0.68:1)
        if(animP<1)g.translate((1-animP)*-30,0)

        roundRect(-cardW/2+22,curY,cardW-44,rh,14)
        if(isCurrent&&hasProgressiveReveal){
          g.fillStyle='rgba(243,223,135,0.28)';g.fill()
          g.strokeStyle='rgba(243,223,135,0.65)';g.lineWidth=1.8;g.stroke()
        }else{
          g.fillStyle='rgba(255,255,255,0.06)';g.fill()
        }

        const cx=-cardW/2+62
        const br=isCurrent?20:16
        g.fillStyle=isCurrent?gold:'rgba(148,163,184,0.36)'
        g.beginPath();g.arc(cx,cy,br,0,Math.PI*2);g.fill()
        g.fillStyle=isCurrent?'#0F172A':'#FFFFFF'
        g.textAlign='center';g.textBaseline='middle'
        g.font='900 '+(isCurrent?24:20)+'px '+fontStack('upper')
        g.fillText(isCompleted?'✓':String(i+1),cx,cy+1)

        const tx=-cardW/2+102
        const maxTw=cardW-142
        if(isCurrent&&stDesc){
          drawFittedText(stTitle,tx,cy-16,maxTw,'900 33px '+fontStack('upper'),gold,'left')
          drawFittedText(stDesc,tx,cy+18,maxTw,'600 25px '+fontStack('caption'),'#FFFFFF','left')
        }else{
          drawFittedText(stTitle,tx,cy,maxTw,(isCurrent?'900 ':'700 ')+(isCurrent?33:27)+'px '+fontStack(isCurrent?'upper':'caption'),isCurrent?gold:'#FFFFFF','left')
        }
        g.restore()
        curY+=rh+rowGap
      })
      g.restore()
    }else if(c.style==='bars'){
      const sepB=c.upper.includes('^')?'^':(c.upper.includes('#')?'#':'')
      const [headerPart,restPart]=sepB?[c.upper.slice(0,c.upper.indexOf(sepB)),c.upper.slice(c.upper.indexOf(sepB)+1)]:['核心维度对比',c.upper]
      const allRows=(restPart||'').split('|').map(s=>s.trim()).filter(Boolean).slice(0,5)
      const visCount=Math.max(1,Math.min(allRows.length,effectiveReveal))
      const rows=allRows.slice(0,visCount)
      const hasProg=typeof c.revealCount==='number'&&c.revealCount>0
      const cardW=isFullPip?940:880
      const rowH=isFullPip?98:72
      const cardH=96+rows.length*rowH
      const anchorBottomOffset=isFullPip?cardH/2:Math.min(175,1395-anchorY)
      const topY=isFullPip?-cardH/2:(anchorBottomOffset-cardH)
      g.save()
      g.shadowColor='#000d';g.shadowBlur=9;g.shadowOffsetY=3
      drawFittedText(headerPart,0,topY+44,cardW-80,'900 '+(isFullPip?42:36)+'px '+fontStack('upper'),'#FFFFFF','center')
      rows.forEach((rawRow,i)=>{
        const [lbl,pctRaw,note]=rawRow.split(':')
        const pct=Math.max(12,Math.min(100,Number(pctRaw)||80))
        const ry=topY+104+i*rowH
        let barP=1
        if(hasProg&&c.stepJustRevealed&&stepReady&&i===visCount-1)barP=stepEase
        else if(!hasProg&&c.motion!=='still'&&!c.cardContinued)barP=Math.min(1,Math.max(0,(a-i*0.09)/0.34))
        drawFittedText((lbl||'').trim(),-cardW/2+34,ry,225,'800 '+(isFullPip?34:30)+'px '+fontStack('caption'),'#FFFFFF','left')
        const barX=-cardW/2+275,barW=415,barH=isFullPip?28:24
        roundRect(barX,ry-barH/2,barW,barH,12);g.fillStyle='rgba(255,255,255,0.13)';g.fill()
        const fillW=Math.max(24,barW*(pct/100)*barP)
        const grad=g.createLinearGradient(barX,0,barX+barW,0)
        grad.addColorStop(0,gold);grad.addColorStop(1,'#FFFFFF')
        roundRect(barX,ry-barH/2,fillW,barH,12);g.fillStyle=grad;g.fill()
        drawFittedText(note?note.trim():(pct+'%'),cardW/2-34,ry,160,'900 '+(isFullPip?32:28)+'px '+fontStack('upper'),gold,'right')
      })
      g.restore()
    }else if(c.style==='specs'){
      // FRAMELESS Floating Pill Chips (matching 曾老师深大!) OR Airy Frosted Key-Value List
      const sepS=c.upper.includes('^')?'^':(c.upper.includes('#')?'#':'')
      const [head,body]=sepS?[c.upper.slice(0,c.upper.indexOf(sepS)),c.upper.slice(c.upper.indexOf(sepS)+1)]:['',c.upper]
      const rawRows=(body||'').split('|').map(s=>s.trim()).filter(Boolean).slice(0,8)
      const parsedRows=rawRows.map((r,idx)=>{
        const starPrefix=r.startsWith('*')||r.startsWith('✦')
        const clean=r.replace(/^[*✦]\s*/,'')
        const colonIdx=clean.indexOf(':')
        const k=colonIdx>=0?clean.slice(0,colonIdx).trim():clean.trim()
        const val=colonIdx>=0?clean.slice(colonIdx+1).trim():''
        const isStar=starPrefix||val==='核心'||val==='重点'||val==='主角'||val==='也要'
        return {k,val,isStar,idx}
      })
      const isPillMatrix=parsedRows.length>=2&&parsedRows.every(r=>r.k.length<=9&&r.val.length<=4)
      const visCount=Math.max(1,Math.min(parsedRows.length,effectiveReveal))
      const rows=parsedRows.slice(0,visCount)
      const hasProg=typeof c.revealCount==='number'&&c.revealCount>0

      if(isPillMatrix){
        // FRAMELESS floating cream-gold & pure-white chips (NO dark enclosing rectangle box!)
        const maxRowW=920, pillH=64, gapX=18, gapY=16
        const pillFont='900 36px '+fontStack('upper')
        g.save();g.font=pillFont
        const placedLines=[]
        let curLine=[], curW=0
        rows.forEach((item,i)=>{
          const label=item.k
          const pw=Math.min(maxRowW,Math.max(120,g.measureText(label).width+52))
          if(curLine.length>0&&curW+gapX+pw>maxRowW){
            placedLines.push({items:curLine,totalW:curW})
            curLine=[];curW=0
          }
          curLine.push({label,pw,isStar:item.isStar,i})
          curW+=(curLine.length>1?gapX:0)+pw
        })
        if(curLine.length)placedLines.push({items:curLine,totalW:curW})
        g.restore()

        const totalH=placedLines.length*pillH+Math.max(0,placedLines.length-1)*gapY
        const startY=-totalH/2+(head?18:0)
        if(head){
          line(head,0,startY-46,36,'upper','#FFFFFF',null,'',860)
        }
        placedLines.forEach((ln,li)=>{
          let px=-ln.totalW/2
          const py=startY+li*(pillH+gapY)
          ln.items.forEach((pl)=>{
            let animP=1
            if(hasProg&&c.stepJustRevealed&&stepReady&&pl.i===visCount-1)animP=stepEase
            else if(!hasProg&&c.motion!=='still'&&!c.cardContinued)animP=Math.min(1,Math.max(0,(a-pl.i*0.07)/0.22))
            g.save()
            g.globalAlpha*=animP
            if(animP<1){
              g.translate(px+pl.pw/2,py+pillH/2)
              const sc=0.90+0.10*animP
              g.scale(sc,sc)
              g.translate(-(px+pl.pw/2),-(py+pillH/2))
            }
            roundRect(px,py,pl.pw,pillH,12)
            g.shadowColor='rgba(0,0,0,0.45)';g.shadowBlur=12;g.shadowOffsetY=4
            g.fillStyle=pl.isStar?'#FFFFFF':gold
            g.fill()
            g.shadowColor='transparent'
            if(pl.isStar){
              g.strokeStyle=gold;g.lineWidth=3;g.stroke()
            }
            drawFittedText(pl.label,px+pl.pw/2,py+pillH/2+1,pl.pw-24,pillFont,'#0F172A','center')
            g.restore()
            px+=pl.pw+gapX
          })
        })
      }else{
        // Airy lightweight translucent key-value rows (NO heavy yellow frame!)
        const cardW=isFullPip?940:880
        const rowH=isFullPip?108:80
        const gap=10
        const headerH=isFullPip?88:68
        const cardH=headerH+rows.length*rowH+Math.max(0,rows.length-1)*gap+20
        const anchorBottomOffset=isFullPip?cardH/2:Math.min(175,1395-anchorY)
        const topY=isFullPip?-cardH/2:(anchorBottomOffset-cardH)
        g.save()
      g.shadowColor='#000d';g.shadowBlur=9;g.shadowOffsetY=3
        drawFittedText(head,-cardW/2+30,topY+headerH/2,cardW-60,'900 '+(isFullPip?40:34)+'px '+fontStack('upper'),'#FFFFFF','left')
        rows.forEach((r,i)=>{
          const ry=topY+headerH+i*(rowH+gap)
          let rp=1
          if(hasProg&&c.stepJustRevealed&&stepReady&&i===visCount-1)rp=stepEase
          else if(!hasProg&&c.motion!=='still'&&!c.cardContinued)rp=Math.min(1,Math.max(0,(a-i*0.10)/0.24))
          g.save();g.globalAlpha*=rp;if(rp<1)g.translate((1-rp)*-24,0)
          roundRect(-cardW/2+22,ry,cardW-44,rowH,14)
          g.fillStyle='rgba(255,255,255,0.07)';g.fill()
          roundRect(-cardW/2+22,ry+12,6,rowH-24,3)
          g.fillStyle=gold;g.fill()
          if(r.val){
            drawFittedText(r.k,-cardW/2+44,ry+rowH*0.33,cardW-88,'900 '+(isFullPip?33:29)+'px '+fontStack('upper'),gold,'left')
            drawWrappedBlock(r.val,-cardW/2+44,ry+rowH*0.70,cardW-88,30,'600 '+(isFullPip?28:25)+'px '+fontStack('caption'),'#FFFFFF',2,'left')
          }else{
            drawWrappedBlock(r.k,-cardW/2+44,ry+rowH/2,cardW-88,34,'800 '+(isFullPip?34:30)+'px '+fontStack('upper'),'#FFFFFF',2,'left')
          }
          g.restore()
        })
        g.restore()
      }
    }else if(c.style==='summary'){
      // Restrained Full-Screen Summary + Rounded Gold PiP-Safe Layout (calm 3-color palette, ZERO truncation!)
      const sepU=c.upper.includes('^')?'^':(c.upper.includes('#')?'#':'')
      const [head,body]=sepU?[c.upper.slice(0,c.upper.indexOf(sepU)),c.upper.slice(c.upper.indexOf(sepU)+1)]:['核心结论总结',c.upper]
      const allPts=(body||'').split('|').map(s=>s.trim()).filter(Boolean).slice(0,5)
      const visCount=Math.max(1,Math.min(allPts.length,effectiveReveal))
      const pts=allPts.slice(0,visCount)
      const hasProg=typeof c.revealCount==='number'&&c.revealCount>0

      if(isFullPip){
        const leftX=-490
        const fullW=980
        const topY=458-anchorY
        g.save()
        roundRect(leftX,topY,300,48,24)
        g.fillStyle='rgba(243,223,135,0.28)';g.fill()
        g.strokeStyle='rgba(243,223,135,0.55)';g.lineWidth=1.8;g.stroke()
        drawFittedText('核心结论 · 建议收藏',leftX+150,topY+25,270,'900 26px '+fontStack('upper'),'#FFFFFF','center')

        drawFittedText(head,leftX,topY+106,fullW,'900 56px '+fontStack('upper'),'#FFFFFF','left')

        let curY=topY+172
        const pipCorner=c.pipCorner||'bottom-right'
        const availH=Math.max(460,1405-(anchorY+curY))
        const gap=20
        const cardH=Math.min(176,Math.max(122,Math.floor((availH-(allPts.length-1)*gap)/Math.max(1,allPts.length))))

        pts.forEach((rawPt,i)=>{
          const colonIdx=rawPt.search(/[:：]/)
          let ptTitle='', ptSub=''
          if(colonIdx>0&&colonIdx<=14){
            ptTitle=rawPt.slice(0,colonIdx).replace(/^[0-9①②③④⑤.\s]+/,'').trim()
            ptSub=rawPt.slice(colonIdx+1).trim()
          }else{
            ptTitle=rawPt.replace(/^[0-9①②③④⑤.\s]+/,'').trim()
          }
          const numTag=String(i+1).padStart(2,'0')
          const absBottom=anchorY+curY+cardH
          const absTop=anchorY+curY
          const overlapsBottomPip=pipCorner==='bottom-right'&&absBottom>=1120
          const overlapsTopPip=pipCorner==='top-right'&&absTop<=730
          const rowW=(overlapsBottomPip||overlapsTopPip)?686:fullW

          let rp=1
          if(hasProg&&c.stepJustRevealed&&stepReady&&i===visCount-1)rp=stepEase
          else if(!hasProg&&c.motion!=='still'&&!c.cardContinued)rp=Math.min(1,Math.max(0,(a-i*0.12)/0.24))

          g.save()
          g.globalAlpha*=rp
          if(rp<1)g.translate((1-rp)*-30,0)

          roundRect(leftX,curY,rowW,cardH,20)
          g.fillStyle='rgba(255,255,255,0.075)';g.fill()
          g.strokeStyle='rgba(255,255,255,0.12)';g.lineWidth=1.8;g.stroke()

          roundRect(leftX,curY+16,8,cardH-32,4)
          g.fillStyle=i===0?gold:'#FFFFFF';g.fill()

          const textX=leftX+34
          const textMaxW=rowW-60
          if(ptSub){
            drawFittedText(numTag+'  '+ptTitle,textX,curY+cardH*0.33,textMaxW,'900 38px '+fontStack('upper'),gold,'left')
            drawWrappedBlock(ptSub,textX,curY+cardH*0.70,textMaxW,38,'600 32px '+fontStack('caption'),'#FFFFFF',2,'left')
          }else{
            drawFittedText(numTag,textX,curY+cardH*0.28,80,'900 30px '+fontStack('upper'),gold,'left')
            drawWrappedBlock(ptTitle,textX,curY+cardH*0.64,textMaxW,42,'800 36px '+fontStack('caption'),'#FFFFFF',2,'left')
          }
          g.restore()
          curY+=cardH+gap
        })
        g.restore()
      }else{
        const cardW=880
        const rowH=80
        const gap=10
        const headerH=72
        const cardH=headerH+pts.length*rowH+Math.max(0,pts.length-1)*gap+20
        const anchorBottomOffset=Math.min(175,1395-anchorY)
        const topY=anchorBottomOffset-cardH
        g.save()
      g.shadowColor='#000d';g.shadowBlur=9;g.shadowOffsetY=3
        drawFittedText(head,-cardW/2+30,topY+headerH/2,cardW-60,'900 35px '+fontStack('upper'),'#FFFFFF','left')
        pts.forEach((rawPt,i)=>{
          const colonIdx=rawPt.search(/[:：]/)
          let ptTitle='', ptSub=''
          if(colonIdx>0&&colonIdx<=14){
            ptTitle=rawPt.slice(0,colonIdx).replace(/^[0-9①②③④⑤.\s]+/,'').trim()
            ptSub=rawPt.slice(colonIdx+1).trim()
          }else{
            ptTitle=rawPt.replace(/^[0-9①②③④⑤.\s]+/,'').trim()
          }
          const ry=topY+headerH+i*(rowH+gap)
          let rp=1
          if(hasProg&&c.stepJustRevealed&&stepReady&&i===visCount-1)rp=stepEase
          else if(!hasProg&&c.motion!=='still'&&!c.cardContinued)rp=Math.min(1,Math.max(0,(a-i*0.12)/0.24))
          g.save();g.globalAlpha*=rp;if(rp<1)g.translate((1-rp)*-24,0)
          roundRect(-cardW/2+22,ry,cardW-44,rowH,14)
          g.fillStyle='rgba(255,255,255,0.07)';g.fill()
          roundRect(-cardW/2+22,ry+12,6,rowH-24,3)
          g.fillStyle=gold;g.fill()
          const numTag=String(i+1).padStart(2,'0')
          if(ptSub){
            drawFittedText(numTag+' '+ptTitle,-cardW/2+44,ry+rowH*0.33,cardW-88,'900 30px '+fontStack('upper'),gold,'left')
            drawWrappedBlock(ptSub,-cardW/2+44,ry+rowH*0.70,cardW-88,28,'600 26px '+fontStack('caption'),'#FFFFFF',2,'left')
          }else{
            drawWrappedBlock(numTag+'  '+ptTitle,-cardW/2+44,ry+rowH/2,cardW-88,32,'800 30px '+fontStack('caption'),'#FFFFFF',2,'left')
          }
          g.restore()
        })
        g.restore()
      }
    }else if(c.style==='group'){
      // 曾老师同款: Horizontal progressive accumulating cream-gold chips (ZERO outer box! e.g. [腾讯] -> [腾讯][华为] -> [腾讯][华为][比亚迪])
      const allItems=c.upper.split('|').map(s=>s.trim()).filter(Boolean).slice(0,6)
      const visCount=Math.max(1,Math.min(allItems.length,effectiveReveal))
      const items=allItems.slice(0,visCount)
      const hasProg=typeof c.revealCount==='number'&&c.revealCount>0
      const maxRowW=920, pillH=64, gapX=18, gapY=16
      const pillFont='900 '+(items.length<=3?40:34)+'px '+fontStack('upper')
      g.save();g.font=pillFont
      const placedLines=[]
      let curLine=[], curW=0
      items.forEach((raw,i)=>{
        const isStar=raw.startsWith('*')||raw.startsWith('✦')
        const label=raw.replace(/^[*✦]\s*/,'').trim()
        const pw=Math.min(maxRowW,Math.max(124,g.measureText(label).width+52))
        if(curLine.length>0&&curW+gapX+pw>maxRowW){
          placedLines.push({items:curLine,totalW:curW})
          curLine=[];curW=0
        }
        curLine.push({label,pw,isStar,i})
        curW+=(curLine.length>1?gapX:0)+pw
      })
      if(curLine.length)placedLines.push({items:curLine,totalW:curW})
      g.restore()

      const totalH=placedLines.length*pillH+Math.max(0,placedLines.length-1)*gapY
      const startY=-totalH/2
      placedLines.forEach((ln,li)=>{
        let px=-ln.totalW/2
        const py=startY+li*(pillH+gapY)
        ln.items.forEach((pl)=>{
          let rp=1
          if(hasProg&&c.stepJustRevealed&&stepReady&&pl.i===visCount-1)rp=stepEase
          else if(!hasProg&&c.motion!=='still'&&!c.cardContinued)rp=Math.min(1,Math.max(0,(a-pl.i*0.10)/0.20))
          g.save()
          g.globalAlpha*=rp
          if(rp<1){
            g.translate(px+pl.pw/2,py+pillH/2)
            g.scale(0.9+0.1*rp,0.9+0.1*rp)
            g.translate(-(px+pl.pw/2),-(py+pillH/2))
          }
          roundRect(px,py,pl.pw,pillH,12)
          g.shadowColor='rgba(0,0,0,0.45)';g.shadowBlur=12;g.shadowOffsetY=4
          g.fillStyle=pl.isStar?'#FFFFFF':gold
          g.fill()
          g.shadowColor='transparent'
          drawFittedText(pl.label,px+pl.pw/2,py+pillH/2+1,pl.pw-24,pillFont,'#0F172A','center')
          g.restore()
          px+=pl.pw+gapX
        })
      })
    }else if(c.style==='school'){
      // 曾老师深大同款: Frameless Circular Crest + Pale-Gold School Name + Crisp Pure-White Data Chips ("北京科技大学^620分|保研率 40%")
      const [rawSchool,rawTags]=c.upper.includes('^')?c.upper.split('^'):[c.upper,'']
      const schoolName=(rawSchool||'').trim()
      const tags=(rawTags||'').split('|').map(s=>s.trim()).filter(Boolean).slice(0,2)
      const sLogo=logos.get(schoolName)||logo
      if(sLogo){
        drawCrest(sLogo,-235,0,104)
        if(tags.length){
          drawFittedText(schoolName,-96,tags.length===2?-56:-34,570,'900 50px '+fontStack('school'),gold,'left')
          tags.forEach((tg,ti)=>{
            const tf='900 38px '+fontStack('upper')
            g.save();g.font=tf
            const tw=Math.min(540,Math.max(140,g.measureText(tg).width+44))
            const ty=(tags.length===2?-4:12)+ti*66
            roundRect(-96,ty,tw,54,10)
            g.shadowColor='rgba(0,0,0,0.42)';g.shadowBlur=10;g.shadowOffsetY=4
            g.fillStyle='#FFFFFF';g.fill()
            g.shadowColor='transparent'
            drawFittedText(tg,-96+tw/2,ty+28,tw-20,tf,'#0F172A','center')
            g.restore()
          })
        }else{
          line(schoolName,145,0,Math.min(c.us,62),'school',gold,null,'',596)
        }
      }else{
        line(schoolName,0,tags.length?-34:0,Math.min(c.us,62),'school',gold,null,'',820)
        if(tags.length){
          const joined=tags.join('  ·  ')
          line(joined,0,34,40,'upper','#0F172A','#FFFFFF','',760)
        }
      }
    }else if(c.style==='pair'){
      const [l,r]=c.upper.split('|')
      const lLogo=logos.get(l), rLogo=logos.get(r)
      const secondDelay=(c.second!==undefined)?Math.max(0.08,c.second-(c.delay||0)):0.24
      if(lLogo)drawCrest(lLogo,-240,-68,78)
      line(l,-240,lLogo?44:0,Math.min(c.us,48),'school',lLogo?'#FFFFFF':color,null,'',395)
      if(a>=secondDelay||c.motion==='still'||c.cardContinued){
        const p2=(c.motion==='still'||c.cardContinued)?1:Math.min(1,Math.max(0,(a-secondDelay)/.18))
        g.save();g.globalAlpha*=p2
        if(rLogo)drawCrest(rLogo,240,-68,78)
        line(r,240,rLogo?44:0,Math.min(c.us,48),'school',rLogo?'#FFFFFF':color,null,'',395)
        g.restore()
      }
    }else line(c.upper.replace(/\^/g,' · '),0,0,c.us,c.style==='school'?'school':'upper',color,bg)
    g.restore()
  }
  if(c.caption&&!solo&&(!light||c.upper)){
    let captionY=c.y
    if(hasVideoPip&&d&&d.videoPip){
      const pipTop=Math.round(d.videoPip.y*1920)
      const pipBot=pipTop+Math.round(d.videoPip.h*1920)
      if(captionY>=pipTop-42&&captionY<=pipBot+42){
        captionY=Math.min(1685,pipBot+56)
      }
    }
    g.save()
    g.globalAlpha*=ease((c.end-t)/.18)
    line(c.caption,c.x,captionY,c.size,'caption','white',null,c.highlight)
    g.restore()
  }
}
window.exportsAt=function(t){
  draw(t);return cv.toDataURL('image/png').split(',')[1]
}
async function init(){
  d=await (await fetch('project.json')).json()
  for(let [k,f] of Object.entries(d.fonts||{})){
    try{let ff=new FontFace(k,'url('+f+')');document.fonts.add(await ff.load())}catch(e){}
  }
  for(let [k,f] of Object.entries(d.logos||{})){
    try{let im=new Image();im.src=f;await im.decode();logos.set(k,im)}catch(e){}
  }
  if($('bar'))$('bar').max=d.duration
  function tick(){let t=v&&v.ended?d.duration:(v?v.currentTime:0);draw(t);if($('bar'))$('bar').value=t;if($('clock'))$('clock').textContent=t.toFixed(2)+' s'}
  if(v)v.onseeked=v.onended=tick
  function loop(){if(v&&!v.paused)tick();requestAnimationFrame(loop)}
  tick();if(!location.search)loop()
  window.ready=true
}
init().catch(e=>{if($('msg'))$('msg').textContent=String(e);console.error(e)})
