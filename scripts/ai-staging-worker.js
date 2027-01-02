// Consumer-only bridge for this independent Pages staging project.
// Railway retains Session/Owner/Family authorization, rate limits, paid
// confirmations, requestId deduplication and unknown recovery decisions.
const upstreamOrigin = 'https://aks-ai-web-staging-staging.up.railway.app';
const projectHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)?aks-official-staging\.pages\.dev$/;
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const routes = {
  GET: new RegExp(`^/api/(?:branding/logo|quota|config|session|colors(?:/GTPU-\\d{4}/(?:reference|display|thumbnail))?|uploads|jobs(?:/active)?|uploads/${uuid}(?:/thumbnail)?|jobs/${uuid}(?:/feedback)?|submissions/${uuid}|results/${uuid}(?:/thumbnail)?)$`, 'i'),
  POST: new RegExp(`^/api/(?:guard/verify|session|uploads|jobs|confirmations|jobs/${uuid}/feedback|uploads/${uuid}/select)$`, 'i'),
  DELETE: new RegExp(`^/api/uploads/${uuid}$`, 'i'),
};
const downloadRoute = new RegExp(`^/api/results/${uuid}$`, 'i');
const privateHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Vary': 'Cookie, Origin',
};

class Rejected extends Error {
  constructor(status, code) { super(code); this.status = status; }
}

function reject(status, code) {
  return new Response(JSON.stringify({ error: { code } }), {
    status, headers: { ...privateHeaders, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function sessionCookie(raw = '') {
  const cookies = raw.split(';').map(value => value.trim())
    .filter(value => value.startsWith('__Host-aks_session='));
  if (cookies.length > 1 || cookies.length === 1 && !/^__Host-aks_session=[a-f0-9]{64}$/.test(cookies[0])) {
    throw new Rejected(401, 'unauthorized');
  }
  // In particular, never forward __Host-aks_admin or other site cookies.
  return cookies[0] || '';
}

function validateBrowserRequest(request, url) {
  if (url.protocol !== 'https:' || url.port || !projectHost.test(url.hostname)) throw new Rejected(421, 'host-rejected');
  if (/[\\%#]/.test(url.pathname + url.search) || !routes[request.method]?.test(url.pathname)) throw new Rejected(404, 'not-found');
  if (url.search && !(request.method === 'GET' && downloadRoute.test(url.pathname) && url.search === '?download=1')) {
    throw new Rejected(400, 'invalid-query');
  }
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  if (origin && origin !== url.origin) throw new Rejected(403, 'origin-rejected');
  if (site && !['same-origin', 'none'].includes(site)) throw new Rejected(403, 'cross-site-rejected');
  if (request.method !== 'GET' && (origin !== url.origin || site && site !== 'same-origin')) {
    throw new Rejected(403, 'origin-rejected');
  }
}

async function readBody(request) {
  if (request.method === 'GET') return undefined;
  const encoding = request.headers.get('Content-Encoding');
  if (encoding && encoding !== 'identity') throw new Rejected(415, 'encoding-not-supported');
  const max = request.method === 'POST' && new URL(request.url).pathname === '/api/uploads' ? 25 * 1024 * 1024 : 8192;
  if (Number(request.headers.get('Content-Length')) > max) throw new Rejected(413, 'body-too-large');
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); throw new Rejected(413, 'body-too-large'); }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}

// Only the trusted Pages edge supplies the client address. The Gateway
// receives a keyed pseudonym (rotated daily), never a browser-provided IP.
async function bridgeSource(key,request) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !/^[a-f0-9.:]{2,45}$/i.test(ip)) throw new Rejected(403,'edge-unavailable');
  const bytes = new TextEncoder();
  const signingKey = await crypto.subtle.importKey('raw', bytes.encode(key),
    { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', signingKey,
    bytes.encode(new Date().toISOString().slice(0,10)+'|'+ip));
  return Array.from(new Uint8Array(signature),v=>v.toString(16).padStart(2,'0')).join('');
}

// Staging only. Consult the same authenticated Owner's unfiltered job list,
// never the browser's selected photo, result URLs, local storage or clock.
// The API serializes real jobs per Owner and validates the original token
// and request contents on idempotent replays.
const quotaLimit = 15;
const dayMs = 24 * 60 * 60 * 1000;

// Each period begins at its first success. The first image completed at
// or after the deadline belongs to a new period, even after a long break.
function currentPeriod(times, start, now) {
  for (let i = start + 1; i < times.length; i++) {
    if (times[i] >= times[start] + dayMs) start = i;
  }
  return start < times.length && now < times[start] + dayMs ? start : times.length;
}

function ownerQuota({ jobs, serverTime }) {
  const now = Date.parse(serverTime);
  if (!Array.isArray(jobs) || !Number.isFinite(now)) throw new Error('invalid-history');
  const successes = [], seen = new Set();
  let held = 0, oldestStart = Infinity;
  for (const job of jobs) {
    if (!job?.id || !job.requestId || !['mock', 'real'].includes(job.mode)) throw new Error('invalid-job');
    if (job.mode !== 'real' || seen.has(job.id)) continue;
    seen.add(job.id);
    const created = Date.parse(job.createdAt);
    if (!Number.isFinite(created)) throw new Error('invalid-creation');
    oldestStart = Math.min(oldestStart, created);
    if (job.status === 'failed') continue;
    if (job.status === 'processing' || job.status === 'unknown') { held++; continue; }
    const finished = Date.parse(job.finishedAt);
    if (job.status !== 'success' || !Number.isFinite(finished)) throw new Error('invalid-completion');
    successes.push(finished);
  }

  // Do not truncate to the last 24 hours. An earlier success may determine
  // which side of a reset a newer success falls on.
  successes.sort((a, b) => a - b);
  const first = currentPeriod(successes, 0, now);
  if (jobs.length >= 100) {
    // The API lists the newest 100 jobs. With serialized real jobs, a
    // hidden period can extend at most one day past the oldest visible start.
    // Only use the result when all possible first visible periods agree.
    const cutoff = oldestStart + dayMs;
    if (now < cutoff) throw new Error('incomplete-history');
    for (let i = 0; i < successes.length && successes[i] < cutoff; i++) {
      if (currentPeriod(successes, i + 1, now) !== first) throw new Error('ambiguous-period');
    }
  }
  const used = successes.length - first + held;
  const resetAt = first < successes.length ? new Date(successes[first] + dayMs).toISOString() : null;
  return { remaining: Math.max(0, quotaLimit - used), held, serverTime, nextAvailableAt: resetAt };
}

function quotaResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status, headers: { ...privateHeaders, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function checkQuota(headers, body, submitting) {
  if (!headers.has('Cookie')) return reject(401, 'unauthorized');
  let input;
  if (submitting) {
    try { input = JSON.parse(new TextDecoder().decode(body)); }
    catch { return reject(400, 'invalid-json'); }
    if (input?.mode !== 'real') return null; // upstream still validates non-paid requests
    if (typeof input.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(input.requestId)) return reject(400, 'invalid-request-id');
  }
  const read = async path => {
    const result = await fetch(upstreamOrigin + path, { headers, redirect: 'manual', cache: 'no-store' });
    if (result.status !== 200 || result.headers.has('Set-Cookie')) {
      await result.body?.cancel();
      if (result.status === 401) throw new Rejected(401, 'unauthorized');
      throw new Error('no-history');
    }
    return result.json();
  };
  try {
    const history = await read('/api/jobs');
    if (submitting && Array.isArray(history.jobs)) {
      if (history.jobs.some(job => job.requestId === input.requestId)) return null;
      // Even a very old replay must go through the original SQL dedup checks.
      if (history.jobs.length >= 100) {
        const old = await read('/api/submissions/' + input.requestId).catch(() => null);
        if (old?.requestId === input.requestId) return null;
      }
    }
    const quota = ownerQuota(history);
    if (!submitting) return quotaResponse(200, quota);
    if (quota.remaining === 0) return quotaResponse(429, { error: { code: 'owner-quota-exhausted' }, quota });
    return null;
  } catch (error) {
    if (error instanceof Rejected) throw error;
    // This rejection is before forwarding a POST, not a lost write response.
    return reject(429, 'owner-quota-unavailable');
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      validateBrowserRequest(request, url);
      if (url.hostname !== 'aks-official-staging.pages.dev' || !env.AKS_PAGES_BRIDGE_KEY ||
        env.AKS_PAGES_BRIDGE_KEY.length < 40) throw new Rejected(403, 'edge-unavailable');
      const source = await bridgeSource(env.AKS_PAGES_BRIDGE_KEY, request);
      const cookie = sessionCookie(request.headers.get('Cookie') || '');
      const body = await readBody(request);
      // Build headers from an allowlist: no client Authorization, admin proof,
      // Forwarded, X-Forwarded-* or IP claims cross this trust boundary.
      const headers = new Headers({
        'X-AKS-Bridge': env.AKS_PAGES_BRIDGE_KEY,
        'X-AKS-Source': source,
        Accept: '*/*',
        'Accept-Encoding': 'identity',
        Origin: upstreamOrigin,
        'Sec-Fetch-Site': 'same-origin',
        'X-Forwarded-Proto': 'https',
      });
      if (cookie) headers.set('Cookie', cookie);
      const path = url.pathname.toLowerCase();
      if (request.method === 'GET' && path === '/api/quota') return await checkQuota(headers, body, false);
      if (request.method === 'POST' && (path === '/api/jobs' || path === '/api/confirmations')) {
        const denied = await checkQuota(headers, body, true);
        if (denied) return denied;
      }
      const type = request.headers.get('Content-Type');
      if (type && request.method !== 'GET') headers.set('Content-Type', type);
      // One upstream attempt only. A lost POST response must stay uncertain;
      // the existing frontend queries its original requestId instead of replay.
      const response = await fetch(upstreamOrigin + url.pathname + url.search, {
        method: request.method, headers, body, redirect: 'manual', cache: 'no-store',
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        return reject(502, 'upstream-redirect-rejected');
      }
      const cookies = typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie() : response.headers.getAll('Set-Cookie');
      if (cookies.length > 1 || cookies.some(value => !/^__Host-aks_session=[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=1209600$/.test(value))) {
        await response.body?.cancel();
        return reject(502, 'upstream-cookie-rejected');
      }
      const outgoing = new Headers(privateHeaders);
      for (const key of ['Content-Type', 'Content-Disposition', 'Server-Timing', 'X-AKS-Mode', 'Date']) {
        if (response.headers.has(key)) outgoing.set(key, response.headers.get(key));
      }
      // No Domain attribute: this anonymous Session belongs to the Pages host.
      for (const value of cookies) outgoing.append('Set-Cookie', value);
      return new Response(response.body, { status: response.status, headers: outgoing });
    } catch (error) {
      return reject(error instanceof Rejected ? error.status : 502,
        error instanceof Rejected ? error.message : 'upstream-unavailable');
    }
  },
};
