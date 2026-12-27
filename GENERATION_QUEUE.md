# Independent queue and generation timeouts

Image/video generation budgets start only after acquiring both a concurrency slot and an account. Initial slot/account waits and retry-account waits consume the separate queue budget, not generation time.

The account-pool panel exposes the independent queue timeout. Authenticated `GET/PUT /admin/generation-queue` reads or saves `{ "queue_timeout": 3600 }` in `data/generation-queue.json`; `0` means unlimited waiting. A changed queue timeout applies to new jobs. Existing image/video generation-timeout settings remain unchanged.

Task records retain account, attempt, original error, queue duration, generation-only elapsed time and total elapsed time. An original upstream failure is not overwritten when the retry deadline expires. Old task records retain their historical duration display.

Video tasks are asynchronous. For images that may wait longer than an HTTP client timeout, use `/v1/images/tasks` and poll the existing task ID; do not resubmit merely because a polling request timed out.

## Canvas and image admission

The canvas may submit many image jobs at once. `POST /api/tasks/image` and `/v1/images/tasks` accept up to `MUSE2API_IMAGE_QUEUE` unfinished image tasks (default 32). That number is a waiting-room cap, not the worker count.

A job starts generating only after it holds one concurrency slot and one free Muse account. The same account never runs two jobs at once. Extra jobs stay `queued` until a slot and account are free.

One Chromium process drives every job. Each running job gets its own `Target.createBrowserContext` session, so two accounts can generate at the same time without sharing cookies or storage. `MUSE2API_CONCURRENCY=1` still forces serial execution. On a 1 CPU / 2 GiB host with several Muse accounts, set `MUSE2API_CONCURRENCY=2`. The process also caps slots by host memory: about 2 GiB allows 2 contexts. A third loaded context measured close to the machine limit.

When Muse has already produced the file, the task is marked completed before cookie sync and page cleanup. The canvas polls a generating image about every 0.6s, and the first poll happens immediately after submit.
