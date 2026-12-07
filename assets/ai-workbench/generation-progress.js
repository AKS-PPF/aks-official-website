// Display only: this clock never submits, retries, or changes job eligibility.
export function createGenerationProgress(bar, label) {
  let task = null, stage = 0, percent = 0, elapsed = 0, startedAt = null, timer = null;
  const key = job => job?.requestId || job?.id || null;
  const paint = value => {
    percent = Math.max(percent, value);
    bar.style.setProperty('--generation-progress', String(percent / 100));
    bar.setAttribute('aria-valuenow', String(Math.floor(percent)));
    label.textContent = `${Math.floor(percent)}%`;
  };
  const stop = () => {
    if (startedAt !== null) elapsed += performance.now() - startedAt;
    startedAt = null;
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const tick = () => {
    const seconds = (elapsed + (startedAt === null ? 0 : performance.now() - startedAt)) / 1000;
    // 20 s -> 65%, 40 s -> 85%; the slope then tapers toward (never reaches) 92%.
    const value = seconds <= 40
      ? 20 + 2.875 * seconds - .03125 * seconds * seconds
      : 85 + 7 * (1 - Math.exp(-(seconds - 40) / (56 / 3)));
    paint(Math.min(91.99, value));
  };
  return {
    update(next, job) {
      const id = key(job);
      if (id !== task || next === 1) {
        stop(); task = id; stage = 0; percent = 0; elapsed = 0;
      }
      stage = Math.max(stage, next);
      if (stage === 3) {
        // Begin only on the server's generating stage, never on admission/queueing.
        if (startedAt === null) { startedAt = performance.now(); timer = setInterval(tick, 100); }
        tick();
      } else {
        stop(); paint(stage === 4 ? 95 : stage === 2 ? 10 : 0);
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
