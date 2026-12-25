window.createTextSafeZone=(find,applyBounds)=>{
  const dimensions={x:1080,y:1920};
  // The outer white frame in the user's Jianying screenshot is inset 5% per edge.
  const defaults={top:96,right:54,bottom:96,left:54};
  const axes={top:"y",right:"x",bottom:"y",left:"x"};
  const opposite={top:"bottom",right:"left",bottom:"top",left:"right"};
  const storageKey="fangge-text-outer-safe-margins";
  const visibilityKey="fangge-douyin-safe-zone";
  const overlay=find("douyin-safe-zone");
  const panel=find("safe-zone-note");
  const status=find("safe-zone-status");
  const toggle=find("safe-zone-toggle");
  const options=find("safe-zone-options");
  const form=find("safe-zone-form");
  const fields=[...form.querySelectorAll("[data-zone-margin]")];
  const handles=[...overlay.querySelectorAll("[data-zone-edge]")];
  const sides=Object.keys(defaults);
  let margins={...defaults},configured=false,visible=false,drag=null;

  function valid(next){
    return next&&sides.every(side=>Number.isInteger(next[side])&&next[side]>=0)
      &&next.left+next.right<dimensions.x&&next.top+next.bottom<dimensions.y;
  }
  try{
    const saved=JSON.parse(localStorage.getItem(storageKey));
    if(valid(saved)){margins=saved;configured=true;}
    visible=sessionStorage.getItem(visibilityKey)==="on";
  }catch{}

  function applyToEditor(){
    applyBounds(visible?{
      left:margins.left,top:margins.top,right:dimensions.x-margins.right,bottom:dimensions.y-margins.bottom
    }:null);
  }
  function draw(layout){
    for(const side of sides)overlay.style.setProperty("--safe-"+side,layout[side]*100/dimensions[axes[side]]+"%");
  }
  function syncFields(layout){
    for(const field of fields)field.value=layout[field.dataset.zoneMargin];
  }
  function present(){
    toggle.setAttribute("aria-pressed",String(visible));
    overlay.hidden=!visible;
    panel.hidden=!visible;
    status.textContent=configured?"已应用校准边界，框外限制放字。":"剪映外框。上下各留 96 px，左右各留 54 px，框外限制放字。";
    draw(margins);
    syncFields(margins);
    applyToEditor();
  }
  function save(layout){
    if(!valid(layout)){
      status.textContent="四边应为非负整像素，上下和左右各需留出文字区域。";
      return;
    }
    margins={...layout};
    configured=true;
    try{localStorage.setItem(storageKey,JSON.stringify(margins));}catch{}
    present();
  }

  toggle.addEventListener("click",()=>{
    visible=!visible;
    try{sessionStorage.setItem(visibilityKey,visible?"on":"off");}catch{}
    present();
  });
  options.addEventListener("toggle",()=>{
    for(const handle of handles)handle.hidden=!options.open;
  });
  form.addEventListener("submit",event=>{
    event.preventDefault();
    save(Object.fromEntries(fields.map(field=>[field.dataset.zoneMargin,field.valueAsNumber])));
  });
  find("safe-zone-reset").addEventListener("click",()=>{
    margins={...defaults};
    configured=false;
    try{localStorage.removeItem(storageKey);}catch{}
    present();
  });

  for(const handle of handles){
    const side=handle.dataset.zoneEdge;
    const axis=axes[side];
    handle.addEventListener("pointerdown",event=>{
      if(event.button!==0)return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      drag={id:event.pointerId,layout:{...margins},moved:false};
    });
    handle.addEventListener("pointermove",event=>{
      if(drag?.id!==event.pointerId)return;
      const box=overlay.getBoundingClientRect();
      const coordinate=axis==="x"?(event.clientX-box.left)/box.width:(event.clientY-box.top)/box.height;
      const measure=(side==="right"||side==="bottom"?1-coordinate:coordinate)*dimensions[axis];
      const limit=dimensions[axis]-margins[opposite[side]]-1;
      const inset=Math.max(0,Math.min(limit,Math.round(measure)));
      if(inset===drag.layout[side])return;
      drag.layout[side]=inset;
      drag.moved=true;
      draw(drag.layout);
      syncFields(drag.layout);
    });
    handle.addEventListener("pointerup",event=>{
      if(drag?.id!==event.pointerId)return;
      const {layout,moved}=drag;
      drag=null;
      if(moved)save(layout);
    });
    for(const type of ["pointercancel","lostpointercapture"]){
      handle.addEventListener(type,event=>{
        if(drag?.id!==event.pointerId)return;
        drag=null;
        present();
      });
    }
  }
  present();
  return {applyToEditor};
};
