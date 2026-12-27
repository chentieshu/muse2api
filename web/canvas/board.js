// Shared by the two independently built UIs. No credentials, API calls or
// persistence here: the host owns tasks and supplies already-authorized results.
(() => {
  const paths = {
    image: '<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="2"/><path d="m4 18 5-5 3 3 5-6 4 5"/>',
    video: '<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
    paper: '<path d="m20 11-8.6 8.5a6 6 0 0 1-8.5-8.5l8.4-8.3a4 4 0 0 1 5.7 5.6l-8.4 8.4a2 2 0 0 1-2.8-2.8l8-8"/>',
    arrow: '<path d="M12 20V4m-7 7 7-7 7 7"/>',
    plus: '<path d="M5 12h14M12 5v14"/>', minus: '<path d="M5 12h14"/>',
    fit: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5"/>',
    board: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="14" y="3" width="7" height="12" rx="2"/><rect x="3" y="14" width="8" height="7" rx="2"/><path d="M14 19h7"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    frame: '<rect x="2" y="5" width="20" height="14" rx="3"/>',
    time: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
    pause: '<path d="M9 5v14m6-14v14"/>',
    expand: '<path d="M14 4h6v6M20 4l-7 7M4 14v6h6m-6 0 7-7"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5V3H3v13h2"/>',
  };
  const icon = name => '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths[name] + '</svg>';
  const control = (action, glyph, label, show = false) =>
    '<button type="button" data-cmd="' + action + '" aria-label="' + label + '" title="' + label + '">' +
      icon(glyph) + (show ? '<span>' + label + '</span>' : '') + '</button>';
  const dims = ['1:1', '16:9', '9:16', '4:3', '3:4', '21:9'];
  const pad = n => String(n).padStart(2,'0');
  const clock = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
  };

  // These small, locally drawn posters are prompt starters, never task results.
  function poster(i) {
    const [sky, horizon, light, mid, front] = [
      ['#477861','#e4e9ab','#fffbd4','#44785e','#123e36'],
      ['#e08360','#ffe2aa','#fff5c2','#ca6652','#602e42'],
      ['#243266','#98bddd','#fffadd','#48649c','#182c5b']
    ][i];
    const art = [
      '<path d="M0 106Q60 73 140 120V180H0" fill="' + mid + '"/><path d="M0 128 Q62 138 140 101V180H0" fill="' + front + '"/><path fill="' + front + '" d="M26 139q0-113 9-87t3 86M43 141q0-83 7-63t1 60"/><path d="M95 114Q41 140 87 153T66 180" stroke="#ffdc92" stroke-width="3" fill="none"/>',
      '<path d="M0 92 25 64 41 82 55 76 72 95 108 62 140 104V180H0" fill="' + mid + '" opacity=".55"/><path d="M0 115 52 91 68 109 100 96 140 67V180H0" fill="' + mid + '"/><path d="M0 89 20 104 51 113 90 143 140 104V180H0" fill="#973f46"/><path d="M0 139 32 146 60 136 76 140 140 112V180H0" fill="' + front + '"/><path d="M24 50q5-2 8 3 1-6 7-7M93 35q4 0 5 3 1-4 5-5" stroke="' + front + '" fill="none"/>',
      '<path fill="' + mid + '" d="M0 94H140V180H0"/><path d="M68 96h31m-39 5h32m-24 5h16m-11 6h22m-20 5h11" stroke="#f4dfb1" stroke-width="1.5"/><path fill="' + front + '" d="M0 113Q37 122 100 107T140 100V180H0"/><path d="m34 116 20-44v44zm23 0V88l12 28zM30 119h43l-6 5H37Z" fill="#fff3d6"/><path d="M12 138q40-10 62-5t66-9M50 151q55-9 95-9" stroke="' + mid + '" fill="none"/>'
    ][i];
    return `<svg viewBox="0 0 140 180" aria-hidden="true"><defs><linearGradient id="mc-sky-${i}" x2="0" y2="1">
      <stop stop-color="${sky}"/><stop offset=".63" stop-color="${horizon}"/></linearGradient></defs>
      <rect width="140" height="180" fill="url(#mc-sky-${i})"/><circle cx="${[94,72,83][i]}" cy="58" r="${[16,26,18][i]}" fill="${light}"/>${art}</svg>`;
  }

  class CreationBoard extends HTMLElement {
    nodes = new Map();
    drafts = {image:{prompt:'',size:'1:1'}, video:{prompt:'',size:'16:9'}};
    zoom = 1;
    x = 0;
    y = 0;
    tr(zh, en) { return document.documentElement.lang === 'en' ? en : zh; }
    get el() { return this.querySelector('.mc-plane'); }

    connectedCallback() {
      if (!this.el) this.init();
      this.timer = setInterval(() => this.tick(), 1000);
      this.observer = new ResizeObserver(() => {
        const w = this.view.clientWidth;
        if (w && (w !== this.lastWidth || this.lastHeight !== this.view.clientHeight)) {
          this.lastWidth = w;
          this.lastHeight = this.view.clientHeight;
          this.arrange();
        }
      });
      this.observer.observe(this.view);
    }
    disconnectedCallback() {
      clearInterval(this.timer);
      this.observer.disconnect();
      this.reading = null;
      this.closePreview();
    }

    init() {
      this.setAttribute('data-no-i18n', '');
      const l = this.tr;
      const samples = [
        l('托斯卡纳的柏树与起伏的绿色山丘，弯曲的小路，丝网版画，柔和晨光','Cypress trees in rolling Tuscan hills, a winding path, soft morning light, screen print'),
        l('暮色中的层叠山谷，杏色落日与归鸟，复古旅行海报，纸张颗粒','Layered mountains, an apricot sunset and birds, vintage travel poster, fine paper grain'),
        l('月光洒在靛蓝色海面，一艘白帆船，海浪泛起银色涟漪，电影质感','Moonlight across an indigo sea, a white sailboat, silver ripples, cinematic lighting')
      ];
      this.innerHTML = `
        <div class="mc-toolbar">
          <h2>${icon('board')}${l('创作画布','Canvas')}</h2>
          <span class="mc-count" role="status"></span>
          <div class="mc-tools">
            ${control('minus','minus',l('缩小','Zoom out'))}
            <button type="button" data-cmd="reset" title="${l('恢复原始大小','Actual size')}">100%</button>
            ${control('plus','plus',l('放大','Zoom in'))}
            ${control('fit','fit',l('整理并适应画布','Arrange and fit'))}
          </div>
        </div>
        <div class="mc-view" tabindex="0" aria-label="${l('拖动画布，或使用方向键平移','Drag or use arrow keys to pan')}">
          <div class="mc-empty">
            <div class="mc-posters">${samples.map((s,i)=>`<button type="button" title="${s}" aria-label="${s}" data-example="${i}">${poster(i)}</button>`).join('')}</div>
            <strong>${l('从一个画面开始','Start with a scene')}</strong>
            <span>${l('选择一张灵感卡，或在下方描述你的想法','Choose a prompt above or write your own below')}</span>
          </div>
          <div class="mc-plane"></div>
        </div>
        <form class="mc-dock">
          <div class="mc-note" role="alert"></div>
          <div class="mc-ref" hidden><img alt="${l('参考图','Reference')}"/>${control('clear','close',l('移除参考图','Remove reference'))}</div>
          <textarea rows="2" maxlength="4000" aria-label="${l('提示词','Prompt')}" required></textarea>
          <div class="mc-controls">
            <div class="mc-modes">
              ${control('image','image',l('图片','Image'),true)}
              ${control('video','video',l('视频','Video'),true)}
            </div>
            <input type="file" hidden accept="image/png,image/jpeg,image/webp"/>
            ${control('add','paper',l('添加参考图','Add reference'))}
            <label>${icon('frame')}<select class="mc-ratio" aria-label="${l('画面比例','Aspect ratio')}"></select></label>
            <label>${icon('time')}<select class="mc-duration" aria-label="${l('视频时长','Duration')}">
              ${Array.from({length:27},(_,i)=>`<option value="${i+4}">${i+4}${l(' 秒','s')}</option>`).join('')}
            </select></label>
            <button class="mc-submit" type="submit" aria-label="${l('生成','Generate')}" title="${l('生成','Generate')} (Ctrl / ⌘ + Enter)">${icon('arrow')}</button>
          </div>
        </form>
        <dialog class="mc-lightbox">${control('close','close',l('关闭预览','Close preview'))}<div></div></dialog>`;
      const find = sel => this.querySelector(sel);
      this.view = find('.mc-view');
      this.text = find('textarea');
      this.ratio = find('.mc-ratio');
      this.duration = find('.mc-duration');
      this.duration.value = '5';
      this.dialog = find('dialog');
      this.dialog.onclose = () => this.dialog.querySelector('div').replaceChildren();
      this.dialog.onclick = e => { if (e.target === this.dialog) this.closePreview(); };
      this.onclick = e => {
        const btn = e.target.closest('button');
        if (!btn) return;
        if (btn.dataset.example) {
          this.text.value = samples[+btn.dataset.example] + (this.kind === 'video' ? l('，镜头缓慢推进。',', slow push-in.') : '');
          this.text.focus();
        }
        if (btn.dataset.cmd) this.command(btn.dataset.cmd, btn.closest('.mc-card'));
      };
      const form = find('form');
      form.onsubmit = e => { e.preventDefault(); this.submit(); };
      this.text.onkeydown = e => {
        if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat) form.requestSubmit();
        }
      };
      find('input').onchange = e => {
        this.attach(e.target.files[0]);
        e.target.value = '';
      };
      this.ondragover = e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); };
      this.ondrop = e => { e.preventDefault(); this.attach(e.dataTransfer.files[0]); };
      this.onpaste = e => {
        if (e.clipboardData.files.length) { e.preventDefault(); this.attach(e.clipboardData.files[0]); }
      };
      this.bindPan();
      this.setTools(true,true);
    }

    setTools(image, video) {
      const changed = this.videoAllowed !== video;
      this.videoAllowed = video;
      this.querySelector('[data-cmd=image]').disabled = !image;
      this.querySelector('[data-cmd=video]').disabled = !video;
      this.querySelector('form').hidden = !image && !video;
      this.mode((this.kind === 'video' && video) || !image ? 'video' : 'image');
      if (changed) for (const node of this.nodes.values()) this.draw(node,node.job);
    }
    mode(kind) {
      if (this.querySelector('[data-cmd='+kind+']').disabled || this.kind === kind) return;
      this.reading = null;
      this.warn();
      if (this.kind) Object.assign(this.drafts[this.kind],{prompt:this.text.value,size:this.ratio.value,ref:this.ref});
      this.kind = kind;
      const video = kind === 'video';
      this.text.value = this.drafts[kind].prompt;
      this.reference(this.drafts[kind].ref);
      this.text.placeholder = video
        ? this.tr('描述主体动作、镜头运动和氛围…','Describe movement, camera and mood…')
        : this.tr('描述画面、光线和风格…','Describe your subject, light and style…');
      this.duration.parentElement.hidden = !video;
      this.ratio.replaceChildren(...dims.slice(0, video ? 6 : 5).map(s=>new Option(s,s)));
      this.ratio.value = this.drafts[kind].size;
      for (const b of this.querySelectorAll('.mc-modes button')) b.setAttribute('aria-pressed', String(b.dataset.cmd === kind));
    }
    warn(text) { this.querySelector('.mc-note').textContent = text || ''; }
    reference(data) {
      this.ref = data;
      const slot = this.querySelector('.mc-ref');
      slot.hidden = !data;
      if (data) slot.querySelector('img').src = data;
      else slot.querySelector('img').removeAttribute('src');
    }
    clearDrafts() {
      this.reading = null;
      this.warn();
      this.text.value = '';
      this.reference('');
      for (const draft of Object.values(this.drafts)) Object.assign(draft,{prompt:'',ref:''});
    }
    async attach(file) {
      if (!file || this.reading) return;
      const token = this.reading = {};
      this.warn(this.tr('读取参考图…','Reading reference…'));
      try {
        if (typeof file === 'string') {
          // Only load an inline image or the host's own media route.
          if (!/^(?:\/(?:api|v1)\/media\/[\w.-]+$|data:image\/)/.test(file)) throw Error();
          const response = await fetch(file,{redirect:'error'});
          if (!response.ok || Number(response.headers.get('content-length')) > 5000000) throw Error();
          file = await response.blob();
        }
        const data = await this.readImage(file);
        if (this.reading !== token) return;
        this.reference(data);
        this.warn();
      } catch(e) {
        if (this.reading === token) this.warn(e.message || this.tr('无法读取，请手动添加参考图。','Add the reference manually.'));
      } finally { if (this.reading === token) this.reading = null; }
    }
    submit() {
      const prompt = this.text.value.trim();
      if (!prompt || this.reading || !this.onCreate) return;
      const accepted = this.onCreate({
        prompt, kind:this.kind, size:this.ratio.value, reference_image:this.ref || undefined,
        ...(this.kind === 'video' ? {duration:+this.duration.value} : {})
      });
      if (!accepted) return;
      this.text.value = '';
      this.reference('');
      this.warn();
      this.text.focus();
    }
    closePreview() { if (this.dialog?.open) this.dialog.close(); }
    command(action, card) {
      const job = card?.job;
      const l = this.tr;
      switch(action) {
        case 'image': case 'video': this.mode(action); this.text.focus(); break;
        case 'add': this.querySelector('input').click(); break;
        case 'clear': this.reference(''); break;
        case 'plus': case 'minus': case 'reset':
          this.changeZoom(action === 'reset' ? 1 : this.zoom + (action === 'plus' ? .15 : -.15));
          break;
        case 'fit': this.arrange(true); break;
        case 'pause': case 'resume': case 'open': case 'json': this.onAction(action, job); break;
        case 'animate':
          if (this.reading || !this.videoAllowed) return;
          this.mode('video');
          if (!this.text.value && dims.includes(job.size)) this.ratio.value = job.size;
          this.reference('');
          this.attach(job.url);
          this.text.focus();
          break;
        case 'reuse':
          this.reading = null;
          this.mode(job.kind);
          this.text.value = job.prompt;
          if (dims.includes(job.size)) this.ratio.value = job.size;
          if (job.duration) this.duration.value = String(job.duration);
          this.reference('');
          this.warn(job.hasReference ? l('请重新选择参考素材。','Reattach your reference material.') : '');
          this.text.focus();
          break;
        case 'preview': {
          const media = card.querySelector('.mc-art').cloneNode();
          if (job.kind === 'video') {
            media.controls = true; media.autoplay = true; media.muted = false;
          }
          this.dialog.querySelector('div').replaceChildren(media);
          this.dialog.showModal();
          break;
        }
      }
    }

    // Update a single tile only when its state changes; never restart playback on a clock tick.
    update(jobs) {
      const keep = new Set(jobs.map(j => j.id));
      for (const [id,node] of this.nodes) {
        if (!keep.has(id)) { node.remove(); this.nodes.delete(id); }
      }
      const waiting = jobs.filter(j => !['done','failed','paused'].includes(j.phase)).length;
      const count = this.querySelector('.mc-count');
      const label = waiting ? waiting + this.tr(' 项进行中',' active') : '';
      if (count.textContent !== label) count.textContent = label;
      this.querySelector('.mc-empty').hidden = !!jobs.length;
      this.querySelector('.mc-tools').hidden = !jobs.length;
      let added = false;
      for (const job of jobs) {
        let node = this.nodes.get(job.id);
        if (!node) {
          node = document.createElement('article');
          node.className = 'mc-card';
          this.nodes.set(job.id,node);
          this.el.append(node);
          added = true;
        }
        const old = node.job;
        node.job = job;
        if (!old || Object.keys(job).some(k => job[k] !== old[k])) this.draw(node,job);
      }
      if (added || jobs.length !== this.lastCount) this.arrange();
      this.lastCount = jobs.length;
      this.tick();
    }
    draw(node, job) {
      const l = this.tr;
      const video = job.kind === 'video';
      const kind = video ? l('视频','Video') : l('图片','Image');
      const stages = {
        connecting:l('正在提交','Submitting'), submitted:l('已提交','Submitted'), queued:l('排队中','Queued'),
        generating:l('生成中','Generating'), saving:l('准备预览','Preparing preview'),
        retrying:l('重新连接中','Reconnecting'), paused:l('查询已暂停','Checks paused'),
        failed:l('未完成','Failed'), done:l('已完成','Ready')
      };
      const {phase, size, duration, url} = job;
      const active = !['done','failed','paused'].includes(phase);
      const safe = typeof url === 'string' && /^(?:\/(?![\/\\])|https?:\/\/|data:image\/(?:png|jpeg|gif|webp|avif);base64,|data:video\/(?:mp4|webm);base64,)/i.test(url);
      const ready = phase === 'done' && safe;
      const name = stages[phase] || stages.submitted;
      const ratio = dims.includes(size) ? size : video ? '16:9' : '1:1';
      node.dataset.phase = phase;
      node.innerHTML = `
        <div class="mc-meta">${icon(job.kind)}<b>${kind}</b> · ${ratio} ${video && +duration ? ' · ' + Number(duration) +'s' : ''}
          <span class="mc-time"></span></div>
        <div class="mc-stage">
          ${ready ? '<button type="button" class="mc-preview" data-cmd="preview"></button>' :
          `<div class="mc-placeholder">
            ${active ? '<i class="mc-breathe" aria-hidden="true"></i>' : icon(phase === 'paused' ? 'pause' : job.kind)}
            <span role="status">${name}</span><small></small></div>`}
        </div>
        <div class="mc-caption" data-no-i18n></div>
        <div class="mc-actions">
          ${job.canPause ? control('pause','pause',l('暂停查询','Pause checks'),true) : ''}
          ${job.canResume ? control('resume','time',l('继续查询','Resume'),true) : ''}
          ${ready ? '<a download rel="noopener noreferrer" referrerpolicy="no-referrer">'+icon('download')+l('下载','Download')+'</a>' : ''}
          ${ready && !video && this.videoAllowed && !/^https?:/i.test(url)
            ? control('animate','video',l('转视频','To video'),true) : ''}
          ${job.prompt ? control('reuse','copy',l('复用提示词','Reuse prompt')) : ''}
          ${job.detail ? control(job.detail,'expand',job.detail === 'json' ? l('查看任务数据','Task JSON') : l('打开对话','Open thread')) : ''}
        </div>`;
      node.querySelector('.mc-caption').textContent = job.prompt || job.id;
      node.querySelector('.mc-caption').title = job.prompt || job.id;
      if (ready) {
        const preview = node.querySelector('.mc-preview');
        preview.setAttribute('aria-label', video ? l('播放视频','Play video') : l('查看大图','View image'));
        const media = document.createElement(video ? 'video' : 'img');
        media.className = 'mc-art';
        if (video) {
          media.muted = true; media.playsInline = true; media.preload = 'metadata';
          preview.innerHTML = '<i>▶</i>';
        } else {
          media.alt = kind; media.loading = 'lazy'; media.referrerPolicy = 'no-referrer';
        }
        media.onerror = () => {
          preview.textContent = l('预览不可用，点击重新加载','Preview unavailable. Reload');
          preview.removeAttribute('data-cmd');
          preview.onclick = () => this.draw(node,job);
        };
        media.src = url;
        preview.append(media);
        const link = node.querySelector('a');
        link.href = url;
        if (link.origin !== location.origin && !url.startsWith('data:')) {
          link.target = '_blank';
          link.textContent = l('打开原件','Open file');
        }
      } else {
        const note = node.querySelector('.mc-placeholder small');
        note.textContent = job.error || (phase === 'done' ? l('请打开详情查看','See details') :
          phase === 'queued' ? l('等待可用资源','Waiting for resources') :
          phase === 'generating' ? l('可以继续创作','Keep creating while you wait') :
          phase === 'paused' ? l('任务仍可能运行','Generation may continue') :
          phase === 'retrying' ? l('仅重试查询','Checking existing task only') : '');
        note.title = note.textContent;
      }
    }
    tick() {
      if (document.hidden || !this.view.clientWidth) return;
      for (const node of this.nodes.values()) {
        const {startedAt, finishedAt} = node.job;
        const el = node.querySelector('.mc-time');
        const value = startedAt ? clock((finishedAt || Date.now()) - startedAt) : '';
        if (el.textContent !== value) el.textContent = value;
      }
    }
    position(node, x, y) {
      node.style.left = x+'px';
      node.style.top = y+'px';
    }
    arrange(fit=false) {
      const {clientWidth:w,clientHeight:h} = this.view;
      const n = this.nodes.size;
      if (!n || !w || !h) return;
      const cols = Math.min(n, Math.max(1, fit ? Math.ceil(Math.sqrt(n*w/h)) : Math.floor(w/316)));
      const rows = Math.ceil(n/cols);
      const cw = cols * 316 - 20, ch = rows * 318 - 20;
      this.zoom = Math.max(.2, Math.min(1, (w-18)/cw, (h-16)/(fit ? ch : 298)));
      this.x = (w-cw*this.zoom)/2;
      this.y = Math.max(8, (h-ch*this.zoom)/2);
      let i = 0;
      for (const node of Array.from(this.nodes.values()).reverse()) {
        this.position(node, i % cols * 316, Math.floor(i/cols)*318);
        i++;
      }
      this.paint();
    }
    changeZoom(next) {
      const z = Math.max(.2, Math.min(2, next));
      const x = this.view.clientWidth/2, y = this.view.clientHeight/2;
      this.x = x - (x-this.x)*z/this.zoom;
      this.y = y - (y-this.y)*z/this.zoom;
      this.zoom = z;
      this.paint();
    }
    paint() {
      this.el.style.transform = `translate(${this.x}px,${this.y}px) scale(${this.zoom})`;
      this.querySelector('[data-cmd=reset]').textContent = Math.round(this.zoom*100)+'%';
      this.view.style.backgroundPosition = this.x+'px '+this.y+'px';
    }
    bindPan() {
      const view = this.view;
      let drag, layer = 1;
      view.onpointerdown = e => {
        if (e.button || !e.isPrimary || !this.nodes.size || e.target.closest('button,a,small')) return;
        const card = e.target.closest('.mc-card');
        if (card) card.style.zIndex = String(++layer);
        view.setPointerCapture(e.pointerId);
        drag = {card, x:e.clientX, y:e.clientY};
      };
      view.onlostpointercapture = () => { drag = null; };
      view.onfocusin = e => {
        const card = e.target.closest('.mc-card');
        if (!card || !e.target.matches(':focus-visible')) return;
        const rect = card.getBoundingClientRect(), area = view.getBoundingClientRect();
        if (rect.left < area.left || rect.right > area.right || rect.top < area.top || rect.bottom > area.bottom) {
          this.x += area.left + area.width/2 - rect.left - rect.width/2;
          this.y += area.top + area.height/2 - rect.top - rect.height/2;
          this.paint();
        }
      };
      view.onpointermove = e => {
        if (!drag || !view.hasPointerCapture(e.pointerId)) return;
        const {card,x,y} = drag;
        const dx = e.clientX-x, dy = e.clientY-y;
        if (card) this.position(card,parseFloat(card.style.left)+dx/this.zoom,parseFloat(card.style.top)+dy/this.zoom);
        else { this.x += dx; this.y += dy; this.paint(); }
        drag.x = e.clientX; drag.y = e.clientY;
      };
      view.onkeydown = e => {
        const dir = {ArrowRight:[-60,0],ArrowLeft:[60,0],ArrowUp:[0,60],ArrowDown:[0,-60]}[e.key];
        if (!dir) return;
        e.preventDefault();
        this.x += dir[0]; this.y += dir[1]; this.paint();
      };
      view.onwheel = e => {
        if (!this.nodes.size || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        this.x -= e.deltaX; this.y -= e.deltaY; this.paint();
      };
    }
  }
  customElements.define('creation-board',CreationBoard);
})();
