// The bridge derives these values from the authenticated Owner's job records.
// Local time, the displayed photo and browser storage never authorize a job.
export function createOwnerQuota(balance, number) {
  const exhausted = '換色額度已用完';
  let timer, version = 0, current, pending;

  function render(snapshot) {
    clearTimeout(timer);
    current = snapshot;
    number.textContent = String(snapshot?.remaining ?? '—');
    balance.classList.toggle('is-low', Boolean(snapshot && snapshot.remaining <= 3));
  }
  function clear() {
    version++;
    pending?.abort();
    render(null);
  }
  function observe(data) {
    const now = Date.parse(data?.serverTime);
    const next = data?.nextAvailableAt == null ? null : Date.parse(data.nextAvailableAt);
    if (!Number.isInteger(data?.remaining) || data.remaining < 0 || data.remaining > 15
      || !Number.isFinite(now) || (next !== null && !Number.isFinite(next))) return false;
    version++;
    render({ remaining: data.remaining, held: data.held, now, next });
    if (next !== null) timer = setTimeout(refresh, Math.max(1000, next - now + 150));
    return true;
  }
  async function refresh() {
    if (document.hidden || navigator.onLine === false) return;
    const ticket = ++version;
    pending?.abort();
    const controller = pending = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/quota', {
        cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
      });
      const data = response.ok ? await response.json() : null;
      if (ticket !== version || observe(data)) return;
    } catch {
      if (ticket !== version) return;
    } finally {
      clearTimeout(timeout);
      if (pending === controller) pending = null;
    }
    render(null);
    timer = setTimeout(refresh, 30000);
  }
  function message() {
    if (current?.held) return '最後一張額度已為先前的換色保留。請稍候查看處理結果，無須重複送出。';
    if (!current?.next) return '從本輪第一張成功生成起算，滿 24 小時後將一次恢復 15 張額度。';
    const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
    });
    const day = time => Math.floor((time + 8 * 3600000) / 86400000);
    const when = day(current.now) === day(current.next) ? '今天' : '明天';
    return when + ' ' + taipeiTime.format(current.next) + ' 將一次恢復 15 張額度。';
  }
  return { clear, observe, refresh, exhausted, message };
}
