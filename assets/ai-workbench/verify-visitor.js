// Loaded on an explicit 429 challenge only. Never replay the original action.
let loading;
function loadWidget() {
  if (window.turnstile?.render) return Promise.resolve(window.turnstile);
  if (!loading) loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    const fail = () => {
      clearTimeout(timer); script.remove(); loading = null; reject(new Error('challenge-unavailable'));
    };
    const timer = setTimeout(fail, 15000);
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timer);
      if (window.turnstile?.render) resolve(window.turnstile);
      else fail();
    };
    document.head.append(script);
  });
  return loading;
}

export async function verifyVisitor(host, siteKey, signal) {
  if (typeof siteKey !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(siteKey)) throw new Error('invalid-site-key');
  const widget = await loadWidget();
  if (signal.aborted) return;
  let id;
  try {
    const token = await new Promise((resolve, reject) => {
      const fail = () => { reject(new Error('challenge-incomplete')); return true; };
      signal.addEventListener('abort', fail, { once: true });
      id = widget.render(host, {
        sitekey: siteKey, action: 'aks_guard', appearance: 'interaction-only', size: 'compact', theme: 'dark',
        retry: 'never', 'refresh-expired': 'never', 'refresh-timeout': 'never', 'response-field': false,
        callback: resolve, 'error-callback': fail, 'expired-callback': fail, 'timeout-callback': fail,
      });
    });
    if (signal.aborted) return;
    if (typeof token !== 'string' || !token || token.length > 2048) throw new Error('challenge-incomplete');
    const response = await fetch('/api/guard/verify', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    });
    if (!response.ok || (await response.json())?.ok !== true) throw new Error('challenge-unconfirmed');
  } finally {
    if (id != null) widget.remove(id);
  }
}
