// The composer only submits on an explicit Generate action. Drafts and references
// can be prepared, rearranged and previewed even with no Muse provider connected.
class CanvasComposer {
  drafts={image:{prompt:'',size:'1:1'},video:{prompt:'',size:'16:9',duration:6}};
  allowed={image:true,video:true};
  roles={
    start:'以 @Image1 作为视频起始画面。',
    subject:'沿用 @Image1 中的主体，保持外观、颜色与细节一致。',
    style:'参考 @Image1 的配色、光线与画面质感，按描述重新构图。'
  };
  kind='image';
  constructor(board) {
    this.board=board;
    this.form=board.querySelector('.mc-dock');
    this.q=sel=>this.form.querySelector(sel);
    this.text=this.q('textarea');
    this.duration=this.q('.mc-duration');
    this.range=this.q('[type=range]');
    this.upload=this.q('[type=file]');
    for (const b of this.form.querySelectorAll('[data-role]')) b.onclick=()=>this.role(b.dataset.role);
    this.upload.onchange=()=>{
      this.importImage(this.upload.files[0],this.asReference);
      this.upload.value='';
    };
    this.text.oninput=()=>{
      this.current.prompt=this.text.value;
      this.current.starter=false;
      this.warn(); this.count(); board.save();
    };
    this.form.onsubmit=e=>{e.preventDefault();this.submit();};
    this.form.onkeydown=e=>{
      if (e.key==='Enter' && (e.ctrlKey||e.metaKey) && !e.isComposing) {
        e.preventDefault();
        if (!e.repeat) this.submit();
      }
    };
    this.range.oninput=this.duration.onchange=e=>{
      this.current.duration=Number(e.target.value);
      this.setTime();board.save();
    };
    this.q('kbd').textContent=/Mac|iPad|iPhone/.test(navigator.platform)?'⌘ ↵':'Ctrl ↵';
    this.mode('image',false);
  }
  get current() { return this.drafts[this.kind]; }
  get editing() { return this.current.editing; }
  set editing(value) { this.current.editing=value; }
  refList(draft=this.current) {
    if (Array.isArray(draft?.refs) && draft.refs.length) return draft.refs;
    return draft?.ref ? [draft.ref] : [];
  }
  setRefs(list) {
    this.current.refs=list;
    this.current.ref=list[0]||null;
  }
  restore(saved) {
    if (saved?.drafts?.image && saved.drafts.video) this.drafts=saved.drafts;
    for (const draft of Object.values(this.drafts)) {
      if (!draft.refs && draft.ref) draft.refs=[draft.ref];
    }
    const kind=this.allowed[saved?.kind]?saved.kind:(this.allowed.image?'image':'video');
    this.mode(kind,false);
  }
  permissions(image,video) {
    this.allowed={image,video};
    for (const k of ['image','video']) {
      this.q('[data-cmd='+k+']').disabled=!this.allowed[k];
      this.board.querySelector('[data-cmd=mobile-'+k+']').disabled=!this.allowed[k];
    }
    this.q('.mc-permission').hidden=image||video;
    this.mode(!this.allowed[this.kind] && (image||video)?(image?'image':'video'):this.kind,false);
  }
  mode(kind,save=true) {
    if (save && !this.allowed[kind]) return this.board.toast('该功能尚未开通');
    this.kind=kind;
    const video=kind==='video';
    const draft=this.current;
    if (!this.board.scene.items.some(i=>i.id===this.editing)) this.editing=null;
    this.warn();
    this.form.dataset.mode=kind;
    for (const b of this.form.querySelectorAll('.mc-modes button')) b.setAttribute('aria-pressed',String(b.dataset.cmd===kind));
    this.q('.mc-model strong').textContent=video?'Muse Video 2':'Muse Image 2';
    this.q('.mc-timing').hidden=!video;
    this.q('[data-cmd=shots]').hidden=!video;
    this.q('.mc-submit span').textContent=video?'生成视频':'生成图片';
    this.text.placeholder=video?'描述主体动作、镜头运动和声音…':'描述画面中的主体、环境和光线…';
    this.text.value=draft.prompt;
    this.q('.mc-ratios').replaceChildren();
    for(const size of CanvasUI.dimensions.slice(0,video?6:5)) {
      const [x,y]=size.split(':').map(Number);
      const b=document.createElement('button');
      b.type='button';b.dataset.ratio=size;
      const shape=document.createElement('i');
      shape.style.width=(20*x/Math.max(x,y))+'px';
      shape.style.height=(20*y/Math.max(x,y))+'px';
      const label=document.createElement('span');
      label.textContent=size;
      b.append(shape,label);
      b.setAttribute('aria-label',size);
      b.onclick=()=>this.ratio(size);
      this.q('.mc-ratios').append(b);
    }
    this.ratio(draft.size,false);
    this.setTime();
    this.q('.mc-styles b').textContent=video?'镜头运动':'画面风格';
    const suggestions=video?['缓慢推进','镜头拉远','环绕拍摄','固定镜头','平稳跟拍','航拍俯视']:
      ['电影质感','胶片摄影','手绘插画','极简主义','水彩','3D 渲染'];
    this.q('.mc-chips').replaceChildren(...suggestions.map(value=>{
      const chip=document.createElement('button');
      chip.type='button';chip.textContent=value;
      chip.onclick=()=>this.insert(value);
      return chip;
    }));
    this.count();
    this.showRef();
    this.buttons();
    if (save) this.board.save();
  }
  buttons() {
    const offline=this.ready===false, permitted=this.allowed[this.kind];
    this.q('.mc-submit').disabled=!permitted||this.busy||!this.ready;
    this.q('.mc-submit').title=!this.ready?'生成服务尚未就绪，仍可以添加草稿':'提交生成 (Ctrl / ⌘ + Enter)';
    this.q('.mc-draft').disabled=!!this.busy;
    this.q('.mc-draft span').textContent=this.editing?'更新草稿':'添加草稿';
    this.q('.mc-provider').hidden=!offline||!permitted;
    this.q('.mc-provider span').textContent=this.checkError?'暂时无法连接生成服务':'生成服务未就绪，可先添加草稿';
    this.form.classList.toggle('mc-offline',offline||!permitted);
    this.form.classList.toggle('mc-busy',!!this.busy);
  }
  async checkReady() {
    if (!this.board.readiness || this.checking) return;
    this.checking=true;
    const button=this.q('[data-cmd=refresh]');
    button.disabled=true;
    try {
      const result=await this.board.readiness();
      this.ready=result.status==='ready';
      this.checkError=false;
    } catch {
      this.ready=false;
      this.checkError=true;
    } finally {this.checking=false;button.disabled=false;this.buttons();}
  }
  count() {
    this.showRole();
    this.q('.mc-length').textContent=this.text.value.length+' / 4000';
    const summary=this.text.value.trim()||'打开创作面板';
    this.board.querySelector('.mc-mobile span').textContent=summary;
    this.q('.mc-draft span').textContent=this.editing?'更新草稿':'添加草稿';
  }
  setTime() {
    const value=this.drafts.video.duration;
    this.range.value=this.duration.value=String(value);
    this.range.style.setProperty('--progress',(value-4)*100/26+'%');
  }
  ratio(value,save=true) {
    const options=this.form.querySelectorAll('[data-ratio]');
    const valid=[...options].some(b=>b.dataset.ratio===value);
    this.current.size=valid?value:(this.kind==='image'?'1:1':'16:9');
    for(const b of options) b.setAttribute('aria-pressed',String(b.dataset.ratio===this.current.size));
    this.q('.mc-format').textContent=({'1:1':'方形','3:4':'竖幅','4:3':'横幅','9:16':'竖屏','16:9':'宽屏','21:9':'超宽屏'})[this.current.size];
    if (save) this.board.save();
  }
  showRef() {
    const refs=this.refList();
    const ref=refs[0], raw=ref&&(this.board.frames.source(ref)||ref.url);
    const src=raw && ref.kind==='video' ? raw.replace(/\/thumbnail$/,'')+'/thumbnail' : raw;
    const slot=this.q('.mc-ref');
    slot.hidden=!src;
    this.q('.mc-import').hidden=refs.length>=10;
    const extra=this.q('.mc-refs');
    extra.replaceChildren();
    extra.hidden=refs.length<2;
    if (src) {
      slot.querySelector('img').src=src;
      slot.querySelector('b').textContent=ref.name||'参考图';
    } else {
      slot.querySelector('img').removeAttribute('src');
      if (ref) this.warn('原参考图已不可用，请重新选择。');
    }
    refs.slice(1).forEach((item,index)=>{
      const chip=document.createElement('span');
      const img=document.createElement('img');
      const label=document.createElement('b');
      const remove=document.createElement('button');
      const itemSrc=this.board.frames.source(item)||item.url;
      img.src=item.kind==='video'&&itemSrc?itemSrc.replace(/\/thumbnail$/,'')+'/thumbnail':itemSrc||'';
      img.alt='';
      label.textContent=item.name||('参考 '+(index+2));
      remove.type='button';
      remove.textContent='移除';
      remove.onclick=()=>this.removeRef(index+1);
      chip.append(img,label,remove);
      extra.append(chip);
    });
    this.showRole();
    const editing=!!this.current.edit;
    this.q('.mc-model small').textContent=this.kind==='video'
      ?(this.current.videoMode==='extend'?'续拍视频':this.current.videoMode==='edit'?'修改视频':src?'图生视频':'文生视频')
      :(editing?'修改图片':src?'图生图':'文生图');
  }
  showRole() {
    const available=!this.q('.mc-ref').hidden,video=available && this.kind==='video';
    this.q('.mc-optional').hidden=available;
    this.q('.mc-roles').hidden=!video;
    const prompt=this.text.value;
    const named=Object.keys(this.roles).find(k=>prompt.startsWith(this.roles[k]));
    const role=named || (/@Image1|\[图1\]/i.test(prompt)?'custom':'start');
    for(const b of this.form.querySelectorAll('[data-role]'))
      b.setAttribute('aria-pressed',String(b.dataset.role===role));
    this.q('.mc-ref small').textContent=!video?'将在提交时作为参考图':
      role==='start'?'用作视频的起始画面':'用途已写入提示词';
  }
  // Only replace a helper's own opening line. Custom wording stays editable.
  withoutRole() {
    const value=this.text.value;
    const line=Object.values(this.roles).find(s=>value===s || value.startsWith(s+'\n'));
    return line?value.slice(line.length).replace(/^\n/,''):value;
  }
  role(key) {
    const base=this.withoutRole();
    const line=key==='start' && !/@Image1|\[图1\]/i.test(base)?'':this.roles[key];
    const next=[line,base].filter(Boolean).join('\n');
    if (next.length>4000) return this.warn('提示词最多 4000 字');
    this.prompt(next);
    this.text.scrollTop=0;
  }
  clearRef() {
    this.setRefs([]);
    this.current.edit=false;
    this.current.videoMode=null;
    if (this.kind==='video') this.prompt(this.withoutRole(),this.current.starter);
    this.showRef();this.warn();this.board.save();
  }
  removeRef(index) {
    const next=this.refList().filter((_,i)=>i!==index);
    this.setRefs(next);
    if (!next.length) {
      this.current.edit=false;
      this.current.videoMode=null;
    }
    this.showRef();this.warn();this.board.save();
  }
  warn(text='') { this.q('.mc-note').textContent=text; }
  prompt(value,starter=false) {
    this.text.value=this.current.prompt=value;
    this.current.starter=starter;
    this.count();
    this.warn(); this.board.save();
  }
  insert(value) {
    const text=this.text.value.trim();
    if (text.endsWith(value)) return;
    const next=text+(text && !/[，、。,.\s]$/.test(text)?'，':'')+value;
    if (next.length>4000) return this.warn('提示词最多 4000 字');
    this.prompt(next);
    this.text.focus();
    this.text.setSelectionRange(next.length,next.length);
    this.text.scrollTop=this.text.scrollHeight;
  }
  shots() {
    const d=this.current.duration, parts=d<=7?2:3;
    const times=Array.from({length:parts+1},(_,i)=>Math.round(i*d/parts));
    const lines=times.slice(1).map((t,i)=>times[i]+'–'+t+' 秒，'+(i===0?'交代场景和主体':i===parts-1?'镜头停稳，保留尾帧':'主体开始移动，镜头平稳跟随')+'。');
    const next=[this.text.value.trim(),...lines].filter(Boolean).join('\n');
    if (next.length>4000) return this.warn('提示词最多 4000 字');
    this.board.edit('分段描述 · '+d+' 秒',next,4000,value=>this.prompt(value));
  }
  starter(index,force=false) {
    if (!force && (this.current.ref || (this.text.value.trim() && !this.current.starter))) return;
    const sample=CanvasUI.samples[index];
    const use=()=>{
      this.editing=null;
      this.prompt(this.kind==='video'?sample.motion:sample.prompt,true);
      this.ratio(sample.size);
      if (force || !this.board.compact) this.board.openPanel();
    };
    if (force && this.text.value.trim() && !this.current.starter) this.board.confirm('替换提示词？','当前的提示词将替换为所选示例。',use);
    else use();
  }
  choose(asReference) {
    this.asReference=asReference;
    this.upload.click();
  }
  async importImage(file,asReference,point,name,parent) {
    if (!file) return;
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>5000000)
      return this.board.toast('请选择 5 MB 以内的 JPG、PNG 或 WebP 图片');
    let bitmap;
    try { bitmap=await createImageBitmap(file); }
    catch { return this.board.toast('图片无法读取，请检查文件后重试'); }
    const w=bitmap.width,h=bitmap.height;
    bitmap.close();
    const scale=Math.min(520/Math.max(w,h),Math.max(1,168/Math.min(w,h)));
    const item={type:'asset',kind:'image',id:CanvasUI.uid(),file,parent,name:name||file.name||'粘贴的图片',
      w:w*scale,h:h*scale};
    this.board.scene.add(item,point);
    if (asReference) this.reference(item);
    else this.board.toast('图片已放入画布');
  }
  extend(item) {
    const info=this.board.frames.details(item);
    const src=this.board.frames.source(item);
    if (info.kind!=='video' || !src) return this.board.toast('请选择可用的视频作品');
    if (!this.allowed.video) return this.board.toast('当前账号尚未开通视频权限');
    this.mode('video');
    this.setRefs([{id:item.id,type:item.type,index:item.index,name:this.board.frames.title(item),
      file:item.file,kind:'video',url:src}]);
    this.current.videoMode='extend';
    this.current.edit=false;
    if (info.duration) { this.current.duration=info.duration; this.setTime(); }
    if (info.size) this.ratio(info.size);
    if (!this.current.prompt || this.current.starter)
      this.prompt('接着 @Video1 的结尾往下拍，人物、场景、光线和声音保持一致。', true);
    this.board.pickMode(false);
    this.board.openPanel();
    this.showRef(); this.warn(); this.board.save();
    this.text.focus({preventScroll:true});
  }
  revise(item) {
    const info=this.board.frames.details(item);
    const src=this.board.frames.source(item);
    if (!src) return this.board.toast('请选择可用的作品');
    if (info.kind==='video') {
      if (!this.allowed.video) return this.board.toast('当前账号尚未开通视频权限');
      this.mode('video');
      this.setRefs([{id:item.id,type:item.type,index:item.index,name:this.board.frames.title(item),
        file:item.file,kind:'video',url:src}]);
      this.current.videoMode='edit';
      this.current.edit=false;
      if (info.duration) { this.current.duration=info.duration; this.setTime(); }
      if (info.size) this.ratio(info.size);
      if (!this.current.prompt || this.current.starter)
        this.prompt('修改 @Video1，不要续拍。说明要改什么，并写明其余画面、动作和声音保持不变。', true);
    } else if (info.kind==='image') {
      if (!this.allowed.image) return this.board.toast('当前账号尚未开通图片权限');
      this.mode('image');
      this.setRefs([{id:item.id,type:item.type,index:item.index,name:this.board.frames.title(item),
        file:item.file,kind:'image',url:src}]);
      this.current.edit=true;
      this.current.videoMode=null;
      if (info.size) this.ratio(info.size);
      if (!this.current.prompt || this.current.starter)
        this.prompt('只修改我指出的地方，其余保持原样。', true);
    } else return this.board.toast('请选择一张图片或一段视频');
    this.board.pickMode(false);
    this.board.openPanel();
    this.showRef(); this.warn(); this.board.save();
    this.text.focus({preventScroll:true});
  }
  reference(item,animate=false) {
    if (animate) {
      if (!this.allowed.video) return;
      if (this.kind!=='video') this.mode('video');
    }
    const info=this.board.frames.details(item);
    if (info.kind!=='image' || !this.board.frames.source(item)) return this.board.toast('请选择可用的图片');
    this.board.pickMode(false);
    this.board.openPanel();
    this.current.edit=false;
    this.current.videoMode=null;
    const next={id:item.id,type:item.type,index:item.index,name:this.board.frames.title(item),file:item.file,kind:'image'};
    const refs=this.refList().filter(ref=>ref.id!==item.id);
    if (refs.length>=10) return this.board.toast('参考素材最多 10 个');
    this.setRefs(animate || this.current.edit ? [next] : [...refs, next]);
    if (info.size && (!this.current.prompt || this.current.starter)) this.ratio(info.size);
    if (animate && item.type==='sample' && (!this.current.prompt||this.current.starter)) this.prompt(info.motion,true);
    this.showRef(); this.warn(); this.board.save();
    this.text.focus({preventScroll:true});
  }
  reuse(info) {
    const kind=info.kind||this.kind;
    if (!this.allowed[kind]) return this.board.toast('当前账号尚未开通该生成权限');
    const value=info.prompt||info.text||'';
    const run=()=>{
      this.mode(kind);
      this.editing=null;
      this.prompt(value);
      this.ratio(info.size||this.current.size);
      if (kind==='video' && info.duration) {this.current.duration=info.duration;this.setTime();}
      if (info.ref) { this.current.ref=info.ref;this.showRef(); }
      else if (info.hasReference || info.has_reference) this.warn('复用的是提示词，请重新确认参考图。');
      this.board.openPanel();this.text.focus({preventScroll:true});
    };
    const draft=this.drafts[kind];
    if (draft.prompt && draft.prompt!==value && !draft.starter) this.board.confirm('替换提示词？','当前提示词会被选中内容替换。',run);
    else run();
  }
  editDraft(item) {
    const draft=this.drafts[item.kind];
    const edit=()=>{
      this.board.openPanel();
      this.drafts[item.kind]={prompt:item.prompt,ref:item.ref,refs:item.refs|| (item.ref?[item.ref]:[]),
        size:item.size,duration:item.duration,videoMode:item.videoMode,edit:item.edit};
      this.mode(item.kind,false);
      this.editing=item.id;
      this.buttons();
      if (item.unconfirmed) this.warn('上次提交未确认，请先检查「我的任务」，避免重复生成。');
      this.text.focus({preventScroll:true});
      this.board.save();
    };
    if ((draft.prompt && !draft.starter && draft.prompt!==item.prompt) || (draft.ref && draft.ref.id!==item.ref?.id))
      this.board.confirm('载入草稿？','将用这份草稿替换面板里的提示词和参考图。',edit);
    else edit();
  }
  draft() {
    const prompt=this.text.value.trim();
    if (!prompt) {this.warn('先填写画面描述，再放入画布。');this.text.focus();return;}
    const scene=this.board.scene;
    const existing=scene.items.find(i=>i.id===this.editing);
    const {size,ref,duration}=this.current;
    const refs=this.refList();
    const item={type:'draft',kind:this.kind,prompt,size,ref,refs,duration,parent:ref?.id,...CanvasFrames.box(size)};
    if (existing) {
      scene.remember();
      Object.assign(existing,item);
      delete existing.unconfirmed;
      this.board.render();scene.reveal(existing);
    } else scene.add({...item,id:CanvasUI.uid()});
    this.reset();
    this.board.save(true);this.board.collapseMobile();
    this.board.toast(existing?'草稿已更新':'已添加草稿，尚未提交生成');
  }
  reset() {
    this.setRefs([]);
    this.current.edit=false;
    this.current.videoMode=null;
    this.editing=null;
    this.showRef();
    this.prompt('');
    this.buttons();
  }
  async submit() {
    if (this.busy || !this.board.onCreate || !this.allowed[this.kind]) return;
    if (!this.ready) return this.warn('生成服务未就绪，可以先添加草稿。');
    const current=this.current,kind=this.kind;
    const {size,duration}=current, prompt=current.prompt.trim();
    const refs=this.refList();
    const ref=refs[0];
    if (!prompt) {this.warn('请输入提示词');this.text.focus();return;}
    if (!refs.length && /@Image1\b|\[图1\]/i.test(prompt)) return this.warn('提示词引用了图片，请先选择参考图。');
    this.busy=true;this.buttons();
    try {
      const referenceImages=[], referenceMediaList=[];
      for (const item of refs) {
        const src=this.board.frames.source(item) || item.url;
        const owned=src && /^\/api\/media\/[\w.-]+$/.test(src) && !item.file;
        if (item.kind==='video' || (kind==='video' && current.videoMode && owned && src)) {
          if (!owned) throw Error('只能使用已经保存在作品里的视频。');
          referenceMediaList.push(src);
          continue;
        }
        if (owned && (current.edit || kind==='image' || kind==='video')) {
          referenceMediaList.push(src);
          continue;
        }
        if (!src || !(src.startsWith('data:image/webp;base64,')||/^\/api\/media\/[\w.-]+$/.test(src)||item.file))
          throw Error('参考图已不可用，请重新选择。');
        let file=item.file;
        if (!file) {
          const response=await fetch(src,{redirect:'error',signal:AbortSignal.timeout(20000)});
          if (!response.ok || Number(response.headers.get('content-length'))>5000000) throw Error('请换用 5 MB 以内的参考图。');
          file=await response.blob();
        }
        referenceImages.push(await this.board.readImage(file));
      }
      if (kind==='video' && referenceMediaList.length && refs.some(item=>item.kind==='video')
          && current.videoMode!=='edit' && current.videoMode!=='extend')
        throw Error('使用已有视频时请选择修改或续拍。');
      const sameRefs=this.refList().length===refs.length && this.refList().every((item,i)=>item===refs[i]);
      if (current!==this.current || current.prompt.trim()!==prompt || current.size!==size ||
          current.duration!==duration || !sameRefs || !this.allowed[kind]) return this.warn('内容已更改，请确认后再生成。');
      const accepted=this.board.onCreate({kind,prompt,size,
        ...(referenceImages[0]?{reference_image:referenceImages[0]}:{}),
        ...(referenceImages.length>1?{reference_images:referenceImages.slice(1)}:{}),
        ...(referenceMediaList[0]?{reference_media:referenceMediaList[0]}:{}),
        ...(referenceMediaList.length>1?{reference_media_list:referenceMediaList.slice(1)}:{}),
        ...(current.edit?{edit:true}:{}),
        ...(kind==='video'?{duration}:{}),
        ...(kind==='video' && current.videoMode?{video_mode:current.videoMode}:{})},this.editing||ref?.id,ref);
      if (accepted) {this.reset();this.board.save(true);this.board.collapseMobile();}
    } catch(e) { this.warn(e.message || '参考图读取失败，请重新选择。'); }
    finally {this.busy=false;this.buttons();}
  }
}
