/* Browser workspace. Keep credentials out of task state. Only retry reads. */
async function mountBoard(board, user, api, showDetails, onChange) {
  const storage = 'muse:paused:' + user.id;
  const jobs = new Map();
  const ended = job => ['done','failed'].includes(job.phase);
  board.setTools(!!user.image, !!user.video);
  board.readiness = () => api('/readyz',{signal:AbortSignal.timeout(5000)});
  await board.open(user);

  board.readImage = file => new Promise((resolve,reject) => {
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5000000) {
      return reject(Error('请选择 5 MB 以内的 JPG、PNG 或 WebP。'));
    }
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error('图片读取失败'));
    reader.readAsDataURL(file);
  });

  function render() {
    board.update(Array.from(jobs.values(),job => ({
      id:job.id, taskId:job.taskId, parent:job.parent, kind:job.kind, prompt:job.prompt, size:job.size, duration:job.duration,
      startedAt:job.startedAt, finishedAt:job.finishedAt, phase:job.phase, url:job.url,
      error:job.error, hasReference:job.hasReference, ref:job.ref, detail:job.response ? 'info' : '',
      waitReason:job.waitReason, queueAhead:job.queueAhead, sourceMedia:job.sourceMedia,
      video_mode:job.video_mode, edit:job.edit, submit:job.submit,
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
  function apply(job,r,refresh=true) {
    job.response = r;
    job.prompt = r.prompt || job.prompt;
    job.error = '';
    const status = r.status;
    if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
      job.error = r.error?.message || r.error || '生成失败';
      job.phase = 'failed';
    } else if (status === 'completed' || status === 'succeeded') {
      const raw = r.data?.[0]?.url || r.result?.url || r.url || r.video?.url;
      let url;
      try { if (raw) url = new URL(raw,location.href); } catch { /* invalid media URL */ }
      if (url?.origin===location.origin && /^\/api\/media\/[a-z0-9_.-]+$/i.test(url.pathname)) job.url = url.pathname;
      job.phase = 'done';
    } else if (status === 'processing') job.phase = 'generating';
    else if (status === 'queued') job.phase = 'queued';
    else throw Error('无法识别任务状态');
    job.queueAhead = r.queue_ahead;
    job.waitReason = r.wait_reason || '';
    job.sourceMedia = r.source_media || job.sourceMedia;
    job.video_mode = r.video_mode || job.video_mode;
    job.edit = r.edit || job.edit;
    if (r.reference_media_list) job.reference_media_list = r.reference_media_list;
    if (ended(job)) job.finishedAt = r.updated_at ? r.updated_at * 1000 : Date.now();
    if (refresh) render();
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
      const aged = Date.now()-job.startedAt > 900000;
      const ms = aged ? 15000 : job.phase === 'generating'
        ? (job.kind === 'image' ? 600 : 1000)
        : (job.kind === 'image' ? 900 : 1400);
      if (!immediate) await wait(signal,failures ? Math.min(15000,1000*2**failures) : ms);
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
          job.phase='failed'; job.error='任务不存在或已清除';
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

  function restoreJob(r) {
    const id=r.id||r.job;
    const job={id,taskId:id,kind:r.kind,size:r.size,duration:r.duration,
      hasReference:r.has_reference,startedAt:(r.created_at||r.created)*1000,
      sourceMedia:r.source_media, video_mode:r.video_mode, edit:r.edit,
      reference_media:r.source_media, reference_media_list:r.reference_media_list,
      submit:{kind:r.kind,prompt:r.prompt,size:r.size,duration:r.duration,
        reference_media:r.source_media, reference_media_list:r.reference_media_list,
        edit:r.edit, video_mode:r.video_mode}};
    apply(job,r,false);
    jobs.set(id,job);
    return job;
  }
  board.includeTask = r=>{
    const key=r.id||r.job;
    const task={...r,status:r.status||'completed'};
    let job=Array.from(jobs.values()).find(j=>j.taskId===key);
    if (job) {
      job.poll?.abort();
      apply(job,task,false);
      save();
    } else job=restoreJob(task);
    render();
    if (!ended(job)) watch(job, true);
  };
  async function restore() {
    const {tasks} = await api('/api/tasks',{signal:AbortSignal.timeout(15000)});
    let paused;
    try { paused = new Set(JSON.parse(sessionStorage.getItem(storage) || '[]')); }
    catch { paused = new Set(); }
    const pinned=new Set();
    for (const item of [...board.scene.items,...Object.values(board.composer.drafts)]) {
      if (item.type==='job') pinned.add(item.id);
      if (item.ref?.type==='job') pinned.add(item.ref.id);
    }
    const all = tasks.filter((t,i) => (!board.saved && i < 24) || pinned.has(t.id) || ['queued','processing'].includes(t.status));
    for (const r of all.reverse()) {
      const job=restoreJob(r);
      if (!ended(job) && paused.has(r.id)) { job.phase='paused'; job.finishedAt=Date.now(); }
    }
    // Administrators can clear task records while keeping finished media.
    // Only fetch the gallery if a saved frame or reference needs it.
    let missingMedia;
    if ([...pinned].some(id=>!jobs.has(id))) {
      try {
        const {media}=await api('/api/media',{signal:AbortSignal.timeout(10000)});
        for (const file of media) {
          if (pinned.has(file.job) && !jobs.has(file.job)) restoreJob({...file,status:'completed'});
        }
      } catch (error) { missingMedia=error; }
    }
    render();
    board.finishRestore(missingMedia);
    for (const job of jobs.values()) if (!ended(job) && job.phase !== 'paused') watch(job, true);
  }

  async function submit(job,reference) {
    const body = {prompt:job.prompt,size:job.size,reference_image:reference,
      ...(job.reference_images ? {reference_images:job.reference_images} : {}),
      ...(job.reference_media ? {reference_media:job.reference_media} : {}),
      ...(job.reference_media_list ? {reference_media_list:job.reference_media_list} : {}),
      ...(job.edit ? {edit:true} : {}),
      ...(job.kind === 'video' ? {duration:job.duration} : {}),
      ...(job.video_mode ? {video_mode:job.video_mode} : {})};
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
      if (!ended(job)) watch(job, true);
    } catch(e) {
      if (jobs.get(job.id) !== job) return;
      if (job.taskId) return pause(job,e.message);
      job.phase = 'failed';
      job.finishedAt = Date.now();
      job.error = e.status && e.status < 500 ? e.message :
        (e.status ? e.message + ' ' : '') +
        '提交结果未知，请先查看任务记录，避免重复提交。';
      render();
      board.composer.checkReady();
    }
  }
  board.onCreate = (data,parent,ref) => {
    if (!user[data.kind]) { board.warn('生成权限已关闭'); return false; }
    const {reference_image,...options} = data;
    const id = CanvasUI.uid();
    const job = {...options, id, parent, ref, startedAt:Date.now(),phase:'connecting',
      hasReference:!!reference_image || !!options.reference_media || !!options.reference_images || !!options.reference_media_list,
      submit:{...options, reference_image, kind:data.kind, prompt:data.prompt, size:data.size}};
    if (Array.from(jobs.values()).filter(j=>!ended(j)).length>=32) {
      board.warn('进行中的任务已满，请等部分完成后再提交。'); return false;
    }
    jobs.set(job.id,job);
    render();
    submit(job,reference_image);
    return true;
  };
  board.onAction = (action,item) => {
    const job = jobs.get(item.id);
    if (!job) return;
    if (action === 'pause') pause(job,'只暂停查询，任务仍可能运行。');
    if (action === 'resume') watch(job,true);
    if (action === 'info') showDetails(job.response);
    if (action === 'resubmit') {
      const payload = job.submit || {
        kind:job.kind, prompt:job.prompt, size:job.size, duration:job.duration,
        reference_media:job.sourceMedia || job.reference_media,
        reference_media_list:job.reference_media_list,
        edit:job.edit, video_mode:job.video_mode
      };
      if (!payload.prompt) return board.warn('没有可重新提交的提示词');
      board.onCreate(payload, job.parent, job.ref);
    }
  };
  try { await restore(); }
  catch (e) { board.finishRestore(e); }
}
