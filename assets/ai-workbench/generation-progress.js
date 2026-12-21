// Display only. The server decides admission and each processing transition.
export function createGenerationProgress(bar, label) {
  let task = null, stage = 0, phase = '', percent = 0, elapsed = 0, startedAt = null, timer = null;
  const key = job => job?.requestId || job?.id || null;
  const storageKey = 'aks-progress-v1';
  // Retain only the last displayed percentage in this tab. Restore only after
  // an authenticated read of the same job, never from a URL or a color choice.
  const restored = job => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey));
      if (job?.id && saved?.task === key(job) && Number.isInteger(saved.value)
        && saved.value >= 10 && saved.value <= 95) return saved.value;
    } catch { /* Tab storage may be unavailable. */ }
    return 0;
  };
  const paint = value => {
    const previous = Math.floor(percent);
    percent = Math.max(percent, value);
    const visible = Math.floor(percent);
    bar.style.setProperty('--generation-progress', String(percent / 100));
    bar.setAttribute('aria-valuenow', String(visible));
    label.textContent = `${visible}%`;
    if (visible >= 10 && previous !== visible) {
      try {
        if (visible === 100) sessionStorage.removeItem(storageKey);
        else sessionStorage.setItem(storageKey, JSON.stringify({ task, value: visible }));
      } catch { /* This hint never affects the request lock. */ }
    }
  };
  const stop = () => {
    if (startedAt !== null) elapsed += performance.now() - startedAt;
    startedAt = null;
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const tick = () => {
    if (document.hidden || navigator.onLine === false) { stop(); return; }
    const seconds = (elapsed + performance.now() - startedAt) / 1000;
    if (phase === 'submitting') {
      paint(seconds < .5 ? 10 * seconds : 5 + 4.5 * (1 - Math.exp(-1.3 * (seconds - .5))));
    } else if (phase === 'preparing') {
      paint(10 + 9.9 * (1 - Math.exp(-seconds)));
    } else {
      // AI only. 20 s -> 65%, 40 s -> 85%, tapering toward 92%.
      const value = seconds <= 40
        ? 20 + 2.875 * seconds - .03125 * seconds * seconds
        : 85 + 7 * (1 - Math.exp(-(seconds - 40) / (56 / 3)));
      paint(Math.min(91.99, value));
    }
  };
  return {
    update(next, job) {
      const id = key(job);
      if (id !== task) {
        stop(); task = id; stage = 0; phase = ''; percent = restored(job);
      }
      if (next < stage) return stage;
      stage = next;
      const step = next === 1 ? 'submitting' : next === 4 ? 'finalizing' : job.processingStage;
      if (step !== phase) { stop(); phase = step; elapsed = 0; }
      if (stage === 4) { stop(); paint(95); }
      else if (stage === 2 && step !== 'preparing') { stop(); paint(10); }
      else {
        if (startedAt === null) {
          if (stage === 3) {
            const aiElapsed = Date.parse(job.serverTime) - Date.parse(job.aiStartedAt);
            if (Number.isFinite(aiElapsed)) elapsed = Math.max(elapsed, aiElapsed);
          }
          startedAt = performance.now(); timer = setInterval(tick, 100);
        }
        tick();
      }
      return stage;
    },
    complete(job) {
      if (key(job) !== task || stage !== 4) return;
      stop(); paint(100);
    },
    stop,
  };
}
