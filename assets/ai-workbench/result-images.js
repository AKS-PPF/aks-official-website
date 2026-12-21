// Private, compressed Blobs only. The visible image and the lightbox each own
// their object URL. Neither a cache hit nor a late response can grant access.
const PREVIEWS = 12, ORIGINALS = 3, MAX_BYTES = 20 * 1024 * 1024;
const abort = () => new DOMException('Result changed', 'AbortError');
const denied = error => [401, 403, 404, 410].includes(error.status);
export function createResultImages({ source, canView, lifetime, canWarm, onDenied, now = Date.now }) {
  const cache = new Map(), pending = new Map();
  let active = 0, activeFull = 0, cooldownUntil = 0;
  const key = (job, full) => job.uploadId + '/' + job.id + (full ? '/png' : '/webp');
  function evict(id) {
    clearTimeout(cache.get(id)?.timer);
    cache.delete(id);
  }
  function remember(item, blob) {
    const ttl = Math.min(120000, lifetime(item.job));
    if (!(ttl > 0) || blob.size > MAX_BYTES) return;
    const timer = setTimeout(() => evict(item.key), ttl);
    timer.unref?.();
    cache.set(item.key, { job: item.job, full: item.full, expires: now() + ttl, timer, blob });
    const preview = cache.get(key(item.job, false));
    if (item.full && preview) preview.hadFull = true;
    let bytes = 0, previews = 0, originals = 0;
    for (const [id, entry] of [...cache].reverse()) {
      if ((entry.full ? ++originals > ORIGINALS : ++previews > PREVIEWS) || bytes + entry.blob.size > MAX_BYTES) evict(id);
      else bytes += entry.blob.size;
    }
  }
  function peek(job, full, touch = true) {
    const id = key(job, full), entry = cache.get(id);
    if (!entry) return null;
    if (entry.expires <= now() || !canView(job) || !(lifetime(job) > 0)) { evict(id); return null; }
    if (touch) { cache.delete(id); cache.set(id, entry); }
    return entry.blob;
  }
  function cancel(item) {
    pending.delete(item.key);
    item.controller?.abort();
    item.reject(abort());
  }
  function clear(keep = () => false) {
    for (const [id, entry] of cache) if (!keep(entry.job)) evict(id);
    for (const item of pending.values()) if (!keep(item.job)) cancel(item);
  }
  function pause() {
    for (const item of pending.values()) if (item.priority > 0) cancel(item);
  }
  function focus(id, behind, keepCards = true) {
    // A fast swipe can leave an old foreground fetch queued behind a slow
    // transfer. Retain only still-visible work, including a shared grid read.
    for (const item of pending.values()) {
      if (!keepCards) item.card = false;
      if (item.job.id === id || item.job.id === behind || item.card) continue;
      if (item.priority === 0 || !item.controller) cancel(item);
    }
  }
  async function run(item) {
    const { job, full } = item;
    item.controller = new AbortController();
    const { signal } = item.controller;
    active++; if (full) activeFull++;
    try {
      const blob = await (full ? source.readPng : source.readThumbnail)(job.resultUrl, signal);
      if (signal.aborted || !canView(job)) throw abort();
      remember(item, blob);
      item.resolve(blob);
    } catch (error) {
      if (!signal.aborted && error.status === 429) cooldownUntil = now() + 60000;
      if (!signal.aborted && denied(error) && canView(job)) onDenied(job.id);
      item.reject(error);
    } finally {
      if (pending.get(item.key) === item) pending.delete(item.key);
      active--; if (full) activeFull--;
      pump();
    }
  }
  // Two network reads at most, only one speculative PNG. The latest visible
  // slide takes precedence over the previous neighborhood.
  function pump() {
    for (const next of [...pending.values()].sort((a, b) => a.priority - b.priority)) {
      if (active >= 2) return;
      if (next.controller) continue;
      if (!canView(next.job) || next.priority && (!canWarm() || cooldownUntil > now())) { cancel(next); continue; }
      if (next.priority && next.full && activeFull) continue;
      void run(next);
    }
  }
  function read(job, full, priority = 0, card = false) {
    if (!canView(job)) return Promise.reject(abort());
    const cached = peek(job, full, !priority);
    if (cached) return Promise.resolve(cached);
    const id = key(job, full);
    let item = pending.get(id);
    if (item) item.priority = Math.min(priority, item.priority);
    else {
      item = { job, full, key: id, priority };
      item.promise = new Promise((resolve, reject) => Object.assign(item, { resolve, reject }));
      pending.set(id, item);
    }
    if (card) item.card = true;
    if (!priority && !item.controller && active === 2) {
      const lowest = [...pending.values()].filter(p => p.controller && p.priority && p.job.id !== job.id)
        .sort((a, b) => b.priority - a.priority)[0];
      if (lowest) cancel(lowest);
    }
    pump();
    return item.promise;
  }
  function preview(job, card = false) {
    const full = peek(job, true);
    if (full) return Promise.resolve(full);
    return read(job, false, 0, card).catch(error => {
      if (error.name === 'AbortError' || denied(error) || error.status === 429 || !canView(job)) throw error;
      return read(job, true, 0, card);
    });
  }
  function hint(job) {
    if (canWarm() && !peek(job, true, false)) void read(job, false, 1).catch(() => {});
  }
  function warm(job, jobs) {
    if (!canView(job) || !canWarm() || cooldownUntil > now() || !(lifetime(job) > 0)) return;
    const index = jobs.findIndex(other => other.id === job.id);
    if (index < 0) return;
    const neighbors = [jobs[index + 1], jobs[index - 1]].filter(Boolean);
    for (const item of pending.values()) if (item.priority && !item.controller && item.job.id !== job.id) cancel(item);
    // Protect only this neighborhood. Looking up distant previews must never
    // promote their PNGs above the active slide in the LRU.
    for (const near of [...neighbors, job]) { peek(near, false); peek(near, true); }
    for (const other of neighbors) hint(other);
    const current = read(job, true, 2).catch(() => null);
    for (let distance = 2, budget = PREVIEWS - neighbors.length - 1; distance < jobs.length && budget; distance++) {
      for (const other of [jobs[index + distance], jobs[index - distance]]) {
        if (!other || !budget) continue;
        budget--;
        if (!peek(other, true, false)) void read(other, false, 3).catch(() => {});
      }
    }
    // Swiping back and forth between two slides needn't re-fetch the PNGs at
    // both outer edges. The marker expires with the thumbnail, never on demand.
    for (const other of neighbors) if (!cache.get(key(other, false))?.hadFull) void read(other, true, 4).catch(() => {});
    return current;
  }
  return { preview, png: (job, card = false) => read(job, true, 0, card), peek, hint, warm, pause, focus, clear };
}
