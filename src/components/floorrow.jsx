import React, { useState, useRef, useEffect } from "react";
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
  function placeGhost(x,y){
    ghostPos.current={x,y};
    if(ghostAnim.current)return;
    const step=()=>{
      const c=ghostCur.current,t=ghostPos.current;
      c.x+=(t.x-c.x)*0.5;c.y+=(t.y-c.y)*0.5;
      if(Math.abs(t.x-c.x)<0.5&&Math.abs(t.y-c.y)<0.5){c.x=t.x;c.y=t.y;}
      const g=ghostRef.current;
      if(g){g.style.left=c.x+"px";g.style.top=c.y+"px";}
      ghostAnim.current=(c.x!==t.x||c.y!==t.y)?requestAnimationFrame(step):null;
    };
    ghostAnim.current=requestAnimationFrame(step);
  }
  function snapGhost(x,y){ghostPos.current={x,y};ghostCur.current={x,y};if(ghostAnim.current){cancelAnimationFrame(ghostAnim.current);ghostAnim.current=null;}}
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

  // Plano para inserir uma caixa sozinha entre pilhas (antes do slot `ins`),
  // deslocando as pilhas vizinhas até um slot vazio. A caixa arrastada, se
  // estiver sozinha neste andar, libera o slot de origem.
  function planInsert(slotsArr,ins,draggedId){
    const occ=slotsArr.map(g=>!!g&&!(g.length===1&&g[0].id===draggedId));
    if(ins<MAX_SLOTS&&!occ[ins])return{at:ins,final:ins,empty:ins,dir:0};
    for(let e=ins;e<MAX_SLOTS;e++)if(!occ[e])return{at:ins,final:ins,empty:e,dir:1};
    for(let e=ins-1;e>=0;e--)if(!occ[e])return{at:ins,final:ins-1,empty:e,dir:-1};
    return null;
  }

  // Descobre em qual andar/slot o dedo está e em qual posição da pilha inserir.
  // gv = posição visual (0 = topo/atrás, n = embaixo/na frente), calculada sem contar o espaço de preview
  // para o resultado não "tremer" quando o espaço se abre.
  // Perto da borda entre dois slots o alvo é inserir ENTRE as pilhas (insert),
  // deslocando as vizinhas; no centro do slot o alvo é a pilha (gv).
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
    // Inserir entre pilhas (não vale para caixa segurada do Poké: o Poké fica como está)
    if(dr&&!dr.heldFromPoke&&(offset<20||offset>SLOT_W-20)){
      const ins=Math.max(0,Math.min(MAX_SLOTS,offset<20?slot:slot+1));
      const plan=reg.planInsert(ins,dr.box.id);
      if(plan)return{floorId,slot:plan.final,gv:null,insert:ins};
    }
    slot=Math.max(0,Math.min(MAX_SLOTS-1,slot));
    const group=reg.getSlots()[slot];
    const n=group?group.filter(b=>!(dr&&dr.box&&b.id===dr.box.id)).length:0;
    if(n===0)return{floorId,slot,gv:0};
    const slotEl=host.querySelector('[data-slotidx="'+slot+'"]');
    const rel=slotEl?y-slotEl.getBoundingClientRect().top:0;
    let gv;
    if(rel<=0)gv=0;
    else{
      const r=Math.floor(rel/PEEK);
      gv=r<n-1?r:((rel-(n-1)*PEEK)<CARD_H/2?n-1:n);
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
    dragRef.current={box,fromFloorId:floor.id,pointerId:rec.id,touch:true};
    setDraggingId(box.id);
    lockAll(true);                                      // novos toques (2º dedo) ficam sob controle do JS em qualquer andar
    try{scrollRef.current.setPointerCapture(rec.id);}catch(_){}
    if(navigator.vibrate)navigator.vibrate(15);
    vScrollRef.current=scrollParent(scrollRef.current);
    snapGhost(rec.cx,rec.cy);
    setGhostBox(box);
    // Ao pegar, o alvo é o próprio lugar da caixa: nenhuma outra é jogada pro lado.
    // O espaço só abre quando o dedo passa por cima de outro lugar.
    const oi=slots.findIndex(g=>g&&g.some(b=>b.id===box.id));
    if(oi>=0){
      const grp=slots[oi], k=grp.findIndex(b=>b.id===box.id);
      applyPreview({floorId:fid,slot:oi,gv:grp.length-1-k});
    }
  }

  function startHeldDrag(rec){
    if(dragRef.current||!heldPoke)return;
    dragRef.current={box:heldPoke.box,fromFloorId:heldPoke.fromFloorId,pointerId:rec.id,touch:true,heldFromPoke:true};
    setDraggingId(heldPoke.box.id);
    lockAll(true);
    try{scrollRef.current.setPointerCapture(rec.id);}catch(_){}
    if(navigator.vibrate)navigator.vibrate(15);
    vScrollRef.current=scrollParent(scrollRef.current);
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
      boxId:boxEl?boxEl.getAttribute("data-boxid"):null,manual:onBox||dragging,pan:false,t:null,v:0,lt:e.timeStamp};
    if(!dragging)ptrs.current.forEach(o=>{if(o.t){clearTimeout(o.t);o.t=null;}});
    ptrs.current.set(e.pointerId,rec);
    if(heldPoke&&!dragging){
      startHeldDrag(rec);
    }else if(dragging){
      try{scrollRef.current.setPointerCapture(e.pointerId);}catch(_){}
    }else if(onBox&&ptrs.current.size===1){
      rec.t=setTimeout(()=>startDrag(rec),220);
    }
  }

  function onPointerMove(e){
    const r=ptrs.current.get(e.pointerId);
    if(!r)return;
    const dx=e.clientX-r.lx, dy=e.clientY-r.ly;
    r.lx=e.clientX;r.ly=e.clientY;r.cx=e.clientX;r.cy=e.clientY;
    const dr=dragRef.current, dragging=!!(dr&&dr.touch);
    if(dragging&&dr.pointerId===e.pointerId){       // dedo que segura a caixa
      placeGhost(e.clientX,e.clientY);
      updateTarget(e.clientX,e.clientY);
      return;
    }
    if(!r.pan&&(Math.abs(e.clientX-r.x)>8||Math.abs(e.clientY-r.y)>8)){
      r.pan=true;
      if(r.t){clearTimeout(r.t);r.t=null;}
    }
    if(!r.manual)return;
    if(r.pan||dragging){                             
      r.pan=true;
      if(scrollRef.current)scrollRef.current.scrollLeft-=dx;
      if(!r.vsp)r.vsp=scrollParent(scrollRef.current)||document.scrollingElement||document.documentElement;
      r.vsp.scrollTop-=dy;
      const dt=Math.max(1,e.timeStamp-r.lt);
      r.v=0.7*r.v+0.3*(-dx/dt);
    }
    r.lt=e.timeStamp;
  }

  function onPointerEnd(e){
    const r=ptrs.current.get(e.pointerId);
    if(!r)return;
    if(r.t)clearTimeout(r.t);
    ptrs.current.delete(e.pointerId);
    const dr=dragRef.current;
    if(dr&&dr.touch&&dr.pointerId===e.pointerId){
      lastGesture.current=Date.now();
      lockAll(false);
      setGhostBox(null);setDraggingId(null);
      const p=previewRef.current;
      applyPreview(null);
      if(dr.heldFromPoke){
        if(e.type==="pointerup"&&p&&!p.poke&&onPlaceHeldPoke)onPlaceHeldPoke(p.floorId,p.slot,p.gv);
        dragRef.current=null;
        return;
      }
      if(e.type==="pointerup"&&p&&p.poke&&onPokeBox){
        onPokeBox(dr.box,dr.fromFloorId);
        dragRef.current=null;
        return;
      }
      const reg=p&&!p.poke?FLOORS.get(p.floorId):null;
      if(e.type==="pointerup"&&p&&!p.poke&&reg)reg.drop(p.slot,p.gv,p.insert);   // solta no andar de destino (pode ser outro andar)
      else dragRef.current=null;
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
  useEffect(()=>()=>{cancelFling();if(ghostAnim.current)cancelAnimationFrame(ghostAnim.current);},[]);

  // Ignora o "click" que o navegador dispara logo depois de arrastar/rolar
  function safeClick(b){
    if(Date.now()-lastGesture.current<350)return;
    onClickBox(b);
  }

  // Inserir entre pilhas: as vizinhas deslizam abrindo o espaço (transform),
  // sem mudar o layout nem o alvo calculado debaixo do dedo.
  const insPlan=preview&&preview.insert!=null?planInsert(slots,preview.insert,draggingId):null;
  const scroller=React.createElement("div",{
    ref:scrollRef,"data-floorid":fid,
    onPointerDown,onPointerMove,onPointerUp:onPointerEnd,onPointerCancel:onPointerEnd,
    onContextMenu:e=>e.preventDefault(),
    style:{display:"flex",overflowX:"auto",gap:GAP,padding:"8px 4px 14px",minHeight:SLOT_H+22,WebkitOverflowScrolling:"touch",touchAction:"pan-x pan-y",overscrollBehaviorX:"contain",position:"relative",userSelect:"none",WebkitUserSelect:"none",WebkitTouchCallout:"none"}
  },
    slots.map((group,slotIdx)=>{
      const previewGv=preview&&preview.slot===slotIdx?preview.gv:null;
      const isOver=dragOverSlot===slotIdx||previewGv!=null;
      const rowsN=group?group.filter(b=>!(previewGv!=null&&b.id===draggingId)).length+(previewGv!=null?1:0):0;
      const shiftX=insPlan&&insPlan.dir===1&&slotIdx>=insPlan.at&&slotIdx<insPlan.empty?(SLOT_W+GAP)
        :insPlan&&insPlan.dir===-1&&slotIdx>insPlan.empty&&slotIdx<insPlan.at?-(SLOT_W+GAP):0;
      return React.createElement("div",{
        key:slotIdx,"data-slotidx":slotIdx,
        onDragOver:e=>{e.preventDefault();e.dataTransfer.dropEffect="move";setDragOverSlot(slotIdx);},
        onDragLeave:e=>{if(!e.currentTarget.contains(e.relatedTarget))setDragOverSlot(-1);},
        onDrop:e=>{e.preventDefault();e.stopPropagation();dropOnSlot(slotIdx);},
        onClick:()=>{if(heldPoke&&onPlaceHeldPoke)onPlaceHeldPoke(floor.id,slotIdx,null);},
        style:{flexShrink:0,width:SLOT_W,height:group?(CARD_H+(Math.max(rowsN,1)-1)*PEEK):SLOT_H,minHeight:SLOT_H,border:isOver?"2px dashed #1dd1a1":(group?"none":"1px dashed rgba(255,255,255,0.07)"),borderRadius:12,background:isOver?"rgba(29,209,161,0.06)":"transparent",position:"relative",transform:"translateX("+shiftX+"px)",transition:"transform 0.28s cubic-bezier(0.22,1,0.36,1), height 0.28s cubic-bezier(0.22,1,0.36,1), border-color 0.15s, background 0.15s",cursor:heldPoke?"pointer":undefined}      },
        group&&React.createElement(StackColumn,{group,mascot,products,onClickBox:safeClick,dragRef,draggingId,setDraggingId,floorId:floor.id,canMove,scrollRef,previewGv,profile,onReturnPoke,onDropOnStack:(targetBoxId,fid2,touchSlotIdx)=>dropOnSlot(touchSlotIdx!=null?touchSlotIdx:slotIdx)})
      );
    }),
    insPlan&&React.createElement("div",{style:{position:"absolute",top:8,left:4+insPlan.final*(SLOT_W+GAP),width:SLOT_W,height:SLOT_H,border:"2px dashed #1dd1a1",borderRadius:12,background:"rgba(29,209,161,0.06)",pointerEvents:"none",transition:"left 0.28s cubic-bezier(0.22,1,0.36,1)",userSelect:"none",WebkitUserSelect:"none"}})
  );

  const ghost=ghostBox&&createPortal(
    React.createElement("div",{
      ref:el=>{ghostRef.current=el;if(el){el.style.left=ghostCur.current.x+"px";el.style.top=ghostCur.current.y+"px";if(!el.dataset.on){el.dataset.on="1";el.style.transform="translate(-50%,-50%) scale(0.9)";requestAnimationFrame(()=>{if(el.isConnected)el.style.transform="translate(-50%,-50%) scale(0.72)";});}}},
      style:{position:"fixed",left:0,top:0,width:116,height:90,zIndex:1000,pointerEvents:"none",transform:"translate(-50%,-50%) scale(0.72)",background:"rgba(12,58,78,0.98)",border:"2px solid #1dd1a1",borderRadius:10,padding:"8px 9px",boxShadow:"0 0 0 3px rgba(29,209,161,0.25), 0 12px 28px rgba(0,0,0,0.7)",boxSizing:"border-box",overflow:"hidden",transition:"transform 0.18s cubic-bezier(0.22,1,0.36,1)",userSelect:"none",WebkitUserSelect:"none",WebkitTouchCallout:"none"}
    },
      React.createElement("div",{style:{fontWeight:800,fontSize:12,color:"#e4f5f0",wordBreak:"break-all",marginBottom:6}},ghostBox.sku),
      React.createElement("div",{style:{borderTop:"1px dashed rgba(29,209,161,0.2)",marginBottom:6}}),
      React.createElement("div",{style:{fontSize:8,color:"#5a9d90",marginBottom:1}},"QTD."),
      React.createElement("div",{style:{fontSize:16,fontWeight:800,color:"#1dd1a1",lineHeight:1}},ghostBox.qty)
    ),
    document.body
  );

  return React.createElement(React.Fragment,null,scroller,ghost);
}
