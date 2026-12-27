// A task, local draft, uploaded reference or starter print occupies one frame.
// Decorations stay outside the artwork so that a portrait stays a portrait.
class CanvasFrames {
  nodes = new Map();
  urls = new Map();
  constructor(board) { this.board=board; }
  static box(size) {
    const [w,h]=(CanvasUI.dimensions.includes(size)?size:'1:1').split(':').map(Number);
    const scale=380/Math.max(w,h);
    return {w:w*scale,h:h*scale};
  }
  source(item) {
    if (item.type==='sample') return CanvasUI.samples[item.index]?.src;
    if (item.type==='asset') {
      if (!(item.file instanceof Blob)) return;
      if (!this.urls.has(item.file)) this.urls.set(item.file,URL.createObjectURL(item.file));
      return this.urls.get(item.file);
    }
    return this.board.jobs.get(item.id)?.url || item.url;
  }
  releaseUnused() {
    if (!this.urls.size) return;
    const {scene,composer,jobs}=this.board;
    const used=new Set();
    const keep=item=>{used.add(item.file);used.add(item.ref?.file);};
    for (const state of [scene,...scene.undo,...scene.redo]) state.items.forEach(keep);
    Object.values(composer.drafts).forEach(keep);
    jobs.forEach(keep);
    for (const [file,url] of this.urls) if (!used.has(file)) {
      URL.revokeObjectURL(url);
      this.urls.delete(file);
    }
  }
  details(item) {
    if (item.type==='sample') return {...CanvasUI.samples[item.index],kind:'image'};
    if (item.type==='job') return this.board.jobs.get(item.id) || {};
    return item;
  }
  title(item) {
    const info=this.details(item);
    if (item.name) return item.name;
    if (item.type==='sample') return info.title;
    if (item.type==='note') return item.text.slice(0,24).split('\n')[0]||'便签';
    const title=(info.prompt||'').trim().replace(/\s+/g,' ');
    return title.slice(0,28) || (info.kind==='video'?'视频':'图片');
  }
  phase(job) {
    return {connecting:'正在提交',submitted:'已提交',queued:'排队中',generating:'生成中',
      retrying:'重新连接',paused:'已暂停查询',failed:'未完成',done:'已完成'}[job.phase] || '待同步';
  }
  render() {
    this.releaseUnused();
    const {scene}=this.board;
    const keep=new Set(scene.items.map(i=>i.id));
    for (const [key,node] of this.nodes) {
      if (!keep.has(key)) { node.remove();this.nodes.delete(key); }
    }
    for (const item of scene.items) {
      let node=this.nodes.get(item.id);
      if (!node) {
        node=document.createElement('article');
        node.className='mc-card';
        node.tabIndex=0;
        scene.plane.append(node);
        this.nodes.set(item.id,node);
      }
      const job=this.details(item);
      const title=this.title(item);
      const signature=JSON.stringify([item.type,item.index,item.name,job.phase,job.url,job.error,
        job.canPause,job.canResume,job.detail,job.size,job.duration,title,item.text,item.prompt,
        item.ref?.id,item.unconfirmed,job.kind,job.waitReason,job.queueAhead,job.sourceMedia]);
      node.item=item;
      if (signature!==node.signature) {
        node.signature=signature;
        this.draw(node,item,job,title);
      }
    }
    this.position();
    this.tick();
  }
  draw(node,item,job,title) {
    const {icon,button:b}=CanvasUI;
    const isVideo=job.kind==='video', task=item.type==='job', note=item.type==='note';
    const ready=!task || (job.phase==='done' && job.url);
    const draft=item.type==='draft';
    const type=note?'note':draft?'board':isVideo?'video':'image';
    node.className='mc-card mc-'+item.type;
    node.dataset.kind=job.kind||'note';
    if (task) node.dataset.phase=job.phase;
    if (item.type==='sample') node.dataset.example=item.index;
    node.setAttribute('aria-label',title+' '+(task?this.phase(job):''));
    node.innerHTML=`
      <div class="mc-meta">${icon(type)}<b></b><small></small></div>
      <div class="mc-stage"></div>
      <div class="mc-corners">${['tl','tr','bl','br'].map(h=>'<i data-handle="'+h+'"></i>').join('')}</div>`;
    node.querySelector('b').textContent=title;
    if (item.type==='sample') {
      const tag=document.createElement('em');
      tag.textContent='示例';
      node.querySelector('b').after(tag);
    }
    const meta=node.querySelector('small');
    meta.textContent=note?'':(draft?(item.unconfirmed?'待确认 · ':'草稿 · '):'')+
      (isVideo?(job.duration||6)+' 秒 · ':'')+(job.size||'');
    const stage=node.querySelector('.mc-stage');
    if (note) {
      const text=document.createElement('div');
      text.className='mc-note-body';
      text.textContent=item.text;
      stage.append(text);
    } else if (draft) {
      stage.innerHTML='<div class="mc-brief"><b>'+icon(isVideo?'video':'image')+(isVideo?'视频':'图片')+'草稿</b><p></p></div>';
      stage.querySelector('p').textContent=item.prompt;
      const src=item.ref && this.source(item.ref);
      if (src) {
        const img=document.createElement('img');
        img.className='mc-ghost';
        img.alt='草稿参考图';img.src=src;
        img.draggable=false;
        img.onerror=()=>img.remove();
        stage.prepend(img);
      }
    } else if (ready) {
      const art=document.createElement('img');
      art.draggable=false;
      art.alt=title;
      art.className='mc-art';
      art.decoding='async';
      art.loading='eager';
      art.onerror=()=>{
        if (!stage.contains(art)) return;
        // A missing poster should never prevent playback of the original.
        if (isVideo) { art.remove();return; }
        stage.replaceChildren();
        stage.innerHTML=b('retry-media','reset',isVideo?'重试封面':'重试预览',true);
      };
      art.src=this.source(item)+(isVideo?'/thumbnail':'');
      stage.append(art);
      if (isVideo) stage.insertAdjacentHTML('beforeend',b('preview','play','播放视频'));
      else stage.insertAdjacentHTML('beforeend',b('preview','expand','查看大图'));
    } else {
      const active=job.phase && !['done','failed','paused'].includes(job.phase);
      const label=this.phase(job);
      const action=job.canPause?b('pause','pause','暂停查询',true):
        job.canResume?b('resume','play','继续查询',true):job.phase==='failed'?
          b('resubmit','reset','重新提交',true)+b('reuse','edit','重新编辑',true):'';
      stage.innerHTML=`<div class="mc-state"><div class="mc-placeholder">
         ${active?'<i class="mc-breathe"></i>':icon(job.phase==='paused'?'pause':'info')}
         <span role="status">${label}</span><span class="mc-time"></span>
         <small></small>${action}</div></div>`;
      const hint=stage.querySelector('small');
      hint.textContent=job.error||job.waitReason||({queued:'等待可用资源',generating:'可以继续编辑画布',retrying:'仅重新查询，不重复提交',
        paused:'任务仍可能在运行',done:'请打开任务详情查看'}[job.phase]||'');
      hint.title=hint.textContent;
    }
    node.ondblclick=e=>{
      if (e.target.closest('button') || this.board.picking) return;
      this.board.command(note?'edit-note':draft?'edit-draft':ready?'preview':'info',node.item);
    };
    node.onkeydown=e=>{
      if (e.target!==node || e.key!=='Enter') return;
      e.preventDefault();
      this.board.scene.select(item.id);
      this.board.scene.reveal(node.item);
      this.board.activate(node.item);
    };
    node.onfocus=e=>{
      if (e.target===node && node.matches(':focus-visible')) {
        this.board.scene.select(item.id);
        this.board.scene.reveal(node.item);
      }
    };
  }
  tick() {
    if (document.hidden || !this.board.scene.view.clientWidth) return;
    for (const [id,node] of this.nodes) {
      if (!node.dataset.phase) continue;
      const job=this.board.jobs.get(id), time=node.querySelector('.mc-time');
      if (job?.startedAt && time) {
        const value=CanvasUI.clock((job.finishedAt||Date.now())-job.startedAt);
        if (time.textContent!==value) time.textContent=value;
      }
    }
  }
  position() {
    const {items,selected}=this.board.scene;
    const all=new Map(items.map(i=>[i.id,i]));
    const links=[];
    items.forEach((item,index)=>{
      const node=this.nodes.get(item.id);
      if (!node) return;
      const {x,y,w,h}=item;
      Object.assign(node.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
      node.style.setProperty('--mc-layer',String(index+1));
      node.style.setProperty('--mc-handles',String(items.length+1));
      node.classList.toggle('mc-selected',selected.has(item.id));
      const parent=all.get(item.parent);
      if (!parent || parent===item) return;
      const ax=parent.x+parent.w/2,ay=parent.y+parent.h/2,bx=x+w/2,by=y+h/2;
      const vertical=Math.abs(by-ay)-(parent.h+h)/2>Math.abs(bx-ax)-(parent.w+w)/2;
      const line=document.createElementNS('http://www.w3.org/2000/svg','path');
      if (vertical) {
        const from=parent.y+(by>ay?parent.h:0),to=y+(by>ay?0:h),mid=(from+to)/2;
        line.setAttribute('d',`M${ax} ${from} C${ax} ${mid} ${bx} ${mid} ${bx} ${to}`);
      } else {
        const from=parent.x+(bx>ax?parent.w:0),to=x+(bx>ax?0:w),mid=(from+to)/2;
        line.setAttribute('d',`M${from} ${ay} C${mid} ${ay} ${mid} ${by} ${to} ${by}`);
      }
      line.classList.toggle('active',selected.has(item.id)||selected.has(parent.id));
      links.push(line);
    });
    this.board.querySelector('.mc-links').replaceChildren(...links);
    this.board.positionActions();
  }
  actions() {
    const bar=this.board.querySelector('.mc-floating');
    const {scene,composer}=this.board, item=scene.primary;
    const b=CanvasUI.button;
    if (!item) {bar.hidden=true;bar.replaceChildren();return;}
    const job=this.details(item);
    const ready=item.type==='sample'||item.type==='asset'||(job.phase==='done'&&job.url);
    const canWrite=composer.allowed.image||composer.allowed.video;
    const parts=[];
    if (scene.selected.size>1) {
      parts.push('<span>已选 '+scene.selected.size+' 项</span>',
        b('focus','fit','适应所选'),b('tidy','grid','排列所选',true));
      const readySelected=[...scene.selected].map(id=>scene.items.find(i=>i.id===id)).filter(item=>{
        if (!item) return false;
        const info=this.details(item);
        return item.type==='sample'||item.type==='asset'||(info.phase==='done'&&info.url);
      });
      if (readySelected.length) parts.push(b('download-selected','download','下载所选',true));
    }
    else if (item.type==='note') parts.push(b('edit-note','pencil','编辑便签',true),b('reuse','edit','填入提示词',true));
    else if (item.type==='draft') parts.push(b('edit-draft','edit','编辑草稿',true));
    else {
      if (ready && job.kind==='image') {
        if (composer.allowed.image) parts.push(b('revise','edit','修改图片',true));
        if (canWrite) parts.push(b('reference','target','用作参考',true));
        if (composer.allowed.video) parts.push(b('animate','video','转视频',true));
      }
      if (ready && job.kind==='video' && canWrite) {
        parts.push(b('preview','camera','播放与取帧',true));
        if (composer.allowed.video) parts.push(b('revise-video','edit','修改视频',true));
        if (composer.allowed.video) parts.push(b('extend-video','video','续拍',true));
      }
      if (ready && (job.sourceMedia || item.parent))
        parts.push(b('compare','expand','对照原作',true));
      if (job.prompt && composer.allowed[job.kind])
        parts.push(job.phase==='failed'?b('resubmit','reset','重新提交',true)+b('reuse','edit','重新编辑',true):b('reuse','copy','复用提示词'));
      if (ready) {
        if (job.kind!=='video'||!canWrite) parts.push(b('preview','expand','预览'));
        parts.push(b('download','download','下载'));
      }
      if (job.detail) parts.push(b('info','info','查看任务详情'));
      if (job.canPause) parts.push(b('pause','pause','暂停查询',true));
      if (job.canResume) parts.push(b('resume','play','继续查询',true));
    }
    parts.push('<i></i>',b('remove','remove','从画布移除'));
    const html=parts.join('');
    if (bar.markup!==html) { bar.innerHTML=html;bar.markup=html; }
    if (!bar.firstChild) bar.innerHTML=html;
    bar.hidden=false;
    this.board.positionActions();
  }
  async preview(item) {
    const {board}=this;
    const dialog=board.querySelector('.mc-lightbox');
    const info=this.details(item), video=info.kind==='video';
    if (!this.source(item)) return;
    const media=document.createElement(video?'video':'img');
    if (video) { media.controls=true; media.playsInline=true; media.autoplay=true; }
    else media.alt=this.title(item);
    media.src=this.source(item);
    media.onerror=()=>{
      if (media.isConnected) dialog.querySelector('.mc-media').textContent='暂时无法读取原件。';
    };
    dialog.querySelector('.mc-media').replaceChildren(media);
    dialog.querySelector('strong').textContent=this.title(item);
    const b=CanvasUI.button;
    dialog.querySelector('footer').innerHTML=(video?b('capture','camera','取当前帧到画布',true):'')+
      b('download','download','下载',true);
    if (video) {
      const capture=dialog.querySelector('[data-cmd=capture]');
      const sync=()=>{ capture.disabled=media.readyState<2 || media.seeking; };
      media.onloadeddata=media.onseeking=media.onseeked=sync;
      sync();
    }
    dialog.onclose=()=>{
      if (video) media.pause();
      media.onerror=null;
      media.removeAttribute('src');
      dialog.querySelector('.mc-media').replaceChildren();
    };
    dialog.showModal();
  }
  capture(item) {
    const dialog=this.board.querySelector('.mc-lightbox'), video=dialog.querySelector('video');
    if (!video || video.readyState<2) return;
    video.pause();
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,1920/Math.max(video.videoWidth,video.videoHeight));
    canvas.width=video.videoWidth*scale;canvas.height=video.videoHeight*scale;
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
    const title='视频取帧 '+CanvasUI.clock(video.currentTime*1000);
    canvas.toBlob(blob=>{
      if (!dialog.open || !video.isConnected) return;
      if (!blob) {
        dialog.querySelector('strong').textContent='当前画面无法保存，请尝试其他时间点。';return;
      }
      dialog.close();
      this.board.composer.importImage(blob,false,null,title,item.id);
    },'image/jpeg',.92);
  }
  download(item) {
    const url=this.source(item);
    if (!url) return;
    const a=document.createElement('a');
    a.href=url;
    a.download=item.type==='sample'?this.title(item)+'.webp':item.type==='asset'?
      (item.file.name||'frame.jpg'):'';
    a.click();
  }
  downloadSelected() {
    const items=this.board.scene.items.filter(item=>this.board.scene.selected.has(item.id));
    let count=0;
    for (const item of items) {
      const info=this.details(item);
      if (!(item.type==='sample'||item.type==='asset'||(info.phase==='done'&&info.url))) continue;
      this.download(item);
      count++;
    }
    this.board.toast(count?('已开始下载 '+count+' 个作品'):'所选内容里没有可下载的成品');
  }
  sourceItem(item) {
    const job=this.details(item);
    const source=job.sourceMedia;
    if (source) {
      const match=this.board.scene.items.find(other=>{
        const url=this.source(other);
        return url===source || (url && url.replace(/\/thumbnail$/,'')===source);
      });
      if (match) return match;
      return {id:'source-'+item.id, type:'job', url:source, kind:source.endsWith('.mp4')||source.endsWith('.webm')?'video':'image'};
    }
    return this.board.scene.items.find(other=>other.id===item.parent) || null;
  }
  async compare(item) {
    const source=this.sourceItem(item);
    const resultUrl=this.source(item);
    if (!resultUrl) return this.board.toast('还没有可对照的成品');
    const dialog=this.board.querySelector('.mc-lightbox');
    const wrap=document.createElement('div');
    wrap.className='mc-compare';
    const add=(label,url,kind)=>{
      const figure=document.createElement('figure');
      const caption=document.createElement('figcaption');
      caption.textContent=label;
      const media=document.createElement(kind==='video'?'video':'img');
      if (kind==='video') { media.controls=true; media.playsInline=true; }
      media.src=url;
      figure.append(media,caption);
      wrap.append(figure);
    };
    const sourceUrl=source ? (this.source(source) || source.url) : '';
    if (sourceUrl) add('原作', sourceUrl, this.details(source).kind || source.kind);
    else wrap.append(Object.assign(document.createElement('p'),{textContent:'找不到原作文件，仍显示这次的结果。'}));
    add('这次的结果', resultUrl, this.details(item).kind);
    dialog.querySelector('.mc-media').replaceChildren(wrap);
    dialog.querySelector('strong').textContent='对照原作与结果';
    dialog.querySelector('footer').innerHTML=CanvasUI.button('download','download','下载结果',true);
    dialog.onclose=()=>{
      wrap.querySelectorAll('video').forEach(video=>video.pause());
      dialog.querySelector('.mc-media').replaceChildren();
    };
    dialog.showModal();
  }
}
