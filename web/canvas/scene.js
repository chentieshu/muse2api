// A local document contains geometry, drafts and user-selected files. Server jobs
// are referenced by ID only. Neither credentials nor generated media are cached.
class CanvasDocument {
  revision = 0;
  constructor(id, status) {
    this.id = id;
    this.status = status;
  }
  async read() {
    try {
      if (!window.indexedDB) throw Error();
      this.db = await new Promise((resolve,reject) => {
        const open = indexedDB.open('lvovl-canvas',1);
        open.onupgradeneeded = () => open.result.createObjectStore('boards');
        open.onerror = open.onblocked = () => reject(Error());
        open.onsuccess = () => resolve(open.result);
      });
      this.db.onversionchange = () => this.db.close();
      return await new Promise((resolve,reject) => {
        const get = this.db.transaction('boards').objectStore('boards').get(this.id);
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(Error());
      });
    } catch {
      this.db = null;
      this.status('本机存储不可用',true);
    }
  }
  schedule(build,immediate) {
    if (!this.db) return;
    if (!this.pending) this.status('正在保存…');
    this.revision++;
    this.pending = build;
    clearTimeout(this.timer);
    if (immediate) return this.flush();
    this.timer = setTimeout(() => this.flush(),220);
  }
  flush() {
    clearTimeout(this.timer);
    if (!this.pending || !this.db) return;
    const build = this.pending,revision=this.revision;
    this.pending = null;
    try {
      const tx = this.db.transaction('boards','readwrite');
      tx.oncomplete = () => { if (revision===this.revision) this.status('已保存到本机'); };
      tx.onabort = () => { if (revision===this.revision) this.status('保存失败，请检查本机空间',true); };
      tx.objectStore('boards').put(build(),this.id);
      // Do not depend on a subsequent event loop turn during pagehide.
      tx.commit?.();
    } catch { this.status('无法保存到本机',true); }
  }
}

class CanvasScene {
  items = [];
  undo = [];
  redo = [];
  selected = new Set();
  tool = 'pointer';
  x = 0;
  y = 0;
  zoom = 1;
  autoFit = true;
  constructor(board) {
    this.board = board;
    this.view = board.querySelector('.mc-view');
    this.plane = board.querySelector('.mc-plane');
    this.observe = new ResizeObserver(() => this.resize());
    this.observe.observe(this.view);
    this.bind();
  }
  get primary() { return this.items.find(item => item.id === [...this.selected].at(-1)); }
  get center() {
    const w = this.view.clientWidth || this.lastWidth || 0;
    const h = this.view.clientHeight || this.lastHeight || 0;
    return {x:w/2+(w>=600?22:0),y:h/2+(h>380?12:0)};
  }
  get camera() {
    if (this.pendingCamera) return this.pendingCamera;
    const p=this.center;
    return {cx:(p.x-this.x)/this.zoom, cy:(p.y-this.y)/this.zoom, zoom:this.zoom, auto:this.autoFit};
  }
  get atRest() { return !this.drag && !this.pinch; }
  world(x,y) {
    const r = this.view.getBoundingClientRect();
    return {x:(x-r.left-this.x)/this.zoom, y:(y-r.top-this.y)/this.zoom};
  }
  restoreCamera(state) {
    if (!this.view.clientWidth) {
      this.pendingCamera=state||{auto:true};
      return;
    }
    this.pendingCamera=null;
    if (!state || state.auto || ![state.zoom,state.cx,state.cy].every(Number.isFinite)) return this.fit();
    this.autoFit=false;
    this.zoom=CanvasUI.clamp(state.zoom,.08,4);
    this.x=this.center.x-state.cx*this.zoom;
    this.y=this.center.y-state.cy*this.zoom;
    this.paint();
  }
  resize() {
    const w=this.view.clientWidth,h=this.view.clientHeight;
    if (!w || !h || (!this.pendingCamera && w===this.lastWidth && h===this.lastHeight)) return;
    if (this.autoFit && !this.board.saved) this.board.adaptIntro();
    if (this.pendingCamera) this.restoreCamera(this.pendingCamera);
    else if (this.autoFit) this.fit();
    else {
      if (this.lastWidth) this.x+=this.center.x-this.lastCenter.x;
      if (this.lastHeight) this.y+=this.center.y-this.lastCenter.y;
      this.paint();
    }
    this.lastCenter=this.center;
    this.lastWidth=w;
    this.lastHeight=h;
  }
  paint() {
    const z=this.zoom;
    this.plane.style.transform='translate('+this.x+'px,'+this.y+'px) scale('+z+')';
    this.view.style.setProperty('--mc-inverse', String(1/z));
    this.view.style.setProperty('--mc-label-scale',String(CanvasUI.clamp(1/z,.3,1.9)));
    this.view.classList.toggle('mc-distant',z<.32);
    this.view.style.backgroundPosition = this.x+'px '+this.y+'px';
    this.view.style.backgroundSize = CanvasUI.clamp(24*z,14,42)+'px '+CanvasUI.clamp(24*z,14,42)+'px';
    this.board.querySelector('[data-cmd=reset]').textContent = Math.round(z*100)+'%';
    this.board.positionActions();
  }
  bounds(items=this.items) {
    if (!items.length) return {x:0,y:0,w:0,h:0};
    const x=Math.min(...items.map(i=>i.x)),y=Math.min(...items.map(i=>i.y));
    return {x,y,w:Math.max(...items.map(i=>i.x+i.w))-x,h:Math.max(...items.map(i=>i.y+i.h))-y};
  }
  fit(items=this.items) {
    const w=this.view.clientWidth,h=this.view.clientHeight;
    if (!w || !h) return;
    const b=this.bounds(items);
    const margin=w<600 ? 36 : w<850 ? 142 : 166;
    const headroom=w<600 ? Math.min(254,h*.48) : h>450?184:116;
    const maxZoom=items.length===1?1.15:1.25;
    this.autoFit=items===this.items;
    this.zoom=b.w?CanvasUI.clamp(Math.min((w-margin)/b.w,(h-headroom)/b.h),.08,maxZoom):1;
    this.x=this.center.x-(b.x+b.w/2)*this.zoom;
    this.y=this.center.y-(b.y+b.h/2)*this.zoom;
    this.paint();
  }
  reveal(item,showGroup=false) {
    if (!item || !this.view.clientWidth) return;
    const w=this.view.clientWidth,h=this.view.clientHeight;
    const small=w<600;
    const b=this.bounds();
    // Keep a small storyboard in view while adding a shot. Never shrink a
    // manually zoomed canvas or a large project to make every frame fit.
    if (showGroup && this.autoFit && this.items.length<=8 &&
        (w-(small?36:166))/b.w>=.58 && (h-(small?254:184))/b.h>=.58) {
      this.fit();
      return;
    }
    const left=item.x*this.zoom+this.x,top=item.y*this.zoom+this.y;
    if (left>=(small?14:75) && top>=(small?130:85) && left+item.w*this.zoom<w-16 &&
        top+item.h*this.zoom<h-65 && this.zoom>.4) return;
    this.autoFit=false;
    this.zoom=CanvasUI.clamp(Math.min(Math.max(this.zoom,.75),(w-(small?40:130))/item.w,
      (h-(small?258:178))/item.h),.12,2.5);
    this.x=this.center.x-(item.x+item.w/2)*this.zoom;
    this.y=this.center.y-(item.y+item.h/2)*this.zoom;
    this.paint();
  }
  changeZoom(z,anchor=this.center) {
    z=CanvasUI.clamp(z,.08,4);
    this.x=anchor.x-(anchor.x-this.x)*z/this.zoom;
    this.y=anchor.y-(anchor.y-this.y)*z/this.zoom;
    this.autoFit=false;
    this.zoom=z;
    this.paint();
    this.board.save();
  }
  snapshot() { return {items:this.items.map(item=>({...item})),camera:this.camera}; }
  remember() {
    this.undo.push(this.snapshot());
    if (this.undo.length>40) this.undo.shift();
    this.redo=[];
  }
  history(direction) {
    const from=this[direction],to=direction==='undo'?this.redo:this.undo;
    if (!from.length || !this.atRest) return;
    to.push(this.snapshot());
    const snapshot=from.pop();
    this.items=snapshot.items;
    this.selected.clear();
    this.board.render();
    this.restoreCamera(snapshot.camera);
    this.board.save(true);
  }
  changeTool(tool) {
    this.tool=tool;
    this.view.dataset.tool=tool;
    for (const b of this.board.querySelectorAll('[data-cmd=pointer],[data-cmd=hand]'))
      b.setAttribute('aria-pressed',String(b.dataset.cmd===tool));
    if (tool==='hand') this.select(null);
  }
  select(id,extend=false) {
    if (!extend) this.selected.clear();
    if (id) {
      if (extend && this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
    }
    this.board.selectionChanged();
  }
  // Find space near a reference without moving any existing frame.
  place(item,point) {
    const anchor=this.items.find(i=>i.id===item.parent)||this.primary||this.items.at(-1);
    if (point) {
      item.x=point.x-item.w/2;
      item.y=point.y-item.h/2;
    } else if (!anchor) {
      item.x=-item.w/2; item.y=-item.h/2;
    } else {
      const free=(x,y)=>!this.items.some(a=>a.x<x+item.w+22 && a.x+a.w+22>x &&
                                            a.y<y+item.h+52 && a.y+a.h+52>y);
      const options=[
        [anchor.x+anchor.w+54,anchor.y],[anchor.x,anchor.y+anchor.h+72],
        [anchor.x-item.w-54,anchor.y],[anchor.x,anchor.y-item.h-72],
        [anchor.x+anchor.w+54,anchor.y+anchor.h+72]
      ];
      if (this.view.clientWidth<600) [options[0],options[1]]=[options[1],options[0]];
      const bounds=this.bounds();
      [item.x,item.y] = options.find(([x,y])=>free(x,y)) || [bounds.x,bounds.y+bounds.h+78];
    }
    this.items.push(item);
  }
  add(item,point) {
    this.remember();
    this.place(item,point);
    this.changeTool('pointer');
    this.board.render();
    this.select(item.id);
    this.reveal(item,!point);
    this.board.save(true);
  }
  remove(ids) {
    if (!ids.size) return;
    this.remember();
    this.items=this.items.filter(i=>!ids.has(i.id));
    this.selected.clear();
    this.board.render();
    if (!this.items.length) this.fit();
    this.board.save(true);
  }
  reorder(front) {
    const selected=this.items.filter(i=>this.selected.has(i.id));
    const other=this.items.filter(i=>!this.selected.has(i.id));
    const next=front?[...other,...selected]:[...selected,...other];
    if (this.items.every((i,k)=>i===next[k])) return;
    this.remember();
    this.items=next;
    this.board.render();
    this.board.save();
  }
  arrange(remember=true,items=this.items) {
    if (!items.length) return;
    if (remember) this.remember();
    const ratio=(this.view.clientWidth||900)/(this.view.clientHeight||750);
    const cols=Math.max(1,Math.round(Math.sqrt(items.length*CanvasUI.clamp(ratio,.45,2.4))));
    const start=items===this.items?{x:0,y:0}:this.bounds(items);
    let left=start.x,top=start.y,height=0;
    items.forEach((item,index)=>{
      if (index && index%cols===0) { top+=height+78; height=0;left=start.x; }
      item.x=left;item.y=top;
      left+=item.w+40;
      height=Math.max(height,item.h);
    });
    this.board.render();
    this.fit(items);
    this.board.save();
  }
  marquee(d,x,y) {
    const a=this.world(d.x,d.y),b=this.world(x,y);
    const left=Math.min(a.x,b.x),top=Math.min(a.y,b.y);
    const width=Math.abs(b.x-a.x),height=Math.abs(b.y-a.y);
    const box=this.board.q('.mc-marquee');
    box.hidden=false;
    Object.assign(box.style,{left:this.x+left*this.zoom+'px',top:this.y+top*this.zoom+'px',
      width:width*this.zoom+'px',height:height*this.zoom+'px'});
    this.selected=new Set(d.initial);
    for (const i of this.items) {
      if (i.x<left+width && i.y<top+height && i.x+i.w>left && i.y+i.h>top)
        this.selected.add(i.id);
    }
    this.board.selectionChanged();
  }
  bind() {
    const view=this.view, points=new Map(), canvas=this.board;
    const pair=()=>{
      const [a,b]=[...points.values()],r=view.getBoundingClientRect();
      return {x:(a.x+b.x)/2-r.left,y:(a.y+b.y)/2-r.top,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
    };
    view.addEventListener('pointerdown',e=>{
      if (e.button!==0 && e.button!==1 || e.target.closest('button,a,input,textarea,[contenteditable]')) return;
      if (points.size>=2) return;
      e.preventDefault();
      view.focus({preventScroll:true});
      // Keep the click on its card so native double-click still opens preview.
      (e.target.closest('.mc-card')||view).setPointerCapture(e.pointerId);
      points.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if (points.size===2) {
        this.drag=null;
        this.pinch=pair();
        return;
      }
      const card=e.target.closest('.mc-card');
      const item=card?.item;
      const pan=this.tool==='hand'||e.button===1||this.space;
      const corner=e.target.dataset.handle;
      this.drag={id:e.pointerId,item,pan,corner,x:e.clientX,y:e.clientY,ox:this.x,oy:this.y,
        multi:e.shiftKey||e.metaKey||e.ctrlKey};
      if (!item && !pan && e.shiftKey && !canvas.picking) this.drag.initial=new Set(this.selected);
      if (item && !pan && !canvas.picking && !this.selected.has(item.id) && !this.drag.multi)
        this.select(item.id);
      canvas.closeMenus();
    });
    view.addEventListener('pointermove',e=>{
      if (!points.has(e.pointerId)) return;
      points.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if (this.pinch && points.size===2) {
        const next=pair();
        this.x+=next.x-this.pinch.x; this.y+=next.y-this.pinch.y;
        this.changeZoom(this.zoom*next.d/this.pinch.d,next);
        this.pinch=next;
        return;
      }
      const d=this.drag;
      if (!d || d.id!==e.pointerId) return;
      const dx=e.clientX-d.x, dy=e.clientY-d.y;
      if (!d.active && Math.hypot(dx,dy)<4) return;
      if (!d.active) {
        d.active=true;
        view.dataset.dragging='true';
        if (d.item && !d.pan && !canvas.picking) {
          if (!this.selected.has(d.item.id)) this.select(d.item.id,d.multi);
          this.remember();
          d.before=new Map(this.items.filter(a=>this.selected.has(a.id)).map(i=>[i.id,{...i}]));
        }
      }
      if (d.initial) return this.marquee(d,e.clientX,e.clientY);
      this.autoFit=false;
      if (d.corner && d.before) {
        const a=d.before.get(d.item.id);
        const sx=d.corner.includes('l')?-1:1, sy=d.corner.includes('t')?-1:1;
        const scale=CanvasUI.clamp(1+(dx*sx*a.w+dy*sy*a.h)/((a.w*a.w+a.h*a.h)*this.zoom),
                                    110/Math.min(a.w,a.h),1800/Math.max(a.w,a.h));
        d.item.w=a.w*scale; d.item.h=a.h*scale;
        d.item.x=a.x+(sx<0?a.w-d.item.w:0);
        d.item.y=a.y+(sy<0?a.h-d.item.h:0);
        canvas.positionItems();
      } else if (d.before) {
        for (const item of this.items) {
          const pos=d.before.get(item.id);
          if (!pos) continue;
          item.x=pos.x+dx/this.zoom;
          item.y=pos.y+dy/this.zoom;
        }
        canvas.positionItems();
      } else {
        this.x=d.ox+dx; this.y=d.oy+dy;
        this.paint();
      }
    });
    const end=e=>{
      if (!points.has(e.pointerId)) return;
      points.delete(e.pointerId);
      this.pinch=null;
      const d=this.drag;
      this.drag=null;
      delete view.dataset.dragging;
      canvas.q('.mc-marquee').hidden=true;
      if (d && !d.active && e.type==='pointerup' && !d.pan) {
        if (d.item) {
          if (canvas.picking) canvas.pick(d.item);
          else {
            this.select(d.item.id,d.multi);
            if (!d.multi) canvas.activate(d.item);
          }
        } else this.select(null);
      }
      canvas.controls();
      canvas.positionActions();
      canvas.save();
    };
    for (const type of ['pointerup','pointercancel','lostpointercapture']) view.addEventListener(type,end);
    view.addEventListener('wheel',e=>{
      if (e.target.closest('textarea,.mc-note-body')) return;
      e.preventDefault();
      const rect=view.getBoundingClientRect();
      if (e.shiftKey || (Math.abs(e.deltaX)>Math.abs(e.deltaY) && !e.ctrlKey)) {
        this.autoFit=false;
        this.x-=e.deltaX||e.deltaY;
        if (e.deltaX) this.y-=e.deltaY;
        this.paint(); canvas.save(); return;
      }
      const delta=CanvasUI.clamp(e.deltaY*(e.deltaMode?20:1),-150,150);
      this.changeZoom(this.zoom*Math.exp(-delta*(e.ctrlKey ? .008 : .002)),{x:e.clientX-rect.left,y:e.clientY-rect.top});
    },{passive:false});
  }
}
