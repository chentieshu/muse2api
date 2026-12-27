/* Browser workspace. Keep credentials out of task state. Only retry reads. */
async function mountBoard(board, user, api, showDetails, onChange) {
  const storage = 'muse:paused:' + user.id;
  const jobs = new Map();
  const l = board.tr;
  const ended = job => ['done','failed'].includes(job.phase);
  board.setTools(!!user.image, !!user.video);
  if (!user.image && !user.video) board.querySelector('.mc-empty span').textContent = '暂未开通生成权限，请联系总管理员。';

  board.readImage = file => new Promise((resolve,reject) => {
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5000000) {
      return reject(Error(l('请选择 5 MB 以内的 JPG、PNG 或 WebP。','Choose a JPG, PNG or WebP up to 5 MB.')));
    }
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error(l('图片读取失败','Cannot read image')));
    reader.readAsDataURL(file);
  });

  function render() {
    board.update(Array.from(jobs.values(),job => ({
      id:job.id, kind:job.kind, prompt:job.prompt, size:job.size, duration:job.duration,
      startedAt:job.startedAt, finishedAt:job.finishedAt, phase:job.phase, url:job.url,
      error:job.error, hasReference:job.hasReference, detail:job.response ? 'info' : '',
      canPause:!!job.taskId && !ended(job) && job.phase !== 'paused',
      canResume:!!job.taskId && job.phase === 'paused'
    })));
    onChange(Array.from(jobs.values()));
  }
  function save() {
    const paused = Array.from(jobs.values()).filter(j=>j.taskId && j.phase==='paused');
    try { sessionStorage.setItem(storage,JSON.stringify(paused.map(j=>j.taskId))); } catch {
      board.warn('无法保存暂停状态，刷新后可在我的任务中查看。');
    }
  }
  function pause(job,message) {
    job.poll?.abort();
    job.phase = 'paused';
    job.finishedAt = Date.now();
    job.error = message;
    render(); save();
  }
  function apply(job,r) {
    job.response = r;
    job.prompt = r.prompt || job.prompt;
    job.error = '';
    const status = r.status;
    if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
      job.error = r.error?.message || r.error || l('生成失败','Generation failed');
      job.phase = 'failed';
    } else if (status === 'completed' || status === 'succeeded') {
      const raw = r.data?.[0]?.url || r.result?.url || r.url || r.video?.url;
      let url;
      try { if (raw) url = new URL(raw,location.href); } catch { /* invalid media URL */ }
      if (url && /^\/api\/media\/[a-z0-9_.-]+$/i.test(url.pathname)) job.url = url.pathname;
      job.phase = 'done';

    } else if (status === 'processing') job.phase = 'generating';
    else if (status === 'queued') job.phase = 'queued';
    else throw Error(l('无法识别任务状态','Unknown task status'));
    if (ended(job)) job.finishedAt = r.updated_at ? r.updated_at * 1000 : Date.now();
    render();
  }

  function wait(signal,ms) {
    return new Promise(resolve => {
      const wake = () => {
        clearTimeout(timer);
        window.removeEventListener('online',wake);
        signal.removeEventListener('abort',wake);
        resolve();
      };
      const timer = setTimeout(wake,ms);
      window.addEventListener('online',wake);
      signal.addEventListener('abort',wake,{once:true});
    });
  }
  async function watch(job,immediate=false) {
    job.poll?.abort();
    job.poll = new AbortController();
    const {signal} = job.poll;
    let failures = 0;
    job.phase = immediate ? 'submitted' : job.phase;
    job.error = '';
    job.finishedAt = undefined;
    render(); save();
    while (!signal.aborted && !ended(job)) {
      const ms = Date.now()-job.startedAt > 900000 ? 15000 : job.kind === 'image' ? 3000 : 5000;
      if (!immediate) await wait(signal,failures ? Math.min(15000,3000*2**failures) : ms);
      immediate = false;
      if (signal.aborted) return;
      if (!navigator.onLine) { job.phase='retrying'; render(); continue; }
      try {
        const r = await api('/api/tasks/'+encodeURIComponent(job.taskId),{
          signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),cache:'no-store'
        });
        if (signal.aborted || !jobs.has(job.id)) return;
        apply(job,r);
        failures = 0;
      } catch(e) {
        if (signal.aborted) return;
        if (e.status === 404 || e.status === 410) {
          job.phase='failed'; job.error=l('任务不存在或已清除','Task missing or removed');
          job.finishedAt=Date.now(); render(); save(); return;
        }
        if ([401,403].includes(e.status) || (navigator.onLine && ++failures >= 5)) {
          pause(job,e.message); return;
        }
        job.phase = 'retrying';
        render();
      }
    }
    if (!signal.aborted) save();
  }

  async function restore() {
    const {tasks} = await api('/api/tasks');
    let paused;
    try { paused = new Set(JSON.parse(sessionStorage.getItem(storage) || '[]')); }
    catch { paused = new Set(); }
    const all = tasks.filter((t,i) => i < 24 || ['queued','processing'].includes(t.status));
    for (const r of all.reverse()) {
      const job = {id:r.id,taskId:r.id,kind:r.kind,size:r.size,duration:r.duration,
        hasReference:r.has_reference,startedAt:r.created_at*1000};
      jobs.set(job.id,job);
      apply(job,r);
      if (!ended(job) && paused.has(r.id)) { job.phase='paused'; job.finishedAt=Date.now(); }
    }
    render();
    for (const job of jobs.values()) if (!ended(job) && job.phase !== 'paused') watch(job);
  }

  async function submit(job,reference) {
    const body = {prompt:job.prompt,size:job.size,reference_image:reference,
      ...(job.kind === 'video' ? {duration:job.duration} : {})};
    try {
      const r = await api('/api/tasks/'+job.kind,{
        method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(90000),
        headers:job.kind === 'image' ? {'Idempotency-Key':job.id} : {}
      });
      if (jobs.get(job.id) !== job) return;
      if (!r?.id) throw Error();
      job.taskId = r.id;
      apply(job,r);
      save();
      if (!ended(job)) watch(job);
    } catch(e) {
      if (jobs.get(job.id) !== job) return;
      if (job.taskId) return pause(job,e.message);
      job.phase = 'failed';
      job.finishedAt = Date.now();
      job.error = e.status && e.status < 500 ? e.message :
        (e.status ? e.message + ' ' : '') +
        l('提交结果未知，请先查看任务记录，避免重复提交。','Submission uncertain. Check Tasks before resubmitting.');
      render();
    }
  }
  board.onCreate = data => {
    if (!user[data.kind]) { board.warn('生成权限已关闭'); return false; }
    const {reference_image,...options} = data;
    const id = crypto.randomUUID?.() || crypto.getRandomValues(new Uint32Array(4)).join('-');
    const job = {...options, id, startedAt:Date.now(),phase:'connecting',hasReference:!!reference_image};
    if (jobs.size >= 24) {
      const oldest = Array.from(jobs.values()).find(ended);
      if (!oldest) { board.warn(l('请先等待已有任务完成。','Wait for an existing task to finish.')); return false; }
      jobs.delete(oldest.id);
    }
    jobs.set(job.id,job);
    render();
    submit(job,reference_image);
    return true;
  };
  board.onAction = (action,item) => {
    const job = jobs.get(item.id);
    if (!job) return;
    if (action === 'pause') pause(job,l('只暂停查询，任务仍可能运行。','Checks paused. Generation may continue.'));
    if (action === 'resume') watch(job,true);
    if (action === 'info') showDetails(job.response);
  };
  board.querySelector('form').inert = true;
  try { await restore(); }
  catch (e) { board.warn(e.message); }
  finally { board.querySelector('form').inert = false; }
}
