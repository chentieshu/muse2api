/* Admin canvas: one creation request per action. Only reads are retried. */
(() => {
  const board = $('playBoard');
  const l = board.tr;
  const jobs = new Map();
  const storage = 'muse2api:board:1';
  const endpoint = kind => kind === 'image' ? '/v1/images/tasks' : '/v1/videos';
  const ended = job => ['done','failed'].includes(job.phase);
  let currentKey = KEY, loaded = false;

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
      error:job.error, hasReference:job.hasReference, detail:job.response ? 'json' : '',
      canPause:!!job.taskId && !ended(job) && job.phase !== 'paused',
      canResume:!!job.taskId && job.phase === 'paused'
    })));
  }
  // Never cache prompts, media, raw responses, references or credentials here.
  function save() {
    const records = Array.from(jobs.values()).filter(j=>j.taskId);
    try {
      sessionStorage.setItem(storage,JSON.stringify(records.map(j=>({
        taskId:j.taskId, kind:j.kind, size:j.size, duration:j.duration, startedAt:j.startedAt,
        hasReference:j.hasReference, paused:j.phase === 'paused', finishedAt:j.finishedAt
      }))));
    } catch {
      board.warn(l('无法保存任务号，请在任务记录中查看。','Unable to save task IDs. Check Tasks.'));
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
    const status = _normTaskStatus(r.status);
    if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
      job.error = r.error?.message || r.error || l('生成失败','Generation failed');
      job.phase = 'failed';
    } else if (status === 'succeeded') {
      const raw = r.data?.[0]?.url || r.result?.url || r.url || r.video?.url;
      let url;
      try { if (raw) url = new URL(raw,location.href); } catch { /* invalid media URL */ }
      if (url && /^\/v1\/media\/[a-z0-9_.-]+$/i.test(url.pathname)) job.url = url.pathname;
      job.phase = 'done';
      if ($('tab-media').classList.contains('active')) loadMedia();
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
        const r = await api(endpoint(job.kind)+'/'+encodeURIComponent(job.taskId),{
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

  function restore() {
    if (currentKey !== KEY || !authOK) {
      if (currentKey !== KEY) {
        try { sessionStorage.removeItem(storage); } catch { /* unavailable */ }
      }
      for (const job of jobs.values()) job.poll?.abort();
      jobs.clear();
      board.closePreview();
      $('playDetails').close();
      $('playDetails').querySelector('pre').textContent = '';
      board.clearDrafts();
      loaded = false;
      currentKey = KEY;
      render();
    }
    if (loaded || !authOK || !$('tab-play').classList.contains('active')) return;
    loaded = true;
    let records;
    try { records = JSON.parse(sessionStorage.getItem(storage) || '[]'); } catch { return; }
    if (!Array.isArray(records)) return;
    for (const r of records) {
      if (!r || !['image','video'].includes(r.kind) || !/^[a-zA-Z0-9_-]{1,132}$/.test(r.taskId)) continue;
      const job = {id:r.taskId,taskId:r.taskId,kind:r.kind,size:r.size,duration:r.duration,
        hasReference:r.hasReference,startedAt:r.startedAt,finishedAt:r.finishedAt,phase:r.paused?'paused':'submitted'};
      jobs.set(job.id,job);
    }
    for (const job of jobs.values()) if (job.phase !== 'paused') watch(job,true);
    render();
  }

  async function submit(job,reference) {
    const body = {prompt:job.prompt,size:job.size,reference_image:reference,
      ...(job.kind === 'video' ? {duration:job.duration} : {timeout:600})};
    try {
      const r = await api(endpoint(job.kind),{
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
    if (!authOK) { board.warn(l('请先验证 API Key','Verify your API key first')); return false; }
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
    if (action === 'json') {
      $('playDetails').querySelector('pre').textContent = JSON.stringify(job.response,null,2);
      $('playDetails').showModal();
    }
  };
  document.addEventListener('admin-auth',restore);
  document.querySelector('nav.tabs').addEventListener('click',e => {
    const tab = e.target.closest('button[data-t]');
    if (!tab) return;
    const active = tab.dataset.t === 'play';
    if (active || location.hash === '#canvas') {
      history.replaceState(history.state,'',location.pathname+location.search+(active?'#canvas':''));
    }
    if (active) restore();
  });
  if (location.hash === '#canvas') goTab('play');
})();
