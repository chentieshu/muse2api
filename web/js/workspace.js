(() => {
  const $ = id => document.getElementById(id);
  const board = $('playBoard');
  const titles = {image:'图片', video:'视频'};
  const status = {queued:'排队中', processing:'生成中', completed:'已完成', failed:'未完成'};
  const date = ts => new Date(ts*1000).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  let user, registering = false, current = '', filter = 'all', timer, revision = 0;
  function node(tag,text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
  }
  function notify(text) {
    $('toast').textContent = text;
    $('toast').hidden = false;
    clearTimeout(timer);
    timer = setTimeout(()=>{ $('toast').hidden=true; },4000);
  }
  function leave() {
    // Navigation also aborts pollers and drops draft references and decoded media.
    location.replace('/');
  }
  async function api(path, options={}) {
    const response = await fetch(path,{...options,cache:'no-store',headers:{
      'Content-Type':'application/json','X-Studio':'1',...options.headers
    }});
    const data = await response.json().catch(()=>null);
    if (!response.ok || !data) {
      if (response.status === 401 && user) leave();
      const message = typeof data?.detail === 'string' ? data.detail :
        response.status === 422 ? '请检查输入格式或参考图大小。' : '连接服务失败，请稍后再试。';
      throw Object.assign(Error(message),{status:response.status});
    }
    return data;
  }
  const post = (path,data={}) => api(path,{method:'POST',body:JSON.stringify(data)});
  function mode(register) {
    registering = register;
    $('greeting').textContent = register ? '申请加入工作台' : '登录工作台';
    $('intro').textContent = register ? '账号可使用 3–48 位英文、数字、点、下划线或连字符。通过审批后即可登录。' : '继续创作图片与视频，查看你的作品。';
    $('enter').textContent = register ? '提交申请' : '登录';
    $('switch').textContent = register ? '已有账号？返回登录' : '没有账号？申请加入';
    const password = $('auth').elements.password;
    password.value = '';
    password.autocomplete = register ? 'new-password' : 'current-password';
    password.placeholder = register ? '至少 10 位' : '输入密码';
    $('message').textContent = '';
  }
  $('switch').onclick = () => mode(!registering);
  $('auth').onsubmit = async e => {
    e.preventDefault();
    $('enter').disabled = $('switch').disabled = true;
    try {
      const data = Object.fromEntries(new FormData(e.target));
      if (registering) {
        await post('/api/auth/register',data);
        mode(false);
        $('message').textContent = '申请已提交，请等待总管理员审批。';
      } else {
        const {user:account} = await post('/api/auth/login',data);
        e.target.reset();
        start(account);
      }
    } catch(e) { $('message').textContent=e.message; }
    finally { $('enter').disabled = $('switch').disabled = false; }
  };
  $('logout').onclick = () => post('/api/auth/logout').then(leave).catch(e=>notify(e.message));
  $('passwordForm').onsubmit = async e => {
    e.preventDefault();
    try {
      await post('/api/auth/password',Object.fromEntries(new FormData(e.target)));
      leave();
    } catch(e) { notify(e.message); }
  };
  const dialog = $('details');
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.onclose = () => $('preview').replaceChildren();
  function showDetails(task) {
    const {kind,url,prompt} = task;
    const preview = $('preview'), actions = dialog.querySelector('.actions');
    actions.replaceChildren();
    preview.replaceChildren();
    if (url) {
      const file = node(kind==='video'?'video':'img');
      file.src = url;
      file.controls = true;
      file.playsInline = true;
      file.onerror = () => preview.replaceChildren(node('p','作品已移除或暂时无法读取'));
      preview.append(file);
      const link = node('a','下载原件');
      link.href = url;
      link.download = '';
      actions.append(link);
    }
    const spec = [titles[kind],task.size,task.duration && task.duration+' 秒',status[task.status],task.created_at && date(task.created_at)].filter(Boolean);
    dialog.querySelector('p').textContent = [spec.join(' · '),prompt,task.error].filter(Boolean).join('\n\n');
    const add = (label,cmd) => {
      const b = node('button',label);
      b.onclick = () => {
        dialog.close();
        navigate('create');
        if (cmd==='reuse') board.composer.reuse(task);
        else {
          const item=board.placeTask(task);
          if (cmd!=='place') board.command(cmd,item);
        }
      };
      actions.append(b);
    };
    if (url && kind==='image' && user.image) add('修改图片','revise');
    if (url && kind==='video' && user.video) add('修改视频','revise-video');
    if (url && kind==='video' && user.video) add('续拍','extend-video');
    if (url && task.source_media) add('对照原作','compare');
    if (url && kind==='image' && user.video) add('转视频','animate');
    if (url && kind==='image' && user.image) add('用作参考','reference');
    if (task.id||task.job) add('放入画布','place');
    if (prompt && user[kind]) add('复用提示词','reuse');
    if (!dialog.open) dialog.showModal();
  }
  async function list() {
    const rev = ++revision;
    const history = current==='history';
    const out = $(history?'records':'gallery');
    for (const btn of $(current).querySelectorAll('[data-filter]'))
      btn.classList.toggle('active',btn.dataset.filter===filter);
    try {
      const result = await api(history?'/api/tasks':'/api/media');
      if (revision!==rev) return;
      const fragment = document.createDocumentFragment();
      for (const task of history ? result.tasks : result.media) {
        if (filter !== 'all' && !(history ? (filter==='live' ? ['queued','processing'].includes(task.status) :
            task.status===filter) : task.kind===filter)) continue;
        const b = node('button');
        b.className = history?'record':'tile';
        if (history) {
          b.append(node('span',titles[task.kind]),node('span',task.prompt),node('time',date(task.created_at)),
            node('b',status[task.status]));
        } else {
          const img = node('img');
          img.alt = titles[task.kind];
          img.loading = 'lazy';
          img.src = task.url+(task.kind==='video'?'/thumbnail':'');
          img.onerror = () => { img.hidden=true; };
          const caption = node('span',task.kind==='video'?'▶ 视频':'图片');
          caption.append(node('time',date(task.created)));
          b.append(img,caption);
        }
        b.onclick = () => showDetails(task);
        fragment.append(b);
      }
      out.replaceChildren(fragment.childNodes.length?fragment:node('p',filter==='all'?'还没有记录，去创作画布开始吧。':'此分类暂无记录。'));
    } catch(e) { if (rev===revision) out.replaceChildren(node('p',e.message)); }
  }
  function navigate(view) {
    if (current==='create') board.storage?.flush();
    current = view;
    revision++;
    filter = 'all';
    board.hidden = view!=='create';
    for (const section of document.querySelectorAll('.page')) section.hidden = section.id!==view;
    for (const b of document.querySelectorAll('[data-view]')) {
      b.classList.toggle('active',b.dataset.view===view);
      if (b.dataset.view===view) b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    }
    history.replaceState(null,'',view==='create'?'/#canvas':'/#'+view);
    if (['history','works'].includes(current)) list();
  }
  document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>navigate(b.dataset.view));
  document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{ filter=b.dataset.filter; list(); });
  function permissions(account) {
    Object.assign(user,account);
    board.setTools(!!user.image,!!user.video);
    const capabilities = Object.keys(titles).filter(k=>user[k]).map(k=>titles[k]);
    $('rights').textContent = capabilities.length ? '已开通 '+capabilities.join('、')+'生成权限' : '暂无生成权限，请联系总管理员';
  }
  function start(account) {
    user=account;
    $('identity').textContent=user.name;
    $('avatar').textContent=user.name.slice(0,1).toUpperCase();
    $('passwordForm').elements.username.value = user.name;
    $('console').hidden = user.role!=='owner';
    $('gate').hidden=true;
    $('app').hidden=false;
    permissions(user);
    let previous = '';
    mountBoard(board,user,api,showDetails,jobs=>{
      const count = jobs.filter(j=>!['failed','done','paused'].includes(j.phase)).length;
      $('running').textContent = count || '';
      const snapshot = jobs.map(j=>j.phase).join(',');
      if (previous!==snapshot && ['history','works'].includes(current)) list();
      previous=snapshot;
    });
    const tab = location.hash.slice(1);
    navigate(['history','works','account'].includes(tab)?tab:'create');
  }
  async function check() {
    try {
      const result = await api('/api/auth/me');
      if (!user) {
        if (result.user) start(result.user);
        else $('gate').hidden=false;
      } else if (result.user?.id !== user.id) leave();
      else if (user.image!==result.user.image || user.video!==result.user.video) permissions(result.user);
    } catch(e) {
      if (!user) { $('gate').hidden=false; $('message').textContent=e.message; }
    }
  }
  try { localStorage.removeItem('muse2api_key'); } catch {}
  check();
  setInterval(()=>{ if (user && !document.hidden) check(); },20000);
  window.addEventListener('pageshow',e=>{ if (e.persisted) check(); });
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden && user) check(); });
})();
