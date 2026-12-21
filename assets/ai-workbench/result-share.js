// One current, authorized display PNG in memory. No URLs, persistent storage,
// history prefetch, paid requests or automatic retry are part of this module.
export function createResultShare({ fetchResult, isCurrent, now = () => performance.now(), FileType = globalThis.File, maxBytes = 20 * 1024 * 1024, maxAgeMs = 120000, schedule = globalThis.setTimeout, cancel = globalThis.clearTimeout }) {
  let entry = null;
  function clear() { if (entry?.timer !== undefined) cancel(entry.timer); entry?.controller.abort(); entry = null; }
  function current(key) {
    if (!entry || entry.key !== key) return null;
    if (!isCurrent(entry.context) || entry.file && now() - entry.readyAt >= maxAgeMs) { clear(); return null; }
    return entry;
  }
  async function boundedBlob(response, signal, type, limit) {
    if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim() !== type) {
      await response.body?.cancel();
      throw Object.assign(Error('share-file-unavailable'), { status: response.status });
    }
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limit) { await response.body?.cancel(); throw Error('share-file-too-large'); }
    let blob;
    if (response.body?.getReader) {
      const reader = response.body.getReader(), chunks = []; let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read(); if (done) break;
          size += value.byteLength;
          if (signal.aborted || size > limit) throw Error('share-file-unavailable');
          chunks.push(value);
        }
      } catch (error) { await reader.cancel().catch(() => {}); throw error; }
      finally { reader.releaseLock(); }
      blob = new Blob(chunks, { type });
    } else blob = await response.blob();
    if (!blob.size || blob.size > limit || signal.aborted) throw Error('share-file-unavailable');
    const signature = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const valid = type === 'image/webp'
      ? String.fromCharCode(...signature.slice(0,4), ...signature.slice(8,12)) === 'RIFFWEBP'
      : [137,80,78,71,13,10,26,10].every((byte, i) => signature[i] === byte);
    if (!valid) throw Error('share-file-invalid');
    return blob;
  }
  async function readPng(path, signal) {
    const response = await fetchResult(path, { signal, cache: 'no-store' });
    return boundedBlob(response, signal, 'image/png', maxBytes);
  }
  async function readThumbnail(path, signal) {
    const response = await fetchResult(path + '/thumbnail', { signal, cache: 'no-store' });
    return boundedBlob(response, signal, 'image/webp', 1024 * 1024);
  }
  function prepare(context, { retry = false, displayPng = null } = {}) {
    if (!context || !isCurrent(context) || typeof FileType !== 'function') { clear(); return Promise.resolve(false); }
    const previous = current(context.key);
    if (previous && !(retry && previous.state === 'failed')) return previous.promise;
    clear();
    const item = { key: context.key, context, state: 'preparing', controller: new AbortController(), file: null, startedAt: now() };
    entry = item;
    item.promise = (async () => {
      try {
        // The currently decoded preview has already passed the same readPng checks.
        const blob = displayPng || await readPng(context.path, item.controller.signal);
        if (blob.type !== 'image/png') throw Error('share-file-invalid');
        if (entry !== item || !isCurrent(context) || item.controller.signal.aborted) return false;
        item.file = new FileType([blob], context.filename, { type: 'image/png' });
        item.readyAt = now(); item.prepareMs = item.readyAt - item.startedAt; item.state = 'ready';
        item.timer = schedule(() => { if (entry === item) clear(); }, maxAgeMs); item.timer?.unref?.();
        return true;
      } catch {
        if (entry === item) { item.file = null; item.state = 'failed'; }
        return false;
      }
    })();
    return item.promise;
  }
  function share(key, navigator) {
    const item = current(key);
    if (!item?.file) return { state: item?.state || 'empty' };
    if (typeof navigator?.share !== 'function' || !navigator.canShare?.({ files: [item.file] })) return { state: 'unsupported' };
    if (item.sharing) return { state: 'sharing' };
    // Deliberately synchronous up to navigator.share: never await network or
    // file decoding between the user's click and transient activation use.
    item.sharing = true;
    try {
      const completion = navigator.share({ files: [item.file] });
      return { state: 'started', completion: Promise.resolve(completion).finally(() => { item.sharing = false; }), prepareMs: item.prepareMs };
    } catch (error) { item.sharing = false; throw error; }
  }
  function shareFromClick(context, navigator, { prepareCurrent = () => prepare(context, { retry: true }), isPending = () => true } = {}) {
    const immediate = share(context.key, navigator);
    if (['started', 'sharing', 'unsupported'].includes(immediate.state)) return immediate;
    if (typeof navigator?.share !== 'function' || typeof navigator?.canShare !== 'function') return { state: 'unsupported' };
    // Only an explicit click may continue into a native share. A quick download
    // can retain transient activation; a slow one must request another tap.
    // Never synthesize a gesture or share after navigation/cancellation.
    return { state: 'preparing', completion: Promise.resolve(prepareCurrent()).then(ready => {
      if (!isPending() || !isCurrent(context)) return { state: 'cancelled' };
      if (!ready || !current(context.key)?.file) return { state: 'failed' };
      if (navigator.userActivation?.isActive !== true) return { state: 'ready' };
      return share(context.key, navigator);
    }) };
  }
  return { readPng, readThumbnail, prepare, share, shareFromClick, clear, state(key) { return current(key)?.state || 'empty'; } };
}
