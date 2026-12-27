class CreationBoard extends HTMLElement {
  jobs=new Map();
  loaded=false;
  q=selector=>this.querySelector(selector);
  get compact() { return matchMedia('(max-width: 900px)').matches; }
  connectedCallback() {
    if (this.scene) return;
    this.innerHTML=canvasTemplate();
    this.scene=new CanvasScene(this);
    this.frames=new CanvasFrames(this);
    this.composer=new CanvasComposer(this);
    this.scene.changeTool('pointer');
    this.setTitle('未命名画布');
    this.bind();
    this.timer=setInterval(()=>this.frames.tick(),1000);
    this.inert=true;
  }
  disconnectedCallback() {
    clearInterval(this.timer);
    this.scene.observe.disconnect();
    this.storage?.flush();
    this.events.abort();
    for (const url of this.frames.urls.values()) URL.revokeObjectURL(url);
  }
  warn(message) { this.composer.warn(message); }
  setTools(image,video) {
    this.composer.permissions(image,video);
    this.frames.actions();
  }
  setTitle(title) {
    this.titleText=title.trim().slice(0,46)||'未命名画布';
    this.q('.mc-title strong').textContent=this.titleText;
    this.q('.mc-name').value=this.titleText;
  }
  async open(user) {
    this.q('.mc-setup').hidden=user.role!=='owner';
    this.storage=new CanvasDocument(user.id,(message,error)=>{
      const el=this.q('.mc-saved');
      el.textContent=message;
      el.classList.toggle('error',!!error);
    });
    this.saved=await this.storage.read();
    try {
      const remote=await fetch('/api/canvas',{headers:{'X-Studio':'1'},cache:'no-store'});
      if (remote.ok) {
        const data=await remote.json();
        const canvas=data?.canvas;
        if (canvas?.version===1 && (!this.saved || (canvas.savedAt||0)>(this.saved.savedAt||0)))
          this.saved=await this.decodeCanvas(canvas);
      }
    } catch { /* Local recovery still works if the server copy is unavailable. */ }
    if (this.saved?.version===1) {
      this.setTitle(this.saved.title);
      this.scene.items=this.saved.items;
      this.composer.restore(this.saved);
    } else this.saved=null;
    if(this.storage.db) this.storage.status('已保存到本机');
    this.composer.checkReady();
  }
  async encodeCanvas(doc) {
    const copy=JSON.parse(JSON.stringify(doc,(key,value)=>value instanceof Blob?undefined:value));
    const encode=async file=>{
      if (!(file instanceof Blob)) return file;
      const data=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(Error());
        reader.readAsDataURL(file);
      });
      return {name:file.name||'image', type:file.type, data};
    };
    const walk=async item=>{
      if (!item || typeof item!=='object') return item;
      if (item.file) item.file=await encode(item.file);
      if (item.ref?.file) item.ref.file=await encode(item.ref.file);
      if (Array.isArray(item.refs)) for (const ref of item.refs) if (ref?.file) ref.file=await encode(ref.file);
      return item;
    };
    copy.items=await Promise.all((doc.items||[]).map(item=>walk({...item, ref:item.ref?{...item.ref}:item.ref})));
    if (copy.drafts) {
      for (const kind of Object.keys(copy.drafts)) {
        const draft=doc.drafts[kind];
        copy.drafts[kind]={...copy.drafts[kind]};
        if (draft?.ref?.file) copy.drafts[kind].ref={...draft.ref, file:await encode(draft.ref.file)};
        if (Array.isArray(draft?.refs))
          copy.drafts[kind].refs=await Promise.all(draft.refs.map(async ref=>({...ref, file:ref.file?await encode(ref.file):ref.file})));
      }
    }
    return copy;
  }
  async decodeCanvas(doc) {
    const decode=value=>{
      if (!value || typeof value!=='object' || !value.data) return value;
      const raw=String(value.data).split(',')[1]||'';
      const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
      return new File([bytes], value.name||'image', {type:value.type||'image/webp'});
    };
    const walk=item=>{
      if (!item || typeof item!=='object') return item;
      if (item.file) item.file=decode(item.file);
      if (item.ref?.file) item.ref.file=decode(item.ref.file);
      if (Array.isArray(item.refs)) item.refs.forEach(ref=>{ if (ref?.file) ref.file=decode(ref.file); });
      return item;
    };
    const copy={...doc, items:(doc.items||[]).map(item=>walk({...item, ref:item.ref?{...item.ref}:item.ref}))};
    if (copy.drafts) {
      copy.drafts={...copy.drafts};
      for (const kind of Object.keys(copy.drafts)) copy.drafts[kind]=walk({...copy.drafts[kind]});
    }
    return copy;
  }
  save(immediate=false) {
    if (!this.loaded) return;
    this.storage.schedule(()=>{
      const doc={
      version:1, title:this.titleText, camera:this.scene.camera, kind:this.composer.kind,
      drafts:this.composer.drafts, savedAt:Date.now(),
      // Before the first server acknowledgement keep a recoverable local draft.
      // Reloading the page must never re-send a potentially accepted request.
      items:this.scene.items.map(item=>{
        const job=item.type==='job' && this.jobs.get(item.id);
        if (!job || job.taskId) return item;
        const {kind,prompt,size,duration,ref}=job;
        return {...item,type:'draft',kind,prompt,size,duration,ref,unconfirmed:true};
      })
    };
      this.syncCanvas(doc);
      return doc;
    },immediate);
  }
  async syncCanvas(doc) {
    try {
      const payload=await this.encodeCanvas(doc);
      await fetch('/api/canvas',{method:'PUT',headers:{'Content-Type':'application/json','X-Studio':'1'},
        body:JSON.stringify(payload)});
    } catch { /* Local IndexedDB remains the recovery copy. */ }
  }
  finishRestore(error) {
    const scene=this.scene;
    if (this.saved && !error) {
      // Keep user layout, removing only stale references to expired server jobs.
      scene.items=scene.items.filter(i=>i.type!=='job'||this.jobs.has(i.id));
    }
    if (!this.saved && !scene.items.length && !error) this.examples(false);
    this.loaded=true;
    if (!this.saved?.camera || this.saved.camera.auto) this.adaptIntro();
    this.render();
    if (!this.saved && this.jobs.size) scene.arrange(false);
    else scene.restoreCamera(this.saved?.camera);
    this.composer.showRef();
    this.saved=null;
    this.q('.mc-boot').hidden=true;
    this.inert=false;
    if (error) this.toast('任务同步失败，可刷新页面重试');
    else this.save();
  }
  // Only adapt the untouched starter layout. No user-arranged artwork moves
  // when the inspector is resized, the viewport rotates, or Fit is pressed.
  introLayout(portrait) {
    return portrait
      ? [[0,0,560,420],[0,485,268,150.75],[292,485,268,150.75]]
      : [[0,0,560,420],[596,0,328,184.5],[596,235.5,328,184.5]];
  }
  get portrait() {
    const {clientWidth:w,clientHeight:h}=this.scene.view;
    return w<600 && h>w || w>=600 && h>w*1.22;
  }
  adaptIntro() {
    const {items}=this.scene;
    if (items.length!==3 || items.some(i=>i.type!=='sample')) return;
    const old=this.introLayout(!this.portrait);
    if (items.some(i=>[i.x,i.y,i.w,i.h].some((v,k)=>v!==old[i.index][k]))) return;
    const layout=this.introLayout(this.portrait);
    for (const item of items) [item.x,item.y,item.w,item.h]=layout[item.index];
    this.positionItems();
  }
  examples(remember=true) {
    const s=this.scene;
    if (s.items.some(i=>i.type==='sample')) {
      s.fit(s.items.filter(i=>i.type==='sample'));
      return;
    }
    if (remember) s.remember();
    const area=s.bounds();
    const y=s.items.length ? area.y+area.h+96 : 0;
    const examples=this.introLayout(this.portrait).map(([x,dy,w,h],index)=>({
      id:'sample-'+index,type:'sample',index,x,y:y+dy,w,h
    }));
    s.items.push(...examples);
    if (remember) {
      this.render();
      s.fit(s.items.length===3?s.items:examples);
      this.save();
    }
  }
  migrate(oldId,newId) {
    if (oldId===newId) return;
    const s=this.scene;
    if (s.selected.delete(oldId)) s.selected.add(newId);
    for (const {items} of [s,...s.undo,...s.redo]) {
      for (const item of items) {
        if (item.id===oldId) item.id=newId;
        if (item.parent===oldId) item.parent=newId;
      }
    }
  }
  // Reconcile by stable server ID. A poll never triggers an auto-layout.
  update(jobs) {
    const s=this.scene;
    const previous=this.jobs;
    this.jobs=new Map(jobs.map(job=>[job.taskId||job.id,job]));
    let added;
    for (const [id,job] of this.jobs) {
      if (previous.has(id)) continue;
      if (job.id!==id && previous.has(job.id)) {
        this.migrate(job.id,id);
        this.save(true);
        continue;
      }
      if (s.items.some(i=>i.id===id)) continue;
      if (!this.loaded && this.saved && ['failed','done'].includes(job.phase)) continue;
      let parent=job.parent;
      if (!parent && job.sourceMedia) {
        const match=s.items.find(other=>this.frames.source(other)===job.sourceMedia);
        if (match) parent=match.id;
      }
      const item={id,type:'job',parent,...CanvasFrames.box(job.size || (job.kind==='image'?'1:1':'16:9'))};
      s.place(item);
      for (const history of s.undo) history.items.push({...item});
      added=item;
    }
    if (!this.loaded) return;
    if (added) {
      // Undo can change the layout but must never undo a server submission.
      s.redo=[];
      s.selected=new Set([added.id]);
    }
    this.render();
    if (added) {s.reveal(added,true);this.save(true);}
  }
  placeTask(task) {
    const key=task.id||task.job;
    const s=this.scene,existing=s.items.find(i=>i.id===key);
    // The gallery may know a paused task has completed before its poller does.
    const job=this.jobs.get(key);
    if (!job || (task.url && !job.url) || (task.status==='failed' && job.phase!=='failed'))
      this.includeTask(task);
    if (existing) {
      s.select(key);s.reveal(existing);
    } else {
      if (!s.items.some(i=>i.id===key)) s.add({id:key,type:'job',...CanvasFrames.box(task.size||'1:1')});
      s.select(key);
      s.reveal(s.primary);
    }
    this.save();
    return s.primary;
  }
  render() {
    if (this.composer.editing && !this.scene.items.some(i=>i.id===this.composer.editing)) {
      this.composer.editing=null;this.composer.buttons();
    }
    this.frames.render();
    this.controls();
    this.frames.actions();
    if (!this.q('.mc-layers').hidden) this.layers();
  }
  controls() {
    const scene=this.scene;
    this.q('[data-cmd=undo]').disabled=!scene.undo.length;
    this.q('[data-cmd=redo]').disabled=!scene.redo.length;
    this.q('[data-cmd=arrange]').disabled=scene.items.length<2;
    this.q('.mc-empty').hidden=!!scene.items.length;
    this.classList.toggle('mc-mixed',scene.items.some(i=>i.type!=='sample'));
    this.q('.mc-welcome').hidden=!scene.items.some(i=>i.type==='sample') ||
      scene.items.some(i=>i.type!=='sample') || !!scene.selected.size || !!this.picking;
    const wait=[...this.jobs.values()].filter(j=>!['done','failed','paused'].includes(j.phase)).length;
    this.q('.mc-count').hidden=!wait;
    this.q('.mc-count').textContent=wait+' 项进行中';
  }
  positionItems() { this.frames.position(); }
  selectionChanged() {
    this.frames.position();
    this.frames.actions();
    this.controls();
    this.layerSelection();
  }
  positionActions() {
    const s=this.scene,bar=this.q('.mc-floating');
    if (!s || !s.selected.size || bar.hidden) return;
    const rect=s.bounds(s.items.filter(i=>s.selected.has(i.id)));
    const {clientWidth:w,clientHeight:h}=s.view;
    const left=s.x+rect.x*s.zoom,top=s.y+rect.y*s.zoom;
    const right=left+rect.w*s.zoom,bottom=top+rect.h*s.zoom;
    bar.style.visibility=(!w || !h || top>h || left>w || right<0 || bottom<0)?'hidden':'';
    const bw=bar.offsetWidth,bh=bar.offsetHeight;
    let x=(w-bw)/2,y=h-bh-58;
    if (w>=600 && h>380) {
      // Prefer above the selection, then below or beside it. Avoid obscuring
      // another frame when an equally close empty region is available.
      const desired=(left+right-bw)/2;
      const candidates=[[desired,top-bh-34],[desired,bottom+14],
        [right+16,(top+bottom-bh)/2],[left-bw-16,(top+bottom-bh)/2]];
      let least=Infinity;
      for (const [cx,cy] of candidates) {
        const py=CanvasUI.clamp(cy,58,h-bh-58);
        const px=CanvasUI.clamp(cx,Math.abs(py+bh/2-h/2)<145?76:8,w-bw-8);
        let area=0;
        for (const i of s.items) {
          const l=s.x+i.x*s.zoom,t=s.y+i.y*s.zoom;
          const dx=Math.min(l+i.w*s.zoom+4,px+bw)-Math.max(px,l-4);
          const dy=Math.min(t+i.h*s.zoom+4,py+bh)-Math.max(py,t-30);
          if (dx>0 && dy>0) area+=dx*dy*(s.selected.has(i.id)?2:1);
        }
        if (area<least) {least=area;x=px;y=py;}
        if (!area) break;
      }
    } else if (w>=600) {
      x=Math.max(x,180);
      y=h-bh-10;
    }
    bar.style.left=x+'px';bar.style.top=y+'px';
  }
  activate(item) {
    if (item.type==='sample') this.composer.starter(item.index);
  }
  openPanel() {
    this.classList.remove('mc-collapsed');
    this.classList.toggle('mc-open',this.compact);
    this.q('.mc-shade').hidden=!this.compact;
    this.q('.mc-space').inert=this.q('.mc-mobile').inert=this.compact;
    this.q('.mc-fields').scrollTop=0;
  }
  collapseMobile() { if (this.compact) this.collapse(); }
  collapse() {
    this.classList.toggle('mc-collapsed',!this.compact);
    this.classList.remove('mc-open');
    this.q('.mc-space').inert=this.q('.mc-mobile').inert=false;
    this.q('.mc-shade').hidden=true;
    if (this.composer.form.contains(document.activeElement)) document.activeElement.blur();
  }
  toast(message) {
    window.clearTimeout(this.tipTimer);
    const el=this.q('.mc-callout');
    el.hidden=false;el.textContent=message;
    this.tipTimer=setTimeout(()=>{
      if (this.picking) this.pickMode(true);
      else el.hidden=true;
    },2800);
  }
  pickMode(enable) {
    clearTimeout(this.tipTimer);
    this.picking=enable;
    this.classList.toggle('mc-picking',enable);
    this.q('[data-cmd=pick]').setAttribute('aria-pressed',String(enable));
    const el=this.q('.mc-callout');
    el.hidden=!enable;
    if (enable) {
      this.closeMenus();
      this.collapseMobile();
      this.scene.changeTool('pointer');
      this.scene.select(null);
      el.innerHTML='点选一张图片作为参考 '+CanvasUI.button('cancel-pick','close','取消选择');
    }
    this.controls();
  }
  pick(item) {
    if (this.frames.details(item).kind!=='image' || !this.frames.source(item)) {
      this.toast('请选择一张已就绪的图片');return;
    }
    this.scene.select(item.id);
    this.composer.reference(item);
  }
  closeMenus() { for (const el of this.querySelectorAll('.mc-popover')) el.hidden=true; }
  layerSelection() {
    if (this.q('.mc-layers').hidden) return;
    const {items,selected}=this.scene;
    for (const b of this.querySelectorAll('.mc-layer-list button')) {
      b.classList.toggle('chosen',selected.has(b.dataset.id));
      b.setAttribute('aria-pressed',String(selected.has(b.dataset.id)));
    }
    this.q('[data-cmd=to-front]').disabled=items.slice(-selected.size).every(i=>selected.has(i.id))||!selected.size;
    this.q('[data-cmd=to-back]').disabled=items.slice(0,selected.size).every(i=>selected.has(i.id));
  }
  layers() {
    const out=this.q('.mc-layer-list');
    const list=[...this.scene.items].reverse().map(item=>{
      const button=document.createElement('button');
      button.type='button';
      button.dataset.id=item.id;
      const info=this.frames.details(item);
      button.innerHTML=CanvasUI.icon(item.type==='note'?'note':item.type==='draft'?'board':info.kind||'image')+'<span></span>';
      button.querySelector('span').textContent=this.frames.title(item);
      const src=this.frames.source(item);
      if (src) {
        const thumb=document.createElement('img');
        thumb.alt='';thumb.loading='lazy';thumb.src=src+(info.kind==='video'?'/thumbnail':'');
        thumb.onerror=()=>thumb.remove();
        button.querySelector('svg').replaceWith(thumb);
      }
      button.onclick=e=>{
        this.scene.select(item.id,e.shiftKey);this.scene.reveal(item);this.save();
        if (this.compact || this.picking) this.closeMenus();
        if (this.picking) this.pick(item);
      };
      return button;
    });
    out.replaceChildren(...list);
    if (!list.length) out.textContent='尚未添加素材';
    this.layerSelection();
  }
  showDialog(title,content,confirm,label='确认') {
    const dialog=this.q('.mc-dialog');
    dialog.querySelector('strong').textContent=title;
    dialog.querySelector('.mc-dialog-body').replaceChildren(content);
    const go=dialog.querySelector('[data-cmd=confirm]');
    go.hidden=!confirm;
    go.textContent=label;
    dialog.querySelector('footer').hidden=!confirm;
    this.accept=confirm;
    dialog.showModal();
  }
  confirm(title,message,action) {
    const text=document.createElement('p');text.textContent=message;
    this.showDialog(title,text,action);
  }
  edit(title,value,limit,callback) {
    const text=document.createElement('textarea');
    text.maxLength=limit;text.value=value;text.setAttribute('aria-label',title);
    this.showDialog(title,text,()=>callback(text.value),'完成');
    text.focus();
  }
  ideas() {
    const list=document.createElement('div');
    list.className='mc-ideas';
    CanvasUI.samples.forEach((sample,i)=>{
      const b=document.createElement('button');b.type='button';
      const img=document.createElement('img');img.src=sample.src;img.alt=sample.title;
      const p=document.createElement('span');
      p.textContent=this.composer.kind==='video'?sample.motion:sample.prompt;
      b.append(img,p);
      b.onclick=()=>{ this.q('.mc-dialog').close();this.composer.starter(i,true); };
      list.append(b);
    });
    this.showDialog('选择一个提示词',list);
  }
  help() {
    const list=document.createElement('div');
    list.className='mc-help';
    for (const [title,key] of [
      ['选中素材，再使用上方工具','V'],['拖动空白区域平移','空格 + 拖动 / H'],
      ['缩放画布','滚轮 / 双指缩放'],['适应画布 · 实际大小','0 · 1'],
      ['多选素材','Shift + 点选 / 拖出选框'],['全选素材','Ctrl / ⌘ A'],
      ['查看原图或播放视频','双击素材'],
      ['导入图片 · 添加便签','I · N'],['撤销 · 重做排版','Ctrl / ⌘ Z · ⇧ Z'],
      ['从画布移除，不删除作品','Delete'],['提交生成','Ctrl / ⌘ Enter']
    ]) {
      const row=document.createElement('div'), k=document.createElement('kbd');
      row.textContent=title;k.textContent=key;row.append(k);list.append(row);
    }
    const p=document.createElement('p');
    p.textContent='画布布局、草稿和导入的图片先保存在当前浏览器，并同步到当前登录账号。生成任务与作品保存在服务器。';
    list.append(p);
    this.showDialog('画布操作指南',list);
  }
  command(cmd,item=this.scene.primary) {
    const s=this.scene,c=this.composer,f=this.frames;
    if (!['layers','options','to-front','to-back'].includes(cmd)) this.closeMenus();
    if (this.picking && !['pick','cancel-pick','fit','plus','minus','reset','layers'].includes(cmd)) this.pickMode(false);
    switch(cmd) {
      case 'undo': case 'redo': s.history(cmd); break;
      case 'hand': case 'pointer': s.changeTool(cmd); break;
      case 'plus': case 'minus': case 'reset': s.changeZoom(cmd==='reset'?1:s.zoom*(cmd==='plus'?1.2:1/1.2));break;
      case 'fit': s.fit();this.save();break;
      case 'focus': s.fit(s.items.filter(i=>s.selected.has(i.id)));this.save();break;
      case 'arrange': s.arrange();this.toast('已自动排列，可撤销');break;
      case 'tidy': s.arrange(true,s.items.filter(i=>s.selected.has(i.id)));this.toast('已排列所选素材，可撤销');break;
      case 'to-front': case 'to-back': s.reorder(cmd==='to-front');break;
      case 'note': this.edit('添加便签','',600,text=>{
        if (text.trim()) s.add({id:CanvasUI.uid(),type:'note',text:text.trim(),w:264,h:178});
      });break;
      case 'edit-note': this.edit('编辑便签',item.text,600,text=>{
        if (!text.trim()) return;
        s.remember();item.text=text.trim();this.render();this.save();
      });break;
      case 'rename': {
        const input=this.q('.mc-name');
        input.hidden=false;
        this.q('.mc-title button').hidden=true;
        input.focus();input.select();
        break;
      }
      case 'layers': case 'options': {
        const menu=this.q('.mc-'+cmd), opening=menu.hidden;
        this.closeMenus();menu.hidden=!opening;
        if (cmd==='layers') this.layers();
        break;
      }
      case 'remove': {
        const ids=new Set(s.selected);
        s.remove(ids);this.toast('已从画布移除，可撤销');break;
      }
      case 'clear-board': if (s.items.length) this.confirm('清空当前画布？','将移除画布上的所有内容，任务和作品仍保留在服务器上。',()=>s.remove(new Set(s.items.map(i=>i.id))));break;
      case 'examples': this.examples();break;
      case 'dismiss-examples': s.remove(new Set(s.items.filter(i=>i.type==='sample').map(i=>i.id)));break;
      case 'active': {
        const job=[...this.jobs.values()].find(j=>!['failed','done','paused'].includes(j.phase));
        if (job) this.placeTask({...job,id:job.taskId||job.id});
        break;
      }
      case 'help': this.help();break;
      case 'upload': case 'add': c.choose(cmd==='add');break;
      case 'pick': this.pickMode(!this.picking);break;
      case 'cancel-pick': this.pickMode(false);this.openPanel();break;
      case 'clear': c.clearRef();break;
      case 'image': case 'video': c.mode(cmd);break;
      case 'mobile-image': case 'mobile-video': c.mode(cmd.slice(7));this.openPanel();break;
      case 'open-panel': this.openPanel();break;
      case 'collapse': this.collapse();break;
      case 'write': this.edit('编辑提示词',c.current.prompt,4000,value=>c.prompt(value));break;
      case 'shots': c.shots();break;
      case 'ideas': this.ideas();break;
      case 'draft': c.draft();break;
      case 'edit-draft': c.editDraft(item);break;
      case 'refresh': c.checkReady();break;
      case 'preview': if (item) {
        s.select(item.id);
        f.preview(item);
      }break;
      case 'close': this.q('.mc-lightbox').close();break;
      case 'cancel': this.q('.mc-dialog').close();break;
      case 'confirm': this.q('.mc-dialog').close();this.accept?.();break;
      case 'retry-media': f.nodes.get(item.id).signature='';this.render();break;
      case 'capture': f.capture(item);break;
      case 'download': f.download(item);break;
      case 'download-selected': f.downloadSelected();break;
      case 'compare': if (item) f.compare(item);break;
      case 'extend-video': c.extend(item);break;
      case 'resubmit': {
        const job=this.jobs.get(item?.id);
        if (job) this.onAction('resubmit', job);
        break;
      }
      case 'animate': case 'reference': c.reference(item,cmd==='animate');break;
      case 'revise': c.revise(item);break;
      case 'revise-video': c.revise(item);break;
      case 'reuse': c.reuse(f.details(item));break;
      case 'info': case 'pause': case 'resume': {
        const job=this.jobs.get(item?.id);
        if (job && (cmd!=='info' || job.detail)) this.onAction(cmd,job);
        break;
      }
    }
  }
  bind() {
    this.events=new AbortController();
    const options={signal:this.events.signal};
    const s=this.scene;
    matchMedia('(max-width: 900px)').addEventListener('change',()=>{
      this.classList.remove('mc-open','mc-collapsed');
      this.q('.mc-shade').hidden=true;
      this.q('.mc-space').inert=this.q('.mc-mobile').inert=false;
    },options);
    this.onclick=e=>{
      const button=e.target.closest('button[data-cmd]');
      if (button) this.command(button.dataset.cmd,button.closest('.mc-card')?.item);
      else if (e.target.matches('dialog')) e.target.close();
      else if (!e.target.closest('.mc-popover')) this.closeMenus();
    };
    const name=this.q('.mc-name');
    name.onblur=()=>{
      this.setTitle(name.value);
      name.hidden=true;this.q('.mc-title button').hidden=false;this.save();
    };
    name.onkeydown=e=>{
      if (e.isComposing) return;
      if (e.key==='Escape') name.value=this.titleText;
      if (['Enter','Escape'].includes(e.key)) name.blur();
    };
    const inBoard=()=>!this.hidden && !this.inert && this.clientWidth && !document.querySelector('dialog[open]');
    const textInput=e=>e.target.closest('input,textarea,select,[contenteditable]');
    window.addEventListener('keydown',e=>{
      if (!inBoard() || e.defaultPrevented || e.isComposing || textInput(e)) return;
      const key=e.key.toLowerCase();
      if (key==='escape') {
        this.pickMode(false);this.closeMenus();this.collapseMobile();s.select(null);s.changeTool('pointer');return;
      }
      if (this.compact && this.classList.contains('mc-open')) return;
      if (!s.atRest) return;
      if ((e.ctrlKey||e.metaKey) && key==='z') {
        e.preventDefault();s.history(e.shiftKey?'redo':'undo');return;
      }
      if ((e.ctrlKey||e.metaKey) && key==='a') {
        e.preventDefault();s.selected=new Set(s.items.map(i=>i.id));this.selectionChanged();return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (key===' ' && !e.target.closest('button,a')) {
        e.preventDefault();s.space=true;s.view.classList.add('mc-pan');return;
      }
      const dir={arrowright:[1,0],arrowleft:[-1,0],arrowup:[0,-1],arrowdown:[0,1]}[key];
      if (dir) {
        e.preventDefault();s.autoFit=false;
        if (s.selected.size) {
          if (!e.repeat) s.remember();
          for (const i of s.items) if (s.selected.has(i.id)) {
            i.x+=dir[0]*(e.shiftKey?10:1);i.y+=dir[1]*(e.shiftKey?10:1);
          }
          this.positionItems();this.controls();
        } else {s.x-=dir[0]*46;s.y-=dir[1]*46;s.paint();}
        this.save();return;
      }
      const cmd={v:'pointer',h:'hand',i:'upload',n:'note','0':'fit','1':'reset','=':'plus','+':'plus',
        '-':'minus','?':'help',delete:'remove',backspace:'remove'}[key];
      if (cmd && !e.repeat) { e.preventDefault();this.command(cmd); }
    },options);
    const release=()=>{s.space=false;s.view.classList.remove('mc-pan');};
    window.addEventListener('keyup',e=>{if(e.key===' ')release();},options);
    window.addEventListener('blur',release,options);
    window.addEventListener('paste',e=>{
      if (!inBoard() || !e.clipboardData?.files?.length) return;
      e.preventDefault();this.composer.importImage(e.clipboardData.files[0],!!e.target.closest('.mc-dock'));
    },options);
    window.addEventListener('pagehide',()=>this.storage?.flush(),options);
    document.addEventListener('visibilitychange',()=>{
      if (document.hidden) this.storage?.flush();
      else if (this.loaded && this.composer.ready===false) this.composer.checkReady();
    },options);
    this.ondragover=e=>{
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      this.q('.mc-drop').hidden=!!e.target.closest('.mc-dock');
    };
    this.ondragleave=e=>{if (!this.contains(e.relatedTarget)) this.q('.mc-drop').hidden=true;};
    this.ondrop=async e=>{
      e.preventDefault();this.q('.mc-drop').hidden=true;
      const ref=!!e.target.closest('.mc-dock');
      const files=[...e.dataTransfer.files].slice(0,ref?1:12);
      const point=s.world(e.clientX,e.clientY);
      for(const file of files) await this.composer.importImage(file,ref,!ref && files.length===1?point:null);
    };
    this.q('.mc-view').addEventListener('contextmenu',e=>{if (e.target.closest('.mc-card'))e.preventDefault();});
  }
}
customElements.define('creation-board',CreationBoard);
