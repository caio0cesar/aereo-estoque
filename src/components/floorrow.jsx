import React, { useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import StackColumn from "./stackcolumn.jsx";

// Registro de todos os andares montados: permite que o dedo que segura a caixa
// enxergue e solte em QUALQUER andar, não só no andar de origem.
const FLOORS=new Map();

// Primeiro ancestral com scroll vertical (null = a própria janela)
function scrollParent(el){
  let p=el&&el.parentElement;
  while(p&&p!==document.body){
    const s=getComputedStyle(p);
    if(/(auto|scroll)/.test(s.overflowY)&&p.scrollHeight>p.clientHeight+2)return p;
    p=p.parentElement;
  }
  return null;
}

export default function FloorRow({floor,mascot,products,onClickBox,onUpdateFloor,dragRef,draggingId,setDraggingId,canMove,onFixSlot,onPokeBox,profile,onReturnPoke,heldPoke,onPlaceHeldPoke}){
  const MAX_SLOTS=10, SLOT_W=124, SLOT_H=100, GAP=8, CARD_H=90, PEEK=32;

  function buildSlots(boxes){
    const slots=Array(MAX_SLOTS).fill(null);
    const stacks={}, order=[], seen={};
    boxes.forEach(b=>{const key=b.stackId||b.id;if(!seen[key]){seen[key]=true;order.push(key);}if(!stacks[key])stacks[key]=[];stacks[key].push(b);});
    const groups=order.map(key=>stacks[key].sort((a,b)=>(a.stackOrder||0)-(b.stackOrder||0)));
    groups.sort((a,b)=>{
      const ai=a[0].slotIndex!=null?a[0].slotIndex:999, bi=b[0].slotIndex!=null?b[0].slotIndex:999;
      if(ai!==bi)return ai-bi;
      return String(a[0].id).localeCompare(String(b[0].id));
    });
    const corrections=[];
    groups.forEach((group,idx)=>{
      let slotIdx=group[0].slotIndex!=null?group[0].slotIndex:idx;
      if(slotIdx>=MAX_SLOTS)slotIdx=MAX_SLOTS-1;
      if(slots[slotIdx]!==null){
        while(slotIdx<MAX_SLOTS&&slots[slotIdx]!==null)slotIdx++;
        if(slotIdx<MAX_SLOTS) corrections.push({box:group[0],newSlot:slotIdx});
      }
      if(slotIdx<MAX_SLOTS)slots[slotIdx]=group;
    });
    if(corrections.length>0&&onFixSlot){
      corrections.forEach(c=>onFixSlot(c.box,c.newSlot));
    }
    return slots;
  }

  const slots=buildSlots(floor.boxes);
  const fid=String(floor.id);
  const [dragOverSlot,setDragOverSlot]=useState(-1);
  const [preview,setPreview]=useState(null);      // {slot,gv} neste andar enquanto alguém arrasta por cima
  const [ghostBox,setGhostBox]=useState(null);
  const scrollRef=useRef(null);
  const slotsRef=useRef(slots);
  const previewRef=useRef(null);                  // alvo atual do arraste que ESTE andar iniciou: {floorId,slot,gv}
  const ptrs=useRef(new Map());                   // pointerId -> registro do dedo
  const ghostRef=useRef(null);
  const ghostPos=useRef({x:0,y:0});
  const ghostCur=useRef({x:0,y:0});
  const ghostAnim=useRef(null);
  const ghostOff=useRef({x:58,y:45});          // ponto exato do dedo dentro do cartão
  const ghostScale=useRef({cur:0.86,target:0.72});
  const ghostTilt=useRef({cur:0,target:0});
  const settleAnim=useRef(null);
  const lastDragXY=useRef({x:0,y:0});
  const prevSlotMap=useRef(null);
  const [,setScrollTick]=useState(0);
  const flingRef=useRef(null);
  const vScrollRef=useRef(null);
  const lastGesture=useRef(0);
  slotsRef.current=slots;

  // ---------- helpers ----------
  function lockScroll(on){if(scrollRef.current)scrollRef.current.style.touchAction=on?"none":"pan-x pan-y";}
  function lockAll(on){FLOORS.forEach(r=>r.lock(on));}
  function samePrev(a,b){return(!a&&!b)||(!!a&&!!b&&!!a.poke===!!b.poke&&a.floorId===b.floorId&&a.slot===b.slot&&a.gv===b.gv&&(a.insert==null?null:a.insert)===(b.insert==null?null:b.insert));}
  // Mostra/limpa o espaço de inserção no andar certo
    function applyPreview(t){
    const old=previewRef.current;
    if(old&&!old.poke&&(!t||old.floorId!==t.floorId)){const r=FLOORS.get(old.floorId);if(r)r.setPreview(null);}
    if(t&&!t.poke){const r=FLOORS.get(t.floorId);if(r)r.setPreview({slot:t.slot,gv:t.gv,insert:t.insert==null?null:t.insert});}
    if(!!(t&&t.poke)!==!!(old&&old.poke))setPokeHover(!!(t&&t.poke));
    previewRef.current=t;
  }
  function setPokeHover(on){
    const el=document.querySelector("[data-poke-icon]");
    if(!el)return;
    el.style.transform=on?"scale(2.2)":"scale(1)";
    el.style.background=on?"rgba(255,209,102,0.4)":"rgba(255,209,102,0.15)";
  }
  function paintGhost(){
    const g=ghostRef.current;if(!g)return;
    const c=ghostCur.current,o=ghostOff.current;
    g.style.left=(c.x-o.x)+"px";g.style.top=(c.y-o.y)+"px";
    g.style.transformOrigin=o.x+"px "+o.y+"px";
    g.style.transform="rotate("+ghostTilt.current.cur+"deg) scale("+ghostScale.current.cur+")";
  }
  function placeGhost(x,y,dx){
    ghostPos.current={x,y};lastDragXY.current={x,y};
    if(dx!=null)ghostTilt.current.target=Math.max(-5,Math.min(5,dx*0.35));
    if(ghostAnim.current||settleAnim.current)return;
    const step=()=>{
      const c=ghostCur.current,t=ghostPos.current;
      c.x+=(t.x-c.x)*0.5;c.y+=(t.y-c.y)*0.5;
      if(Math.abs(t.x-c.x)<0.5&&Math.abs(t.y-c.y)<0.5){c.x=t.x;c.y=t.y;}
      ghostScale.current.cur+=(ghostScale.current.target-ghostScale.current.cur)*0.28;
      ghostTilt.current.target*=0.82;
      ghostTilt.current.cur+=(ghostTilt.current.target-ghostTilt.current.cur)*0.18;
      paintGhost();
      const busy=c.x!==t.x||c.y!==t.y||Math.abs(ghostScale.current.target-ghostScale.current.cur)>0.005||Math.abs(ghostTilt.current.cur)>0.05;
      ghostAnim.current=busy?requestAnimationFrame(step):null;
    };
    ghostAnim.current=requestAnimationFrame(step);
  }
  // Pouso/volta do clone igual à prévia: voa 0,45s voltando ao tamanho cheio,
  // a caixa pousada reaparece aos 320ms e o clone some com fade no fim.
  function settleGhost(destX,destY,done){
    if(ghostAnim.current){cancelAnimationFrame(ghostAnim.current);ghostAnim.current=null;}
    const from={...ghostCur.current},fromScale=ghostScale.current.cur,fromTilt=ghostTilt.current.cur;
    const t0=performance.now(),DUR=450;
    let shown=false;
    const step=(now)=>{
      const k=Math.min(1,(now-t0)/DUR),e=1-Math.pow(1-k,3);
      ghostCur.current={x:from.x+(destX-from.x)*e,y:from.y+(destY-from.y)*e};
      ghostScale.current.cur=fromScale+(1-fromScale)*e;
      ghostTilt.current.cur=fromTilt*(1-e);
      paintGhost();
      const g=ghostRef.current;
      if(g&&now-t0>290)g.style.opacity=String(Math.max(0,1-(now-t0-290)/160));
      if(!shown&&now-t0>=320){shown=true;setDraggingId(null);}
      if(k<1){settleAnim.current=requestAnimationFrame(step);}
      else{settleAnim.current=null;setDraggingId(null);setGhostBox(null);dragRef.current=null;if(done)done();}
    };
    settleAnim.current=requestAnimationFrame(step);
  }
  function snapGhost(x,y){ghostPos.current={x,y};ghostCur.current={x,y};lastDragXY.current={x,y};if(ghostAnim.current){cancelAnimationFrame(ghostAnim.current);ghostAnim.current=null;}}
  function cancelFling(){if(flingRef.current){cancelAnimationFrame(flingRef.current);flingRef.current=null;}}
  function startFling(v){
    cancelFling();
    let last=performance.now();
    function step(now){
      const el=scrollRef.current;
      if(!el){flingRef.current=null;return;}
      const dt=Math.min(32,now-last);last=now;
      el.scrollLeft+=v*dt;v*=Math.pow(0.95,dt/16);
      if(Math.abs(v)<0.02){flingRef.current=null;return;}
      flingRef.current=requestAnimationFrame(step);
    }
    flingRef.current=requestAnimationFrame(step);
  }

  // Plano para inserir uma caixa sozinha entre duas pilhas ocupadas (antes do
  // slot `ins`), deslocando as pilhas vizinhas até um slot vazio. A caixa
  // arrastada, se estiver sozinha neste andar, libera o slot de origem.
  // Um espaço vazio que já existe ENTRE caixas é respeitado: prefere deslocar
  // até um vazio fora do conjunto (antes da primeira ou depois da última
  // pilha), o que só empurra o vazio junto, sem fechar/aglomerar as caixas.
  // Só usa um vazio do meio se não houver vazio fora do conjunto.
  function planInsert(slotsArr,ins,draggedId){
    const occ=slotsArr.map(g=>!!g&&!(g.length===1&&g[0].id===draggedId));
    if(ins<MAX_SLOTS&&!occ[ins])return{at:ins,final:ins,empty:ins,dir:0};
    const right=[],left=[];
    for(let e=ins;e<MAX_SLOTS;e++)if(!occ[e])right.push(e);
    for(let e=ins-1;e>=0;e--)if(!occ[e])left.push(e);
    const extR=right.find(e=>!occ.slice(e+1).some(Boolean));
    const extL=left.find(e=>!occ.slice(0,e).some(Boolean));
    if(extR!=null&&(extL==null||extR-ins<=ins-1-extL))return{at:ins,final:ins,empty:extR,dir:1};
    if(extL!=null)return{at:ins,final:ins-1,empty:extL,dir:-1};
    if(right.length&&( !left.length||right[0]-ins<=ins-1-left[0]))return{at:ins,final:ins,empty:right[0],dir:1};
    if(left.length)return{at:ins,final:ins-1,empty:left[0],dir:-1};
    return null;
  }

  // Descobre em qual andar/slot o dedo está e em qual posição da pilha inserir.
  // gv = posição visual (0 = topo/atrás, n = embaixo/na frente), calculada sem contar o espaço de preview
  // para o resultado não "tremer" quando o espaço se abre.
  // Perto da borda entre dois slots, a barra de inserir no meio só aparece
  // quando tem pilha ocupada dos DOIS lados da fresta. Se um dos lados é
  // espaço vazio, o destino é esse slot vazio, só contornado, sem barra e
  // sem frase. No centro do slot o alvo é a pilha (gv) ou o slot vazio.
  // A conta usa a geometria sem transform, para o deslocamento do preview
  // não mudar o alvo debaixo do dedo.
    function targetAt(x,y){
    const el=document.elementFromPoint(x,y);
    const pokeEl=el&&el.closest?el.closest("[data-poke-icon]"):null;
    if(pokeEl)return{poke:true};
    const host=el&&el.closest?el.closest("[data-floorid]"):null;
    if(!host)return null;
    const floorId=host.getAttribute("data-floorid");
    const reg=FLOORS.get(floorId);
    if(!reg)return null;
    const dr=dragRef.current;
    const hb=host.getBoundingClientRect();
    const contentX=x-hb.left+host.scrollLeft-4;
    const step=SLOT_W+GAP;
    let slot=Math.floor(contentX/step);
    const offset=contentX-slot*step;
    const ownFloor=dr&&String(dr.fromFloorId)===floorId;
    const slotsArr=reg.getSlots();
    // Ocupado de verdade: o slot de origem de uma caixa sozinha conta como
    // vazio, porque ela saiu da pilha e está no dedo.
    const occAt=i=>{
      if(i<0||i>=MAX_SLOTS)return false;
      const g=slotsArr[i];
      return!!g&&!(g.length===1&&dr&&g[0].id===dr.box.id);
    };
    const ownOrigin=i=>ownFloor&&dr.fromLen===1&&i===dr.fromSlot;
    // Faixa central de 60% do slot é a pilha, as bordas são a fresta.
    // Não vale para caixa segurada do Poké: o Poké fica como está.
    if(dr&&!dr.heldFromPoke&&(offset<25||offset>SLOT_W-25)){
      const ins=Math.max(0,Math.min(MAX_SLOTS,offset<25?slot:slot+1));
      if(occAt(ins-1)&&occAt(ins)){
        // Caixa dos dois lados: barra fina de inserir no meio, como aprovado
        const plan=reg.planInsert(ins,dr.box.id);
        if(plan)return{floorId,slot:plan.final,gv:null,insert:ins};
      }else{
        // Um dos lados vazio: destino é o quadradinho vazio contornado,
        // sem barra. Prefere o slot embaixo do dedo, se ele for o vazio;
        // o slot de origem sozinho não é destino (já está ali).
        const fingerSlot=Math.max(0,Math.min(MAX_SLOTS-1,slot));
        const candidates=[fingerSlot,ins,ins-1];
        const emptySlot=candidates.find(i=>i>=0&&i<MAX_SLOTS&&!occAt(i)&&!ownOrigin(i)&&(i===ins||i===ins-1));
        if(emptySlot!=null)return{floorId,slot:emptySlot,gv:0};
        // Sem vazio ao lado (borda do andar junto de uma pilha): cai para a pilha
      }
    }
    slot=Math.max(0,Math.min(MAX_SLOTS-1,slot));
    const group=slotsArr[slot];
    const n=group?group.filter(b=>!(dr&&dr.box&&b.id===dr.box.id)).length:0;
    if(n===0){
      // Slot vazio: só o quadradinho contornado para soltar ali, sem barra
      // e sem frase. Soltar no próprio slot de origem não mostra indicador.
      if(dr&&!dr.heldFromPoke&&ownOrigin(slot))return null;
      return{floorId,slot,gv:0};
    }
    const slotEl=host.querySelector('[data-slotidx="'+slot+'"]');
    const rel=slotEl?y-slotEl.getBoundingClientRect().top:0;
    let gv;
    if(rel<=0)gv=0;
    else{
      const r=Math.floor(rel/PEEK);
      // 30px de cima do cartão da frente = logo atrás da frente; abaixo = frente
      gv=r<n-1?r:((rel-(n-1)*PEEK)<30?n-1:n);
    }
    // Soltar onde já está na própria pilha não mostra indicador
    if(ownFloor&&slot===dr.fromSlot){
      const ownVisual=dr.fromLen-1-dr.fromK;
      if(gv===ownVisual||gv===ownVisual+1)return null;
    }
    return{floorId,slot,gv};
  }
  function updateTarget(x,y){
    const t=targetAt(x,y);
    if(!samePrev(t,previewRef.current))applyPreview(t);
  }

  function startDrag(rec){
    rec.t=null;
    if(dragRef.current||!ptrs.current.has(rec.id))return;
    const box=floor.boxes.find(b=>String(b.id)===String(rec.boxId));
    if(!box)return;
    const oi=slots.findIndex(g=>g&&g.some(b=>b.id===box.id));
    const grp=oi>=0?slots[oi]:[box], k=Math.max(0,grp.findIndex(b=>b.id===box.id));
    dragRef.current={box,fromFloorId:floor.id,pointerId:rec.id,touch:true,fromSlot:oi,fromK:k,fromLen:grp.length,originRect:rec.rect||null};
    setDraggingId(box.id);
    lockAll(true);                                      // novos toques (2º dedo) ficam sob controle do JS em qualquer andar
    try{scrollRef.current.setPointerCapture(rec.id);}catch(_){}
    if(navigator.vibrate)navigator.vibrate(15);
    vScrollRef.current=scrollParent(scrollRef.current);
    if(rec.rect)ghostOff.current={x:Math.max(0,Math.min(116,rec.cx-rec.rect.left)),y:Math.max(0,Math.min(90,rec.cy-rec.rect.top))};
    else ghostOff.current={x:58,y:45};
    ghostScale.current={cur:0.86,target:0.72};
    ghostTilt.current={cur:0,target:0};
    snapGhost(rec.cx,rec.cy);
    setGhostBox(box);
    placeGhost(rec.cx,rec.cy);
    // Ao pegar, nenhum indicador e nenhuma outra caixa se mexe, igual à prévia.
    applyPreview(null);
  }

  function startHeldDrag(rec){
    if(dragRef.current||!heldPoke)return;
    dragRef.current={box:heldPoke.box,fromFloorId:heldPoke.fromFloorId,pointerId:rec.id,touch:true,heldFromPoke:true};
    setDraggingId(heldPoke.box.id);
    lockAll(true);
    try{scrollRef.current.setPointerCapture(rec.id);}catch(_){}
    if(navigator.vibrate)navigator.vibrate(15);
    vScrollRef.current=scrollParent(scrollRef.current);
    ghostOff.current={x:58,y:45};
    ghostScale.current={cur:0.72,target:0.72};
    ghostTilt.current={cur:0,target:0};
    snapGhost(rec.cx,rec.cy);
    setGhostBox(heldPoke.box);
  }
  
  // ---------- eventos de ponteiro (toque/caneta). Mouse continua no drag nativo do HTML5 ----------
  function onPointerDown(e){
    if(e.pointerType==="mouse")return;
    cancelFling();
    const dr=dragRef.current, dragging=!!(dr&&dr.touch);
    const boxEl=e.target.closest?e.target.closest("[data-boxid]"):null;
    const onBox=!!(boxEl&&canMove);
    const rec={id:e.pointerId,x:e.clientX,y:e.clientY,lx:e.clientX,ly:e.clientY,cx:e.clientX,cy:e.clientY,
      boxId:boxEl?boxEl.getAttribute("data-boxid"):null,manual:onBox||dragging,pan:false,t:null,v:0,lt:e.timeStamp,
      rect:boxEl?boxEl.getBoundingClientRect():null,pressEl:onBox&&!dragging?boxEl:null};
    if(rec.pressEl)rec.pressEl.style.transform="scale(0.96)";
    if(!dragging)ptrs.current.forEach(o=>{if(o.t){clearTimeout(o.t);o.t=null;}});
    ptrs.current.set(e.pointerId,rec);
    if(heldPoke&&!dragging){
      startHeldDrag(rec);
    }else if(dragging){
      try{scrollRef.current.setPointerCapture(e.pointerId);}catch(_){}
    }else if(onBox&&ptrs.current.size===1){
      rec.t=setTimeout(()=>{if(rec.pressEl)rec.pressEl.style.transform="";startDrag(rec);},230);
    }
  }

  function onPointerMove(e){
    const r=ptrs.current.get(e.pointerId);
    if(!r)return;
    const dx=e.clientX-r.lx, dy=e.clientY-r.ly;
    r.lx=e.clientX;r.ly=e.clientY;r.cx=e.clientX;r.cy=e.clientY;
    const dr=dragRef.current, dragging=!!(dr&&dr.touch);
    if(dragging&&dr.pointerId===e.pointerId){       // dedo que segura a caixa
      placeGhost(e.clientX,e.clientY,dx);
      updateTarget(e.clientX,e.clientY);
      return;
    }
    if(!r.pan&&(Math.abs(e.clientX-r.x)>12||Math.abs(e.clientY-r.y)>12)){
      r.pan=true;
      if(r.pressEl){r.pressEl.style.transform="";r.pressEl=null;}
      if(r.t){clearTimeout(r.t);r.t=null;}
    }
    if(!r.manual)return;
    if(r.pan||dragging){                             
      r.pan=true;
      if(scrollRef.current)scrollRef.current.scrollLeft-=dx;
      if(!r.vsp)r.vsp=scrollParent(scrollRef.current)||document.scrollingElement||document.documentElement;
      r.vsp.scrollTop-=dy;
      // Rolando com o outro dedo, o alvo embaixo do dedo que segura se atualiza
      if(dragging)updateTarget(lastDragXY.current.x,lastDragXY.current.y);
      const dt=Math.max(1,e.timeStamp-r.lt);
      r.v=0.7*r.v+0.3*(-dx/dt);
    }
    r.lt=e.timeStamp;
  }

  function onPointerEnd(e){
    const r=ptrs.current.get(e.pointerId);
    if(!r)return;
    if(r.pressEl){r.pressEl.style.transform="";r.pressEl=null;}
    if(r.t)clearTimeout(r.t);
    ptrs.current.delete(e.pointerId);
    const dr=dragRef.current;
    if(dr&&dr.touch&&dr.pointerId===e.pointerId){
      lastGesture.current=Date.now();
      lockAll(false);
      const p=previewRef.current;
      applyPreview(null);
      if(dr.heldFromPoke){
        setGhostBox(null);setDraggingId(null);
        if(e.type==="pointerup"&&p&&!p.poke&&onPlaceHeldPoke)onPlaceHeldPoke(p.floorId,p.slot,p.gv);
        dragRef.current=null;
        return;
      }
      if(e.type==="pointerup"&&p&&p.poke&&onPokeBox){
        setGhostBox(null);setDraggingId(null);
        onPokeBox(dr.box,dr.fromFloorId);
        dragRef.current=null;
        return;
      }
      const reg=p&&!p.poke?FLOORS.get(p.floorId):null;
      const targetGroup=reg&&p.insert==null?reg.getSlots()[p.slot]:null;
      const targetOthers=targetGroup?targetGroup.filter(b=>b.id!==dr.box.id).length:0;
      const willDrop=e.type==="pointerup"&&p&&!p.poke&&reg&&targetOthers<10;
      // Destino do pouso do clone, calculado antes de soltar (geometria atual)
      let dest=null;
      if(willDrop){
        const host=document.querySelector('[data-floorid="'+p.floorId+'"]');
        const slotEl=host?host.querySelector('[data-slotidx="'+p.slot+'"]'):null;
        if(slotEl){
          const sr=slotEl.getBoundingClientRect();
          const topOff=p.insert!=null?0:(p.gv||0)*PEEK;
          dest={x:sr.left+ghostOff.current.x,y:sr.top+topOff+ghostOff.current.y};
        }
      }
      if(e.type==="pointerup"&&p&&!p.poke&&reg&&targetOthers>=10)alert("Máximo de 10 caixas por pilha!");
      if(willDrop)reg.drop(p.slot,p.gv,p.insert);   // solta no andar de destino (pode ser outro andar)
      if(!dest){
        const originSlotEl=scrollRef.current?scrollRef.current.querySelector('[data-slotidx="'+dr.fromSlot+'"]'):null;
        if(originSlotEl){
          const sr=originSlotEl.getBoundingClientRect();
          dest={x:sr.left+ghostOff.current.x,y:sr.top+(dr.fromLen-1-dr.fromK)*PEEK+ghostOff.current.y};
        }else if(dr.originRect)dest={x:dr.originRect.left+ghostOff.current.x,y:dr.originRect.top+ghostOff.current.y};
      }
      if(dest){
        // Clone pousa/volta em 0,45s; até lá nenhum novo arraste começa
        dragRef.current={touch:true,pointerId:-1,settling:true,box:dr.box};
        settleGhost(dest.x,dest.y);
      }else{
        setGhostBox(null);setDraggingId(null);dragRef.current=null;
      }
      return;
    }
    if(r.pan){
      lastGesture.current=Date.now();
      if(e.type==="pointerup"&&r.manual&&!(dr&&dr.touch)&&Math.abs(r.v)>0.15&&e.timeStamp-r.lt<80){
        startFling(Math.max(-3,Math.min(3,r.v)));
      }
    }
  }

  // ---------- soltar ----------
  // gv: posição visual (0 = topo/atrás ... n = embaixo/na frente). Sem gv (mouse): entra atrás, como antes.
  function dropOnSlot(slotIdx,gv,insert){
    const dr=dragRef.current; if(!dr)return;
    dragRef.current=null; setDragOverSlot(-1); setPreview(null);
    const draggedBox=dr.box;
    if(insert!=null){
      // Inserir sozinha entre pilhas, deslocando as vizinhas até o slot vazio
      const plan=planInsert(slots,insert,draggedBox.id);
      if(plan){
        const shiftOf={};
        if(plan.dir===1)for(let i=plan.at;i<plan.empty;i++)if(slots[i])slots[i].forEach(b=>{shiftOf[b.id]=i+1;});
        if(plan.dir===-1)for(let i=plan.empty+1;i<plan.at;i++)if(slots[i])slots[i].forEach(b=>{shiftOf[b.id]=i-1;});
        const newBox={...draggedBox,stackId:null,stackOrder:0,slotIndex:plan.final};
        const newBoxes=floor.boxes.filter(b=>b.id!==draggedBox.id)
          .map(b=>shiftOf[b.id]!=null?{...b,slotIndex:shiftOf[b.id]}:b);
        newBoxes.push(newBox);
        onUpdateFloor(floor.id,newBoxes,dr.fromFloorId,draggedBox.id,newBox);
        return;
      }
    }
    const inSlot=slots[slotIdx];
    const others=inSlot?inSlot.filter(b=>b.id!==draggedBox.id):[];   // já em ordem crescente de stackOrder
    if(others.length>0){
      if(others.length>=10){alert("Máximo de 10 caixas por pilha!");return;}
      const n=others.length;
      const k=gv==null?n:Math.max(0,Math.min(n,n-gv));               // índice crescente onde a caixa entra
      const stackId=others[others.length-1].stackId||(draggedBox.id+"_stk");
      const orderOf={};
      others.forEach((b,idx)=>{orderOf[b.id]=idx<k?idx:idx+1;});
      const newBox={...draggedBox,stackId,stackOrder:k,slotIndex:slotIdx};
      let newBoxes=floor.boxes.filter(b=>b.id!==draggedBox.id)
        .map(b=>orderOf[b.id]!=null?{...b,stackId,stackOrder:orderOf[b.id],slotIndex:slotIdx}:b);
      newBoxes.push(newBox);
      onUpdateFloor(floor.id,newBoxes,dr.fromFloorId,draggedBox.id,newBox);
    }else{
      const newBox2={...draggedBox,stackId:null,stackOrder:0,slotIndex:slotIdx};
      const newBoxes2=dr.fromFloorId===floor.id?floor.boxes.map(b=>b.id===draggedBox.id?newBox2:b):floor.boxes.concat([newBox2]);
      onUpdateFloor(floor.id,newBoxes2,dr.fromFloorId,draggedBox.id,newBox2);
    }
  }

  // Registra este andar (sempre com as funções mais recentes) e limpa ao desmontar
  FLOORS.set(fid,{getSlots:()=>slotsRef.current,setPreview,lock:lockScroll,drop:dropOnSlot,planInsert:(ins,id)=>planInsert(slotsRef.current,ins,id)});
  useEffect(()=>()=>{FLOORS.delete(fid);},[fid]);
  useEffect(()=>()=>{cancelFling();if(ghostAnim.current)cancelAnimationFrame(ghostAnim.current);if(settleAnim.current)cancelAnimationFrame(settleAnim.current);},[]);

  // Vizinhas só deslizam DEPOIS de soltar (FLIP 0,55s, igual à prévia):
  // durante o arraste ninguém se mexe e nenhum espaço se abre.
  useLayoutEffect(()=>{
    const map={};
    slots.forEach((g,i)=>{if(g)map[g[0].stackId||g[0].id]=i;});
    const prev=prevSlotMap.current;
    if(prev&&scrollRef.current){
      Object.keys(map).forEach(k=>{
        if(prev[k]!=null&&prev[k]!==map[k]){
          const sel='[data-stackkey="'+(window.CSS&&CSS.escape?CSS.escape(k):k)+'"]';
          const el=scrollRef.current.querySelector(sel);
          if(el){
            el.style.transition="none";
            el.style.transform="translateX("+((prev[k]-map[k])*(SLOT_W+GAP))+"px)";
            requestAnimationFrame(()=>{requestAnimationFrame(()=>{
              el.style.transition="transform 0.55s cubic-bezier(0.22,1,0.36,1), height 0.3s cubic-bezier(0.22,1.15,0.36,1)";
              el.style.transform="translateX(0)";
              setTimeout(()=>{el.style.transform="";el.style.transition="";},600);
            });});
          }
        }
      });
    }
    prevSlotMap.current=map;
  });

  // Ignora o "click" que o navegador dispara logo depois de arrastar/rolar
  function safeClick(b){
    if(Date.now()-lastGesture.current<350)return;
    onClickBox(b);
  }

  // Inserir entre pilhas, igual à prévia: só uma linha vertical fina de 4px
  // na fresta de 8px. Sem espaço tracejado, sem bolinha, sem numeração e
  // sem nenhuma vizinha se mexendo durante o arraste.
  const insAt=preview&&preview.insert!=null?preview.insert:null;
  const pileH=g=>g?CARD_H+(g.length-1)*PEEK:0;
  const insLineH=insAt!=null?Math.max(SLOT_H-10,pileH(slots[insAt-1]),pileH(slots[insAt])):0;
  const drNow=dragRef.current;
  const originSlot=drNow&&drNow.touch&&!drNow.settling&&String(drNow.fromFloorId)===fid?drNow.fromSlot:-1;
  const scroller=React.createElement("div",{
    ref:scrollRef,"data-floorid":fid,
    onPointerDown,onPointerMove,onPointerUp:onPointerEnd,onPointerCancel:onPointerEnd,
    onContextMenu:e=>e.preventDefault(),
    onScroll:()=>{if(preview&&preview.gv!=null)setScrollTick(t=>t+1);},
    style:{display:"flex",overflowX:"auto",gap:GAP,padding:"8px 4px 14px",minHeight:SLOT_H+22,WebkitOverflowScrolling:"touch",touchAction:"pan-x pan-y",overscrollBehaviorX:"contain",position:"relative",userSelect:"none",WebkitUserSelect:"none",WebkitTouchCallout:"none"}
  },
    slots.map((group,slotIdx)=>{
      const previewGv=preview&&preview.slot===slotIdx&&preview.insert==null?preview.gv:null;
      const isOver=dragOverSlot===slotIdx||previewGv!=null;
      const isOrigin=slotIdx===originSlot;
      return React.createElement("div",{
        key:slotIdx,"data-slotidx":slotIdx,
        onDragOver:e=>{e.preventDefault();e.dataTransfer.dropEffect="move";setDragOverSlot(slotIdx);},
        onDragLeave:e=>{if(!e.currentTarget.contains(e.relatedTarget))setDragOverSlot(-1);},
        onDrop:e=>{e.preventDefault();e.stopPropagation();dropOnSlot(slotIdx);},
        onClick:()=>{if(heldPoke&&onPlaceHeldPoke)onPlaceHeldPoke(floor.id,slotIdx,null);},
        style:{flexShrink:0,width:SLOT_W,height:group?(CARD_H+(group.length-1)*PEEK):SLOT_H,minHeight:SLOT_H,border:isOver?"2px dashed #1dd1a1":isOrigin?"1px dashed rgba(29,209,161,0.3)":(group?"none":"1px dashed rgba(255,255,255,0.07)"),borderRadius:12,background:isOver?"rgba(29,209,161,0.06)":isOrigin?"rgba(29,209,161,0.04)":"transparent",position:"relative",transition:"height 0.3s cubic-bezier(0.22,1.15,0.36,1), border-color 0.15s, background 0.15s",cursor:heldPoke?"pointer":undefined}      },
        group&&React.createElement(StackColumn,{group,mascot,products,onClickBox:safeClick,dragRef,draggingId,setDraggingId,floorId:floor.id,canMove,scrollRef,previewGv,profile,onReturnPoke,stackKey:group[0].stackId||group[0].id,onDropOnStack:(targetBoxId,fid2,touchSlotIdx)=>dropOnSlot(touchSlotIdx!=null?touchSlotIdx:slotIdx)})
      );
    }),
    insAt!=null&&React.createElement("div",{style:{position:"absolute",top:8,left:Math.max(0,insAt*(SLOT_W+GAP)-2),width:4,height:insLineH,borderRadius:2,background:"#1dd1a1",boxShadow:"0 0 0 3px rgba(29,209,161,0.18)",pointerEvents:"none",animation:"dropFade 0.18s ease",zIndex:5,userSelect:"none",WebkitUserSelect:"none"}})
  );

  // Pílula acima da pilha alvo, só "X de Y" (portal para não ser cortada pelo scroll)
  let pill=null;
  if(preview&&preview.insert==null&&preview.gv!=null&&scrollRef.current&&slots[preview.slot]){
    const host=scrollRef.current, hr=host.getBoundingClientRect();
    const grp=slots[preview.slot];
    const total=grp.filter(b=>b.id!==draggingId).length+1;
    const pos=total-preview.gv;
    const px=hr.left+4+preview.slot*(SLOT_W+GAP)-host.scrollLeft+58;
    const py=hr.top+8-10;
    pill=createPortal(
      React.createElement("div",{style:{position:"fixed",left:px,top:py,transform:"translate(-50%,-100%)",background:"#0b2533",border:"1px solid rgba(29,209,161,0.45)",borderRadius:999,padding:"7px 12px",fontSize:12,color:"#e4f5f0",zIndex:900,pointerEvents:"none",animation:"pillPop 0.25s cubic-bezier(0.22,1.3,0.36,1)",boxShadow:"0 6px 18px rgba(0,0,0,0.55)",userSelect:"none",WebkitUserSelect:"none"}},
        React.createElement("span",{style:{color:"#1dd1a1",fontWeight:800}},pos),
        " de "+total
      ),
      document.body
    );
  }

  const ghost=ghostBox&&createPortal(
    React.createElement("div",{
      ref:el=>{ghostRef.current=el;if(el)paintGhost();},
      style:{position:"fixed",left:0,top:0,width:116,height:90,zIndex:1000,pointerEvents:"none",willChange:"transform,left,top",background:"rgba(12,58,78,0.98)",border:"2px solid #1dd1a1",borderRadius:10,padding:"8px 9px",boxShadow:"0 0 0 3px rgba(29,209,161,0.25), 0 12px 28px rgba(0,0,0,0.7)",boxSizing:"border-box",overflow:"hidden",userSelect:"none",WebkitUserSelect:"none",WebkitTouchCallout:"none"}
    },
      React.createElement("div",{style:{fontWeight:800,fontSize:12,color:"#e4f5f0",wordBreak:"break-all",marginBottom:6}},ghostBox.sku),
      React.createElement("div",{style:{borderTop:"1px dashed rgba(29,209,161,0.2)",marginBottom:6}}),
      React.createElement("div",{style:{fontSize:8,color:"#5a9d90",marginBottom:1}},"QTD."),
      React.createElement("div",{style:{fontSize:16,fontWeight:800,color:"#1dd1a1",lineHeight:1}},ghostBox.qty)
    ),
    document.body
  );

  return React.createElement(React.Fragment,null,scroller,pill,ghost);
}
