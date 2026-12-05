// Wire mapping: docs/WINDOWS-V1-U2-B-CONTRACT.md, Family TTL P0 / 2026-11-12.
export const FAMILY_LIFETIME = 7 * 24 * 60 * 60 * 1000;
export const FAMILY_CUTOFF = FAMILY_LIFETIME - 60 * 60 * 1000;

// Keep PostgreSQL microseconds for consistency checks, not last-ms authorization.
export function familyInstant(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match) return null;
  const [, y, m, d, h, minute, s, fraction = '', zone] = match;
  const year = Number(y), month = Number(m), day = Number(d);
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()
    || Number(h) > 23 || Number(minute) > 59 || Number(s) > 59) return null;
  const offsetHour = zone === 'Z' ? 0 : Number(zone.slice(1, 3)), offsetMinute = zone === 'Z' ? 0 : Number(zone.slice(4));
  if (offsetHour > 23 || offsetMinute > 59) return null;
  const offset = (zone[0] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute) * 60000;
  const wholeMs = Date.UTC(year, month - 1, day, Number(h), Number(minute), Number(s)) - offset;
  const micros = BigInt(wholeMs) * 1000n + BigInt(fraction.padEnd(6, '0'));
  return { micros, ms: Number(micros / 1000n), precisionMs: fraction.length > 3 ? 1 : 0 };
}

export function hasFamilyDTO(payload) { return Boolean(payload && ['familyId', 'familyPolicy', 'familySavedAt', 'familyDeleted', 'familyReviewRequired'].some(key => Object.hasOwn(payload, key))); }

export function adaptFamilyDTO(uploadId, payload, { source = 'upload' } = {}) {
  if (!payload || payload.familyId !== uploadId || payload.uploadId !== undefined && payload.uploadId !== uploadId
    || payload.uploadId === undefined && payload.id !== undefined && payload.id !== uploadId) return null;
  const saved = familyInstant(payload.familySavedAt), expires = familyInstant(payload.familyExpiresAt), cutoff = familyInstant(payload.generationCutoffAt);
  const validTimes = Boolean(saved && expires && cutoff
    && expires.micros - saved.micros === BigInt(FAMILY_LIFETIME) * 1000n && cutoff.micros - saved.micros === BigInt(FAMILY_CUTOFF) * 1000n
    && (payload.expiresAt === undefined || familyInstant(payload.expiresAt)?.micros === expires.micros));
  const validFlags = ['familyDeleted', 'familyReviewRequired'].every(key => !Object.hasOwn(payload, key) || typeof payload[key] === 'boolean');
  const validPolicy = payload.familyPolicy === 'family-v1' || source === 'upload-list' && payload.familyPolicy === undefined;
  return { saved, expires, cutoff, valid: validTimes && validFlags && validPolicy,
    policy: payload.familyPolicy, deleted: payload.familyDeleted, review: payload.familyReviewRequired,
    legacy: payload.familyPolicy === 'legacy-review' };
}

// PostgreSQL response time is an upper estimate, never an authorization token.
// Wall time is used only to INVALIDATE evidence after sleep/clock changes.
export function createServerClock({ now = () => performance.now(), wallNow = () => Date.now(), maxAgeMs = 30000 } = {}) {
  let sequence = 0, floor = 0, accepted = 0, anchor = null, fastAt = null;
  let beat = { mono: now(), wall: wallNow() }, reason = 'server-time-unavailable';
  let samples = [];
  function invalidate(why = 'revalidation-required') { floor = ++sequence; fastAt = null; reason = why; }
  function pulse() {
    const mono = now(), wall = wallNow(), dm = mono - beat.mono, dw = wall - beat.wall;
    if (!Number.isFinite(dm) || dm < 0 || dm > 5000 || !Number.isFinite(dw) || Math.abs(dw - dm) > 1000) invalidate('clock-resume-required');
    beat = { mono, wall };
  }
  function begin() { pulse(); return { sequence: ++sequence, startedAt: now(), wallAt: wallNow() }; }
  function observe(ticket, data, { ok, json, current = true, method = 'GET', path = '', receivedAt = now() } = {}) {
    const route = path.split('?')[0];
    const metadata = method === 'GET' && (route === '/healthz' || /^\/api\/(?:uploads|jobs|jobs\/[^/]+|submissions\/[^/]+|session|colors|config)$/.test(route))
      || method === 'POST' && /^\/api\/(?:uploads|uploads\/[^/]+\/select|jobs|session)$/.test(route)
      || method === 'DELETE' && /^\/api\/uploads\/[^/]+$/.test(route);
    if (!metadata || !ok || !json || !current || !ticket || ticket.sequence < Math.max(sequence, floor, accepted)
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(data?.serverTime)) return false;
    const instant = familyInstant(data.serverTime), rtt = receivedAt - ticket.startedAt;
    if (!instant || !Number.isFinite(rtt) || rtt < 0 || receivedAt > now()
      || Math.abs((wallNow() - ticket.wallAt) - rtt) > 1000) { invalidate('clock-resume-required'); return false; }
    const upper = instant.ms + rtt + 1;
    anchor = { upper: Math.max(upper, anchor ? anchor.upper + Math.max(0, receivedAt - anchor.at) : 0), at: receivedAt };
    accepted = ticket.sequence; beat = { mono: receivedAt, wall: wallNow() };
    // Only recent small metadata GETs determine p95 / establish fresh evidence.
    const fast = method === 'GET' && (route === '/healthz' || /^\/api\/(?:uploads|jobs|submissions|session|colors|config)(?:[/?]|$)/.test(path))
      && !/^\/api\/uploads\/[^/]+(?:\/thumbnail)?(?:\?|$)/.test(path) && rtt <= 10000;
    if (fast) { fastAt = receivedAt; samples.push({ at: receivedAt, rtt }); }
    samples = samples.filter(item => receivedAt - item.at <= 120000).slice(-20);
    reason = fastAt === null ? 'fast-get-required' : null;
    return true;
  }
  function read() {
    pulse(); const mono = now();
    samples = samples.filter(item => mono - item.at >= 0 && mono - item.at <= 120000);
    const sorted = samples.map(item => item.rtt).sort((a, b) => a - b);
    const p95 = sorted.length >= 5 ? sorted[Math.ceil(sorted.length * .95) - 1] : null;
    const age = anchor ? mono - anchor.at : Infinity;
    const fresh = anchor && fastAt !== null && mono - fastAt <= maxAgeMs && age >= 0 && age <= maxAgeMs && !reason;
    return { fresh: Boolean(fresh), upperNow: fresh ? anchor.upper + age : null, ageMs: age,
      marginMs: Math.max(5000, 2 * (p95 || 0)), p95RttMs: p95, sampleCount: sorted.length,
      reason: fresh ? null : reason || 'server-snapshot-stale' };
  }
  return { begin, observe, read, invalidate };
}

// getClockSample remains an isolated test seam; the app uses the shared clock.
export function createFamilyStore({ now = () => performance.now(), adapter = adaptFamilyDTO, getClockSample = () => null, clock = null, maxAgeMs = 60000 } = {}) {
  const families = new Map(); let sequence = 0;
  function begin() { return { sequence: ++sequence, startedAt: now() }; }
  const stale = (record, ticket) => ticket && ticket.sequence < Math.max(record?.sequence || 0, record?.floor || 0);
  function suspend(id, { denyView = false, ticket } = {}) {
    if (!id) return;
    const record = families.get(id) || {};
    if (stale(record, ticket)) return;
    record.floor = ++sequence; record.suspended = true;
    if (denyView) record.denied = true;
    families.set(id, record);
  }
  function restrict(id, code, ticket) {
    if (!id) return;
    const record = families.get(id) || {};
    // Explicit negative evidence is sticky without a deployed familyRevision.
    if (code === 'generation-cutoff') record.closed = true;
    else if (code === 'family-unavailable') record.unavailable = true;
    else if (code === 'family-review-required') record.review = true;
    else return;
    record.sequence = Math.max(record.sequence || 0, ticket?.sequence || 0);
    families.set(id, record);
  }
  function observe(id, payload, ticket, context = {}) {
    if (!id || !ticket || !Number.isFinite(ticket.startedAt)) return false;
    const previous = families.get(id), receivedAt = now();
    // Select acknowledges selection, not a new lifetime or proof of availability.
    if (context.source === 'select' && payload?.id === id && payload.selected === true && !hasFamilyDTO(payload)) return true;
    let data;
    try { data = adapter(id, payload, context); } catch { data = null; }
    if (data?.deleted === true || data?.review === true || data?.legacy) {
      const record = { ...previous, deleted: previous?.deleted || data.deleted === true, review: previous?.review || data.review === true || data.legacy };
      families.set(id, record);
    }
    const restricted = families.get(id);
    if (stale(previous, ticket)) return false;
    if (!data?.valid || receivedAt < ticket.startedAt) {
      families.set(id, { ...restricted, sequence: ticket.sequence, suspended: true, reason: data ? 'invalid-family-data' : 'missing-family-contract' });
      return false;
    }
    if (previous?.saved && (previous.saved.micros !== data.saved.micros || previous.expires.micros !== data.expires.micros || previous.cutoff.micros !== data.cutoff.micros)) {
      families.set(id, { ...restricted, sequence: ticket.sequence, conflict: true, suspended: true, reason: 'family-time-conflict' }); return false;
    }
    let sample = null;
    try { sample = getClockSample({ uploadId: id, ticket, receivedAt }); } catch { /* no clock proof */ }
    const clockValid = sample && Number.isSafeInteger(sample.epochMs) && Number.isFinite(sample.monotonicAt)
      && sample.monotonicAt <= receivedAt && sample.monotonicAt >= ticket.startedAt && sample.epochMs >= data.saved.ms
      && Number.isFinite(sample.uncertaintyMs) && sample.uncertaintyMs >= 0;
    if (clockValid && previous?.server !== undefined && sample.epochMs < previous.server) {
      families.set(id, { ...restricted, sequence: ticket.sequence, suspended: true, reason: 'server-clock-regression' }); return false;
    }
    const upper = clockValid ? Math.max(sample.epochMs + receivedAt - ticket.startedAt + sample.uncertaintyMs + data.saved.precisionMs,
      previous?.upper !== undefined ? previous.upper + Math.max(0, receivedAt - previous.receivedAt) : 0) : undefined;
    families.set(id, { ...restricted, saved: data.saved, expires: data.expires, cutoff: data.cutoff,
      policy: data.policy ?? previous?.policy, deleted: restricted?.deleted === true ? true : data.deleted ?? previous?.deleted,
      review: restricted?.review === true ? true : data.review ?? previous?.review,
      server: clockValid ? sample.epochMs : previous?.server, upper, receivedAt, sequence: ticket.sequence, floor: previous?.floor || 0,
      // Historical Job metadata survives unavailable families; it cannot undo
      // a filtered-list/access denial. A fresh visible upload may revalidate it.
      denied: previous?.denied === true && context.source === 'job', suspended: false, reason: clockValid ? null : 'server-time-unavailable' });
    return true;
  }
  function read(id) {
    const record = families.get(id), elapsed = record ? now() - record.receivedAt : NaN;
    const timing = clock?.read();
    const estimated = clock ? timing.upperNow ?? NaN : record?.upper + elapsed;
    const base = { state: 'needsReview', canGenerate: false, canView: true, remainingMs: null, generationRemainingMs: null,
      familySavedAt: record?.saved?.ms ?? null, familyExpiresAt: record?.expires?.ms ?? null, generationCutoffAt: record?.cutoff?.ms ?? null,
      familyPolicy: record?.policy ?? null, familyDeleted: record?.deleted ?? null, familyReviewRequired: record?.review ?? null,
      estimatedServerTime: null, reason: record?.reason || 'missing-family-contract' };
    if (record?.deleted) return { ...base, state: 'deleted', canView: false, reason: 'family-deleted' };
    if (record?.expired || record?.expires && elapsed >= 0 && estimated >= record.expires.ms) {
      record.expired = true;
      return { ...base, state: 'expired', canView: false, remainingMs: 0, generationRemainingMs: 0, reason: 'family-expired' };
    }
    if (record?.unavailable || record?.denied) return { ...base, state: 'unavailable', canView: false, reason: record.unavailable ? 'family-unavailable' : 'server-access-denied' };
    if (record?.review) return { ...base, canView: false, reason: 'family-review-required' };
    if (!record?.saved) return record?.closed ? { ...base, state: 'generationClosed', reason: 'generation-cutoff' } : base;
    if (record.conflict) return { ...base, canView: false, reason: 'family-time-conflict' };
    if (clock && Number.isFinite(estimated) && record.cutoff.ms - estimated <= timing.marginMs) record.safetyClosed = true;
    if ((record.closed || record.safetyClosed) && !Number.isFinite(estimated)) return { ...base, state: 'generationClosed', reason: record.closed ? 'generation-cutoff' : 'safety-margin' };
    if (clock && !timing.fresh) return { ...base, reason: timing.reason };
    if (!clock && !Number.isFinite(record.upper)) return base;
    if (clock && estimated < record.saved.ms) return { ...base, reason: 'family-clock-inconsistent' };
    if (!Number.isFinite(elapsed) || elapsed < 0) return { ...base, canView: false, reason: 'monotonic-clock-invalid' };
    if (record.suspended || !clock && elapsed > maxAgeMs) return { ...base, reason: record.suspended ? record.reason || 'revalidation-required' : 'server-snapshot-stale' };
    if (estimated >= record.cutoff.ms) record.closed = true;
    const closed = record.closed || record.safetyClosed;
    const complete = record.policy === 'family-v1' && record.deleted === false && record.review === false;
    return { ...base, state: closed ? 'generationClosed' : complete ? 'active' : 'needsReview', canGenerate: !closed && complete,
      remainingMs: Math.max(0, record.expires.ms - estimated), generationRemainingMs: Math.max(0, record.cutoff.ms - estimated),
      estimatedServerTime: estimated, safetyMarginMs: timing?.marginMs ?? null,
      reason: closed ? record.closed ? 'generation-cutoff' : 'safety-margin' : complete ? null : 'family-flags-unconfirmed' };
  }
  return { begin, observe, read, suspend, restrict };
}

export function familyRemainingText(ms) {
  if (!Number.isFinite(ms)) return '期限待確認';
  const seconds = Math.max(0, Math.ceil(ms / 1000)), days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600), minutes = Math.floor(seconds % 3600 / 60);
  return `約 ${days} 天 ${hours} 小時 ${minutes} 分 ${seconds % 60} 秒`;
}
