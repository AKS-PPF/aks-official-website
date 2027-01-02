import { preparePhoto, sendPhoto } from './photo-prepare.js';
import { createFamilyStore, createServerClock, familyRemainingText, hasFamilyDTO } from './family-state.js';
import { createApiAdapter, sameOriginApiPath, jobLabel, resultFilename } from './api-adapter.js';

import { canGenerateColor, colorStatus, createColorPicker } from './catalog-ui.js';
import { orderedResults, visibleResult, consumerColorText } from './consumer-ui.js';
import { toggleComparison } from './comparison-ui.js';
import { wireWorkbenchLayout } from './workbench-layout.js';
import { wireLightboxGestures } from './lightbox-gestures.js';
import { workbenchLocale } from './workbench-locale.js';
import { createDialogUI } from './dialog-ui.js';
import { createResultShare } from './result-share.js';
import { createResultImages } from './result-images.js';
import { createOwnerQuota } from './owner-quota.js';
import { createGenerationProgress } from './generation-progress.js';
import { readPublicCatalog } from '../ai-integration/public-catalog.js';
import { takeColorEntryIntent } from './color-entry.js';
const ui = workbenchLocale();
document.documentElement.lang = ui.language;
ui.apply(document);

const $ = id => document.getElementById(id);
const ownerQuota = createOwnerQuota($('quota-balance'), $('quota-remaining'));
const generationProgress = createGenerationProgress($('generation-progress'), $('generation-percent'));
window.addEventListener('offline', () => generationProgress.stop());
const dialogs = createDialogUI({ document });
const configuredAdapter = document.documentElement.getAttribute('data-api-adapter') || 'local';
const integratedWorkbench = document.documentElement.getAttribute('data-workbench-integration') === 'jekyll';
const publicColors = integratedWorkbench ? readPublicCatalog(document) : [];
let colorEntryIntent = integratedWorkbench && takeColorEntryIntent({ location, history: window.history, performance, colors: publicColors });
let initialPickerCreated = false;
function notifyIntegration(name, detail) {
  if (integratedWorkbench) document.dispatchEvent(new CustomEvent(`aks:workbench-${name}`, { detail }));
}
let adapter = createApiAdapter('local'), sessionReady = true, initializationSerial = 0, initializing = false;
const STORAGE = configuredAdapter.startsWith('cloud-') ? 'aks-cloud-mock-job-v1' : 'aks-local-job-v2';
// Same-origin only for now. A separated HTTPS deployment also needs cookie,
// CORS and CSRF review; changing this value alone does not enable it safely.
const API_BASE = '';
const apiUrl = path => API_BASE + sameOriginApiPath(path);
let showingOriginal = true;
let picker;
let config, upload, selected, currentResult, busy = false, polling = false, recovering = false;
let recentPhotos = [], photoRevision = 0, recentRequest = 0;
let photoOperation = null;
const serverClock = createServerClock();
const familyStore = createFamilyStore({ clock: serverClock }), purgedFamilies = new Set();
let clockContext = 0, sessionContext = 0;
let pendingShare = null, resultPreview = null;
const resultShare = createResultShare({ fetchResult: assetFetch, isCurrent: shareContextCurrent });
const resultImages = createResultImages({
  source: resultShare,
  canView: job => sessionReady && job.uploadId === upload?.id && availableResult(job)
    && (currentResult?.id === job.id || historyJobs.has(job.id)),
  lifetime: job => familyStore.read(job.uploadId).remainingMs,
  canWarm: () => adapter.kind === 'cloud-browser' && !document.hidden && navigator.onLine !== false
    && !navigator.connection?.saveData && !['slow-2g', '2g', '3g'].includes(navigator.connection?.effectiveType),
  onDenied: invalidateResult,
});
function resetTimeContext(reason) {
  if (reason === 'session-revalidation-required') ownerQuota.clear();
  if (reason === 'session-revalidation-required' || reason === 'photo-context-changed') resultImages.clear();
  else resultImages.pause();
  clockContext++; serverClock.invalidate(reason); clearPreparedShare();
  if (reason === 'session-revalidation-required') closeLightbox({ restoreFocus: false });
}
let familyRefreshSerial = 0, familyRefreshController = null;
let historyJobs = new Map(), comparisonIds = new Set(), comparing = false, comparisonPending = false;
let historyRequest = 0, comparisonRequest = 0, comparisonIndex = 0;
let lightbox = null;
const FEEDBACK_CODES = ['color_mismatch', 'incomplete_recolor', 'material_mismatch', 'deformation', 'other'];
let feedbackView = null;
let state = {};
let phase = 'loading';
const pageId = crypto.randomUUID();
let uploadStarted, generationStarted, generationRequestId;
const measured = new Set();
let errorFocus, lastError = '', guardController;
function showProblem(text) {
  const dialog = $('problem-dialog');
  if (!dialog || lastError === text && dialog.open) return;
  guardController?.abort();
  const title = $('problem-title').querySelector('span');
  const daily = text === ui.messages.dailyFull;
  title.textContent = text === ownerQuota.exhausted ? text : daily ? ui.messages.dailyFull : text === ui.messages.guardRequired ? ui.messages.guardTitle : ui.text('ui312');
  lastError = text; $('problem-message').textContent = text === ownerQuota.exhausted ? ownerQuota.message() : daily ? ui.messages.dailyReset : text;
  if (!dialog.open) { errorFocus = document.activeElement; if (typeof dialog.showModal === 'function') dialogs.open(dialog); else dialog.setAttribute('open', ''); }

}
$('problem-close').onclick = () => { $('problem-dialog').close(); errorFocus?.focus?.(); };
$('problem-x').onclick = () => $('problem-close').click();
$('problem-dialog').onclose = () => {
  if (!$('problem-dialog').open) guardController?.abort();
  dialogs.focus(errorFocus);
};
// Keep challenge loading off the initial paint and the normal payment path.
// Verification has no access to the vehicle file, confirmation or job payload.
async function verifyIfRequired(error, nextStep) {
  if (adapter.kind !== 'cloud-browser' || error.status !== 429 || error.code !== 'challenge-required'
    || lastError !== ui.messages.guardRequired || !$('problem-dialog').open || guardController) return;
  const controller = new AbortController();
  guardController = controller;
  const host = document.createElement('div');
  $('problem-message').after(host);
  const update = text => {
    for (const id of ['problem-message', 'status', 'photo-error']) {
      if ($(id).textContent === ui.messages.guardRequired) $(id).textContent = text;
    }
  };
  const timer = setTimeout(() => controller.abort(), 120000);
  controller.signal.addEventListener('abort', () => {
    clearTimeout(timer); host.remove(); guardController = null;
    update(ui.messages.guardFailed);
  }, { once: true });
  try {
    const { verifyVisitor } = await import('./verify-visitor.js');
    if (controller.signal.aborted) return;
    await verifyVisitor(host, error.siteKey, controller.signal);
    if (!controller.signal.aborted) update(nextStep);
  } catch { if (!controller.signal.aborted) update(ui.messages.guardFailed); }
  finally { controller.abort(); }
}
function status(text) { $('status').textContent = text; if (['failed', 'unknown'].includes(phase)) showProblem(text); }
function setPhase(next, title, tone = 'neutral') {
  phase = next;
  if (['failed', 'unknown'].includes(next)) generationProgress.stop();
  $('workbench').setAttribute('data-state', next);
  $('workbench').setAttribute('aria-busy', String(['loading', 'preparing', 'uploading', 'saving', 'confirming', 'processing'].includes(next)));
  $('task-state').setAttribute('data-tone', tone);
  $('state-title').textContent = title;
}
function photoReady() {
  setPhase(upload ? 'ready' : 'empty', upload ? ui.text('ui001') : ui.text('ui002'));
  status(adapter.cloud && config?.mode === 'real' && config.realEnabled !== true ? ui.text('ui003') : canGenerateColor(config, selected, adapter.cloud)
    ? (upload ? ui.text('ui004') : ui.text('ui005'))
    : ui.text('ui006'));
}
function publicBrowsing() { return publicColors.length > 0 && (initializing || !sessionReady); }
function mergePublicColors(serverColors) {
  if (!publicColors.length) return serverColors;
  const authoritative = new Map(serverColors.map(color => [color.id, color]));
  const combined = publicColors.map(color => {
    const server = authoritative.get(color.id); authoritative.delete(color.id);
    // Public data controls presentation only. Readiness always comes from the API.
    return server ? { ...color, ...server, thumbnailUrl: color.thumbnailUrl, publicPreview: false } : color;
  });
  return [...combined, ...authoritative.values()];
}
function mountPicker(colors, revealInitialSelection = false) {
  if (picker) picker.update(colors, { selectedId: selected.id });
  else picker = createColorPicker({ document, colors, selectedId: selected.id, onSelect: chooseColor,
    revealInitialSelection, openDialog: dialogs.open, closeDialog: dialogs.close });
  initialPickerCreated = true;
}
function bootstrapPublicColors() {
  if (!publicColors.length) return;
  adapter = createApiAdapter(configuredAdapter); sessionReady = false; busy = true;
  const query = new URLSearchParams(location.search);
  const requested = query.getAll('color').length === 1 && !query.has('colors') ? query.get('color') : null;
  selected = publicColors.find(color => color.id === requested) || publicColors[0];
  config = { mode: 'real', realEnabled: false, colors: publicColors };
  mountPicker(publicColors, Boolean(requested && selected.id === requested));
  renderSelectedColor(); controls();
}
function finishPhotoEntry() { $('workbench').removeAttribute('data-entry-loading'); }
function openEntryColorAfterPhoto(id) {
  if (!colorEntryIntent || initializing || !sessionReady || busy || hasPendingSubmission()
    || upload?.id !== id || !selected || !familyStore.read(id).canView) return;
  colorEntryIntent = false;
  renderSelectedColor(); controls();
  if (!$('color-dialog').open) dialogs.open($('color-dialog'));
}
function persist() { localStorage.setItem(STORAGE, JSON.stringify(state)); }
function hasPendingSubmission() { return Boolean(state.requestId || state.safetyCheck || state.jobId && !state.colorId); }
function controls() {
  const family = renderFamilyState();
  const sessionBlocked = adapter.cloud && (!sessionReady || initializing);
  const differentColor = state.colorId && selected && state.colorId !== selected.id;
  $('generate').disabled = sessionBlocked || busy || !upload || !selected || !canGenerateColor(config, selected, adapter.cloud) || Boolean(differentColor) || !family.canGenerate;
  $('generate').textContent = phase === 'unknown' ? ui.text('ui007') : busy ? ui.text('ui008') : !upload ? ui.text('ui009')
    : !family.canGenerate ? family.state === 'deleted' ? ui.text('ui010') : family.state === 'expired' ? ui.text('ui011') : family.state === 'generationClosed' ? ui.text('ui012') : ui.text('ui013')
    : differentColor ? ui.text('ui014') : !selected?.generationReady ? colorStatus(selected || {}) : adapter.cloud && config.mode === 'real' && !config.realEnabled ? ui.text('ui015') : ui.text('ui016');
  $('current-feedback').disabled = showingOriginal || !availableResult(currentResult);
  $('share-prepare').disabled = showingOriginal || !availableResult(currentResult);
  $('delete-family').disabled = !upload || busy || !family.canView;
  $('choose').disabled = sessionBlocked || busy && !photoOperation || !config || !selected; $('replace').disabled = sessionBlocked || busy && !photoOperation || !selected;
  $('camera').disabled = $('choose').disabled;
  $('original-tab').disabled = !upload || !family.canView;
  $('result-tab').disabled = !currentResult || !family.canView;
  $('refresh-job').disabled = polling || recovering || phase === 'processing';
  $('recent-open').disabled = sessionBlocked || !config || !selected;
  $('recent-upload').disabled = sessionBlocked || busy && !photoOperation || !selected;
  for (const [index, button] of [...$('recent-list').children].entries()) button.disabled = busy || !familyStore.read(recentPhotos[index]?.id).canView;
  $('history-refresh').disabled = !upload || !family.canView;
  picker?.lock(!publicBrowsing() && (busy || hasPendingSubmission() || sessionBlocked));
  $('catalog-refresh').disabled = busy || hasPendingSubmission() || sessionBlocked;
  $('compare-open').disabled = comparisonPending || comparisonIds.size < 2 || comparisonIds.size > 3;
  renderCarousel();
}
function invalidateCloudSession(code) {
  if (!adapter.cloud) return;
  sessionReady = false; sessionContext++; resetTimeContext('session-revalidation-required');
  cancelPhotoPreparation(); clearPhoto(); recentPhotos = []; renderRecent();
  busy = true;
  // A first visit can receive a 401 before the anonymous session is created.
  // Keep recovery controls hidden until initialization settles.
  $('session-actions').hidden = $('workbench').hasAttribute('data-entry-loading');
  $('session-create').hidden = code !== 'unauthorized' || hasPendingSubmission();
  $('session-message').textContent = hasPendingSubmission()
    ? ui.text('ui017')
    : apiErrorMessage(code, ui.text('ui018'));
  controls();
}
async function assetFetch(path, options = {}) {
  const session = sessionContext;
  const response = await fetch(apiUrl(path), { credentials: 'same-origin', ...options });
  if (adapter.cloud && session !== sessionContext) throw new Error(ui.text('ui019'));
  if (adapter.cloud && [401, 403].includes(response.status)) invalidateCloudSession('session-unconfirmed');
  return response;
}
function renderFamilyState() {
  const family = familyStore.read(upload?.id);
  $('family-state').hidden = !upload;
  if (!upload) return family;
  $('family-state').setAttribute('data-state', family.state);
  $('family-remaining').textContent = family.remainingMs === null ? ui.text('ui020') : ui.text('ui021' , familyRemainingText(family.remainingMs));
  $('family-message').textContent = family.state === 'generationClosed'
    ? ui.text('ui022')
    : family.state === 'deleted' ? ui.text('ui023')
    : family.state === 'expired' ? ui.text('ui024')
    : family.canGenerate ? ui.text('ui025' , familyRemainingText(family.generationRemainingMs))
    : family.reason === 'server-time-unavailable' ? ui.text('ui026')
    : family.reason === 'family-flags-unconfirmed' ? ui.text('ui027')
    : ui.text('ui028');
  $('family-deadline').textContent = family.familyExpiresAt === null ? '' : ui.text('ui029' , new Date(family.familyExpiresAt).toLocaleString(ui.locale));
  if (!family.canView && !purgedFamilies.has(upload.id)) {
    clearPreparedShare();
    showProblem(ui.text('ui030'));
    purgedFamilies.add(upload.id); photoRevision++;
    const discardImages = node => {
      if (node.tagName === 'IMG') node.removeAttribute('src');
      for (const child of node.children) discardImages(child);
    };
    discardImages($('history')); discardImages($('compare-grid'));
    for (const [index, photo] of recentPhotos.entries()) if (photo.id === upload.id && $('recent-list').children[index]) discardImages($('recent-list').children[index]);
    resetHistory(); clearResult();
    $('preview').hidden = true; $('preview').removeAttribute('src'); $('result-load-state').hidden = true;
    $('original-tab').disabled = true; $('result-tab').disabled = true;
    renderRecent();
  } else if (family.canView) purgedFamilies.delete(upload.id);
  return family;
}
function observeFamilyResponse(path, data, ticket, expectedId = upload?.id, method = 'GET', negativeOnly = false) {
  const observe = (id, value, context) => {
    if (!negativeOnly || value?.familyDeleted === true || value?.familyReviewRequired === true || value?.familyPolicy === 'legacy-review') familyStore.observe(id, value, ticket, context);
  };
  if (path === '/api/uploads' && Array.isArray(data?.uploads)) {
    for (const photo of data.uploads) observe(photo.id, photo, { source: 'upload-list' });
  } else if (/^\/api\/uploads\/[^/]+\/select$/.test(path)) observe(path.split('/')[3], data, { source: 'select' });
  else if (method === 'DELETE' && /^\/api\/uploads\/[^/]+$/.test(path)) observe(path.split('/')[3], data, { source: 'delete' });
  else if (Array.isArray(data?.jobs)) {
    for (const job of data.jobs) if (hasFamilyDTO(job)) observe(job.uploadId, job, { source: 'job' });
  } else if (hasFamilyDTO(data)) observe(data.uploadId || expectedId || data.familyId, data, { source: 'job' });
}
async function refreshFamily({ invalidate = false, forGeneration = false } = {}) {
  if (!upload) return false;
  const id = upload.id, revision = photoRevision, serial = ++familyRefreshSerial;
  familyRefreshController?.abort(); const controller = new AbortController(); familyRefreshController = controller;
  if (invalidate) { resetTimeContext('revalidation-required'); familyStore.suspend(id); }
  controls();
  const current = () => serial === familyRefreshSerial && upload?.id === id && photoRevision === revision;
  try {
    const photos = await recent({ signal: controller.signal, isCurrent: current });
    if (!current() || photos.stale) return false;
    if (!photos.uploads.some(photo => photo.id === id)) familyStore.suspend(id, { denyView: true });
    if (!hasPendingSubmission() && (!busy || forGeneration) && photos.activeJobs?.length) {
      await restoreActive(photos.activeJobs[0]);
      return false;
    }
    if (resultPreview && resultPreview.session !== sessionContext && !showingOriginal
        && currentResult?.uploadId === id && availableResult(currentResult)) selectPreviewSource(false);
    return true;
  } catch { if (current()) familyStore.suspend(id); return false; }
  finally { if (serial === familyRefreshSerial) { familyRefreshController = null; controls(); void prepareVisibleShare(); } }
}
// Upload capabilities describe the serving backend, never a client-side upgrade
// of the local 10 MiB pipeline. Unknown/legacy servers retain that safe limit.
function uploadLimits() {
  const capability = config?.uploadCapabilities || {};
  const valid = value => Number.isSafeInteger(value) && value > 0;
  const bytes = [config?.maxUploadBytes, capability.maxInputBytes].filter(valid);
  return { bytes: Math.min(25 * 1024 * 1024, ...(bytes.length ? bytes : [10 * 1024 * 1024])),
    pixels: Math.min(40_000_000, valid(capability.maxPixels) ? capability.maxPixels : 40_000_000),
    dimension: valid(capability.maxDimension) ? Math.min(16_000, capability.maxDimension) : null };
}
function uploadSizeLabel() { return `${Number((uploadLimits().bytes / 1024 / 1024).toFixed(2))} MiB`; }
function normalizeUpload(value) {
  if (!value || typeof value.id !== 'string' || !value.id || value.id.length > 200 || /[/?#\\]/.test(value.id)) throw new Error(ui.text('ui033'));
  const base = `/api/uploads/${encodeURIComponent(value.id)}`;
  const protectedUrl = (url, thumbnail = false) => {
    if (url == null) return null;
    if (typeof url !== 'string' || ![base, ...(thumbnail ? [base + '/thumbnail'] : [])].includes(url.split('?')[0]) || /[#\\\s]/.test(url)) throw new Error(ui.text('ui034'));
    return url;
  };
  const url = protectedUrl(value.url), imageUrl = protectedUrl(value.imageUrl);
  if (value.mimeType != null && !['image/jpeg', 'image/png', 'image/webp'].includes(value.mimeType)) throw new Error(ui.text('ui035'));
  const family = {};
  for (const key of ['familyId', 'familyPolicy', 'familySavedAt', 'familyExpiresAt', 'generationCutoffAt', 'familyDeleted', 'familyReviewRequired']) {
    if (Object.hasOwn(value, key)) family[key] = value[key];
  }
  return { ...family, id: value.id, url: url || imageUrl || base, imageUrl: imageUrl || url || base,
    thumbnailUrl: protectedUrl(value.thumbnailUrl, true) || imageUrl || url || base,
    width: value.width ?? null, height: value.height ?? null, mimeType: value.mimeType ?? null,
    createdAt: value.createdAt ?? value.uploadedAt ?? null, expiresAt: value.expiresAt ?? null };
}
function normalizeJob(job) {
  if (!job || typeof job !== 'object') return job;
  if (job.familyDeleted === true || job.familyReviewRequired === true || job.familyPolicy === 'legacy-review') return { ...job, resultAvailable: false, resultUrl: null, downloadUrl: null };
  // This query route is deployed; never invent an image URL from status alone.
  return job.downloadUrl === undefined && job.resultUrl === `/api/results/${job.id}`
    ? { ...job, downloadUrl: `${job.resultUrl}?download=1` } : job;
}
function apiErrorCode(data) { return data?.error?.code || data?.code || (typeof data?.error === 'string' ? data.error : undefined); }
function apiErrorMessage(code, fallback = ui.text('ui036')) {
  return ({ 'generation-cutoff': ui.text('ui037'),
    'family-review-required': ui.text('ui038'),
    'family-unavailable': ui.text('ui039'),
    'not-found': ui.text('ui040'),
    'request-conflict': ui.text('ui041'),
    'real-disabled': ui.text('ui042'),
    'browser-real-disabled': ui.text('ui043'),
    'real-busy': ui.text('ui044'),
    'queue-full': ui.messages.queueFull,
    'owner-quota-exhausted': ownerQuota.exhausted,
    'owner-quota-unavailable': '暫時無法確認剩餘額度，這次未送出換色。請稍後再試。',
    'daily-paid-limit': ui.messages.dailyFull,
    'staging-limit': ui.messages.sessionFull,
    'temporary-cooldown': ui.messages.cooldown,
    'challenge-required': ui.messages.guardRequired,
    'real-policy-closed': ui.text('ui045'),
    'rate-limited': ui.text('ui046'),
    'confirmation-invalid': ui.text('ui047'),
    'real-confirmation-disabled': ui.text('ui048'),
    unauthorized: hasPendingSubmission() ? ui.text('ui049') : ui.text('ui319'),
    'staging-access-required': ui.text('ui050'),
    'origin-rejected': ui.text('ui051') })[code] || fallback;
}
function uploadErrorMessage(error) {
  const code = error.code;
  if (code === 'staging-limit') return ui.messages.uploadFull;
  const message = apiErrorMessage(code, ''); if (message) return message;
  if (['image-pixels-exceeded'].includes(code)) return ui.text('ui052');
  if (code === 'image-output-too-large') return ui.text('ui053');
  if (code === 'octet-stream-required') return ui.text('ui054');
  if (code === 'heic-heif-unsupported') return ui.text('ui055');
  if (code === 'animated-image-unsupported') return ui.text('ui056');
  return ({ 400: ui.text('ui057'),
    413: ui.text('ui058' , uploadSizeLabel()),
    415: ui.text('ui059'),
    422: ui.text('ui060'),
    429: ui.text('ui061'),
    503: ui.text('ui062') })[error.status]
    || (error.status ? error.message : ui.text('ui063'));
}
async function request(path, options = {}) {
  if (path === '/api/session' && options.method === 'POST') { sessionContext++; resetTimeContext('session-revalidation-required'); }
  const ticket = familyStore.begin(), expectedId = upload?.id;
  const context = clockContext, session = sessionContext, timeTicket = serverClock.begin();
  const { isCurrent = () => true, ...httpOptions } = options;
  // Only bootstrap GETs may recover once from a transient transport failure.
  // Never retry mutations, authentication denials, uploads, confirmations or Jobs.
  const retryRead = initializing && (!options.method || options.method === 'GET')
    && ['/api/session', '/api/config', '/api/colors', '/api/uploads', '/api/jobs', '/api/jobs/active'].includes(path);
  let response;
  for (let attempt = 0; ; attempt++) {
    try { response = await fetch(apiUrl(path), { credentials: 'same-origin', ...httpOptions }); }
    catch (error) { if (!retryRead || attempt || options.signal?.aborted || !(error instanceof TypeError)) throw error; continue; }
    if (!retryRead || attempt || ![502, 503, 504].includes(response.status)) break;
    await response.body?.cancel();
  }
  let data;
  try { data = await response.json(); }
  catch {
    if (adapter.cloud && [401, 403].includes(response.status) && context === clockContext && session === sessionContext
      && !options.signal?.aborted && isCurrent()) invalidateCloudSession('session-unconfirmed');
    const error = new Error(ui.text('ui064')); error.status = response.status; throw error;
  }
  const receivedAt = performance.now(); // after full body read AND JSON parsing
  const current = context === clockContext && session === sessionContext && !options.signal?.aborted && isCurrent();
  const method = options.method || 'GET';
  if (response.ok) {
    try { adapter.validateResponse(path, data, method); }
    catch (error) { if (adapter.cloud && path === '/api/session' && current) invalidateCloudSession('session-unconfirmed'); throw error; }
    const matching = path === '/api/uploads' ? Array.isArray(data?.uploads)
      : /^\/api\/uploads\/[^/]+\/select$/.test(path) ? data?.id === path.split('/')[3] && data.selected === true
      : /^\/api\/jobs\/[^/?]+$/.test(path) && !path.endsWith('/active') ? data?.id === path.split('/')[3] && (!expectedId || data.uploadId === expectedId)
      : /^\/api\/submissions\//.test(path) ? data?.requestId === path.split('/')[3] && (!expectedId || data.uploadId === expectedId)
      : Array.isArray(data?.jobs) ? adapter.cloud ? data.jobs.every(job => typeof job.uploadId === 'string') : data.jobs.every(job => !expectedId || job.uploadId === expectedId)
      : data && typeof data === 'object' && !Array.isArray(data);
    serverClock.observe(timeTicket, data, { ok: response.ok, json: /^application\/json(?:\s*;|$)/i.test(response.headers?.get('content-type') || ''),
      current: current && matching, method, path, receivedAt });
    if (current && path === '/api/session' && integratedWorkbench) void ownerQuota.refresh();
    if (session === sessionContext) observeFamilyResponse(path, data, ticket, expectedId, method, !current);
  }
  else {
    const id = /^\/api\/uploads\/[^/]+/.test(path) ? path.split('/')[3] : expectedId;
    if (session === sessionContext) familyStore.restrict(id, apiErrorCode(data), ticket);
    if (current && id && path === '/api/uploads') familyStore.suspend(id, { ticket, denyView: [401, 403, 404].includes(response.status) });
    if (current && adapter.cloud && [401, 403].includes(response.status) && ['unauthorized','session-unconfirmed'].includes(apiErrorCode(data))) invalidateCloudSession(apiErrorCode(data));
    else if (current && response.status === 401) { sessionContext++; resetTimeContext('session-revalidation-required'); }
  }
  if (upload) controls();
  if (!response.ok) {
    const code = apiErrorCode(data), error = new Error(apiErrorMessage(code, typeof data?.error === 'string' ? data.error : undefined));
    error.status = response.status; error.code = code;
    if (current && code === 'owner-quota-exhausted') ownerQuota.observe(data.quota);
    if (current && code === 'owner-quota-unavailable') void ownerQuota.refresh();
    if (current && response.status === 429 && code === 'challenge-required' && path === '/api/confirmations') {
      error.siteKey = data.error?.siteKey;
    }
    const checkingJob = polling && method === 'GET' && path.startsWith('/api/jobs/');
    const submitting = path === '/api/jobs' && method === 'POST';
    if (!checkingJob && !submitting && !(path === '/api/session' && initializing) && !path.startsWith('/api/admin/')) showProblem(error.message);
    throw error;
  }
  if (adapter.cloud && !current) { const error = new Error(ui.text('ui065')); error.code = 'stale-response'; throw error; }
  if ((/^\/api\/(?:jobs|submissions)\//.test(path) || path === '/api/jobs') && data?.id) return normalizeJob(data);
  return Array.isArray(data?.jobs) ? { ...data, jobs: data.jobs.map(job => normalizeJob({ ...job, serverTime: data.serverTime })) } : data;
}
function post(path, value) {
  return request(path, { method: 'POST', headers: adapter.writeHeaders(config.token), body: JSON.stringify(value) });
}
function hintPreview(delta) {
  const job = delta && adjacentResult(delta);
  if (job && availableResult(job)) resultImages.hint(job);
}
function releaseResultPreview() {
  if (resultPreview?.url) URL.revokeObjectURL(resultPreview.url);
  resultPreview = null;
}
// Only commit pixels after decode and the final Session/Family/slide check.
async function decodedImage(blob, current) {
  if (!current()) return null;
  const image = document.createElement('img'), url = URL.createObjectURL(blob);
  image.src = url;
  try {
    await image.decode();
    if (current()) return { image, url };
  } catch (error) {
    URL.revokeObjectURL(url); throw error;
  }
  URL.revokeObjectURL(url); return null;
}
function selectPreviewSource(original, requirePng = false) {
  const image = $('preview');
  const path = original ? upload.imageUrl : currentResult.resultUrl;
  if (!original && resultPreview?.path === path && resultPreview.session === sessionContext
      && resultPreview.revision === photoRevision && (!requirePng || resultPreview.full)) return;
  releaseResultPreview();
  resultImages.focus(original ? null : currentResult.id);
  if (original) {
    resultImages.pause();
    if (image.getAttribute('src') !== apiUrl(path)) image.src = apiUrl(path);
    return;
  }
  const job = currentResult;
  const entry = { path, session: sessionContext, revision: photoRevision };
  resultPreview = entry;
  const current = () => resultPreview === entry && entry.session === sessionContext && entry.revision === photoRevision
    && !showingOriginal && currentResult?.resultUrl === path && job.uploadId === upload?.id && sessionReady && availableResult(job);
  async function paint(blob) {
    const decoded = await decodedImage(blob, current);
    if (!decoded || !current()) {
      if (decoded) URL.revokeObjectURL(decoded.url);
      return false;
    }
    const previous = entry.url;
    entry.url = decoded.url;
    entry.full = blob.type === 'image/png';
    image.src = entry.url;
    if (previous) URL.revokeObjectURL(previous);
    return true;
  }
  // Newly finished tasks must actually show the full PNG before 100%. On a
  // history restore only the first WebP blocks the private loading placeholder.
  const first = requirePng || adapter.kind !== 'cloud-browser' ? resultImages.png(job) : resultImages.preview(job);
  entry.ready = first.then(paint).catch(() => {
    // Access denials are purged by onDenied. Keep the history entry on
    // transport errors or throttling so the user can select this slide again.
    if (current()) {
      releaseResultPreview();
      image.removeAttribute('src'); image.hidden = true;
      $('preview-error').hidden = false;
    }
    return false;
  });
  void entry.ready.then(async ready => {
    if (!ready || !current()) return;
    const png = await resultImages.warm(job, orderedResults(historyJobs.values()));
    if (!png || !current() || entry.full) return;
    if (await paint(png)) void prepareVisibleShare();
  }).catch(() => { /* Keep the decoded preview if a background upgrade fails. */ });
}
async function decodePreview() {
  const entry = resultPreview;
  if (entry && (!await entry.ready || entry !== resultPreview)) throw new Error('Preview changed');
  await $('preview').decode();
  if (entry !== resultPreview) throw new Error('Preview changed');
}
function show(original, requirePng = false) {
  showingOriginal = original;
  if (original) clearPreparedShare();
  if (original && !upload || !original && !currentResult) return;
  if (!familyStore.read(upload?.id).canView) return;
  const real = currentResult?.mode === 'real';
  $('preview-error').hidden = true; $('preview').hidden = false;
  if (original) $('result-load-state').hidden = true;
  selectPreviewSource(original, requirePng);
  $('preview').alt = original ? ui.text('ui066') : real ? ui.text('ui067') : ui.text('ui068');
  $('original-tab').setAttribute('aria-selected', String(original));
  $('result-tab').setAttribute('aria-selected', String(!original));
  $('original-tab').setAttribute('tabindex', original ? '0' : '-1');
  $('result-tab').setAttribute('tabindex', original ? '-1' : '0');
  $('stage').setAttribute('aria-label', original ? ui.text('ui069') : real ? ui.text('ui070') : ui.text('ui071'));
  $('result-tab').textContent = currentResult ? (real ? ui.text('ui072') : ui.text('ui073')) : ui.text('ui074');
  $('result-warning').hidden = original || real;
  $('download').hidden = original;
  $('preview-open').hidden = original || !availableResult(currentResult);
  $('download').setAttribute('aria-label', real ? ui.text('ui075') : ui.text('ui076'));
  $('caption').textContent = original ? ui.text('ui077') : `${real ? ui.text('ui078') : ui.text('ui079')} · ${currentResult.colorId || ui.text('ui080')} · ${currentResult.colorName}`;
  if (!original) $('download').href = currentResult.downloadUrl;

  $('current-feedback').disabled = original || !availableResult(currentResult);
  $('share-prepare').disabled = original || !availableResult(currentResult);
  renderCarousel();
  if (!original) void prepareVisibleShare();
}
function setUpload(value, { deferOriginal = false } = {}) {
  resetTimeContext('photo-context-changed');
  upload = normalizeUpload(typeof value === 'string' ? recentPhotos.find(item => item.id === value) || { id: value } : value);
  state.upload = upload; persist();
  $('upload-empty').hidden = true; $('preview').hidden = false; $('replace').hidden = false;
  if (!deferOriginal) show(true);
}
function setResult(job, { measure = true } = {}) {
  if (job.uploadId !== upload?.id || !availableResult(job)) return;
  if (currentResult?.id !== job.id) clearPreparedShare();
  currentResult = { ...job, colorName: job.colorName || config.colors.find(c => c.id === job.colorId)?.name || ui.text('ui081') };
  $('result-tab').disabled = false; show(false, measure);
  if (measure) return measureDisplay(job);
}
function focusPreview() {
  // Viewing a result and scrolling are independent: a browser/DOM failure here
  // must never undo the preview or change comparison / submission state.
  try {
    const target = $('preview-navigation'), header = $('site-header');
    const style = window.getComputedStyle(header);
    const offset = ['fixed', 'sticky'].includes(style.position)
      ? Math.max(0, header.getBoundingClientRect().height) + Math.max(0, Number.parseFloat(style.top) || 0) : 0;
    target.style.setProperty('--preview-header-offset', `${offset}px`);
    target.focus({ preventScroll: true });
    const reduced = typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'start', inline: 'nearest', behavior: reduced ? 'instant' : 'smooth' });
  } catch { /* The selected result remains usable even without safe scrolling. */ }
}
async function measureDisplay(job) {
  const needsMeasurement = !measured.has(job.id);
  measured.add(job.id);
  const revision = photoRevision;
  $('result-load-state').hidden = false; $('result-load-state').textContent = ui.text('ui082');
  const displayStarted = performance.now();
  try {
    await decodePreview();
    if (!lightboxImageSource($('preview'), job.resultUrl)) throw new Error('Preview changed');
    if (photoRevision !== revision || currentResult?.id !== job.id || !availableResult(job)) throw new Error('Preview changed');
    generationProgress.complete(job);
    $('result-load-state').hidden = true; $('processing').hidden = true;
    const now = performance.now(), samePage = state.pageId === pageId;
    const fresh = generationRequestId === job.requestId;
    if (!needsMeasurement || !adapter.capabilities.timing) return true;
    await post(`/api/jobs/${job.id}/timing`, {
      uploadRoundTripMs: samePage ? state.uploadRoundTripMs ?? null : null,
      displayMs: now - displayStarted,
      generationWaitMs: fresh && generationStarted !== undefined ? now - generationStarted : null,
      uploadToDisplayMs: samePage && fresh && uploadStarted !== undefined ? now - uploadStarted : null,
      resumed: !fresh || !samePage,
    });
    return true;
  } catch {
    measured.delete(job.id);
    if (photoRevision === revision && currentResult?.id === job.id && $('result-load-state').textContent === ui.text('ui082')) $('result-load-state').textContent = ui.text('ui083');
    return false;
  }
}
async function history() {
  if (!upload) return false;
  const id = upload.id, revision = photoRevision, serial = ++historyRequest;
  let jobs;
  try { ({ jobs } = await request(adapter.historyPath(id))); }
  catch (error) {
    if (upload?.id === id && photoRevision === revision && serial === historyRequest) {
      resetHistory(); $('history-notice').textContent = ui.text('ui084');
    }
    throw error;
  }
  if (upload?.id !== id || photoRevision !== revision || serial !== historyRequest) return false;
  historyJobs = new Map(jobs.filter(job => availableResult(job) && job.uploadId === id).map(job => [job.id, job]));
  resultImages.clear(job => historyJobs.has(job.id));
  for (const key of comparisonIds) if (!historyJobs.has(key)) comparisonIds.delete(key);
  if (currentResult && !historyJobs.has(currentResult.id)) clearResult();
  if (lightbox && (!lightboxIds().includes(lightbox.requestedId) || lightbox.job && !lightboxIds().includes(lightbox.job.id))) lightboxError(ui.text('ui085'));
  renderHistory(); renderCarousel();
  if (comparing) {
    if (comparisonIds.size < 2) exitComparison();
    else renderComparison();
  }
  if (jobs.some(job => job.uploadId === id && job.status === 'success' && !availableResult(job))) $('history-notice').textContent = ui.text('ui086');
  controls(); return true;
}
function availableResult(job) {
  return familyStore.read(job?.uploadId).canView && job?.familyDeleted !== true && job?.familyReviewRequired !== true && job?.familyPolicy !== 'legacy-review'
    && (job?.familyId === undefined || job.familyId === job.uploadId) && job?.status === 'success' && ['mock', 'real'].includes(job.mode) && /^[a-f0-9-]{36}$/.test(job.id || '')
    && job.resultAvailable !== false && job.resultUrl === `/api/results/${job.id}` && job.downloadUrl === `/api/results/${job.id}?download=1`;
}
function clearResult() {
  releaseResultPreview();
  clearPreparedShare();
  currentResult = null; $('download').hidden = true; $('download').removeAttribute('href');
  $('preview-open').hidden = true;
  $('result-tab').disabled = true; $('result-tab').textContent = ui.text('ui074'); $('result-warning').hidden = true;
  $('preview').hidden = true; $('preview').removeAttribute('src');
  if (upload) show(true);
}
function resetHistory() {
  resultImages.clear();
  historyObserver?.disconnect();
  closeLightbox({ restoreFocus: false });
  historyRequest++; historyJobs.clear(); comparisonIds.clear(); exitComparison();
  $('history').replaceChildren(); $('history-count').textContent = ui.text('ui087'); $('history-empty').hidden = false;
  $('compare-count').textContent = ui.text('ui088'); $('compare-open').disabled = true;
}
function resultText(job) {
  const date = job.finishedAt || job.startedAt;
  return `${job.mode === 'real' ? ui.text('ui089') : ui.text('ui090')} · ${date && Number.isFinite(Date.parse(date)) ? `${job.finishedAt ? ui.text('ui091') : ui.text('ui092')} ${new Date(date).toLocaleString(ui.locale)}` : ui.text('ui093')}`;
}
const historyObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) if (isIntersecting) {
    historyObserver.unobserve(target);
    const job = historyJobs.get(target.parentElement?.getAttribute('data-job-id'));
    if (job) void loadCardImage(target, job);
  }
});
async function loadCardImage(image, job, comparison = false) {
  const session = sessionContext;
  const current = () => image.isConnected && $('history-dialog').open && sessionContext === session
    && sessionReady && upload?.id === job.uploadId && historyJobs.get(job.id) === job && availableResult(job);
  if (!current()) return;
  let url;
  try {
    const blob = await (comparison || adapter.kind !== 'cloud-browser' ? resultImages.png(job, true) : resultImages.preview(job, true));
    if (!current()) return;
    image.src = url = URL.createObjectURL(blob);
    await image.decode();
  } catch {
    if (current()) $('history-notice').textContent = ui.text('ui104');
  } finally { if (url) URL.revokeObjectURL(url); }
}
function resultCard(job, comparison = false) {
  const revision = photoRevision;
  const item = document.createElement('article'); item.className = comparison ? 'comparison-card' : 'history-card';
  item.setAttribute('data-job-id', job.id); item.setAttribute('tabindex', '-1');
  const image = document.createElement('img');
  if (!comparison && historyObserver) historyObserver.observe(image);
  else queueMicrotask(() => loadCardImage(image, job, comparison));
  image.alt = `${job.colorId || ui.text('ui080')} ${job.mode === 'mock' ? ui.text('ui094') : ui.text('ui095')}`;
  image.setAttribute('role', 'button'); image.setAttribute('tabindex', '0'); image.setAttribute('aria-haspopup', 'dialog'); image.setAttribute('aria-controls', 'result-lightbox');
  image.setAttribute('aria-label', ui.text('ui096' , job.colorId || ui.text('ui080'), job.colorName || ui.text('ui081')));
  image.onclick = () => openLightbox(job.id, comparison ? 'comparison' : 'history', image);
  image.onkeydown = event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); return image.click(); } };
  const info = document.createElement('div'); info.className = 'history-info';
  for (const [tag, text] of [['strong', `${job.colorId || ui.text('ui080')} · ${job.colorName || ui.text('ui081')}`], ['small', resultText(job)], ['small', jobLabel(job)]]) {
    const textNode = document.createElement(tag); textNode.textContent = text; info.append(textNode);
  }
  const actions = document.createElement('div'); actions.className = 'history-actions';
  if (!comparison) {
    const choose = document.createElement('button'); choose.type = 'button'; choose.className = 'history-select';
    choose.setAttribute('aria-pressed', String(comparisonIds.has(job.id))); choose.textContent = comparisonIds.has(job.id) ? ui.text('ui097') : ui.text('ui098');
    choose.onclick = () => {
      if (upload?.id !== job.uploadId || photoRevision !== revision || !historyJobs.has(job.id)) return;
      const next = toggleComparison(comparisonIds, job.id);
      if (!next) { $('history-notice').textContent = ui.text('ui099'); return; }
      comparisonIds = next;
      comparisonRequest++; renderHistory();
      if (comparing) { if (comparisonIds.size < 2) exitComparison(); else renderComparison(); }
      if (lightbox && (!lightboxIds().includes(lightbox.requestedId) || lightbox.job && !lightboxIds().includes(lightbox.job.id))) lightboxError(ui.text('ui100'));
      if (lightbox) lightboxNavigation();
      $('history-notice').textContent = ui.text('ui101'); controls();
    };
    actions.append(choose);
  }
  item.append(image, info); if (!comparison) item.append(actions); return item;
}
function renderHistory() {
  historyObserver?.disconnect();
  $('history').replaceChildren();
  $('history-count').textContent = ui.text('ui102' , historyJobs.size); $('history-empty').hidden = historyJobs.size > 0;
  $('compare-count').textContent = ui.text('ui103' , comparisonIds.size);
  // Carousel dots only need job metadata. A hidden dialog must not request PNGs.
  if (!$('history-dialog').open) return;
  for (const job of historyJobs.values()) if (availableResult(job)) $('history').append(resultCard(job));
}
function exitComparison() {
  comparisonRequest++; comparing = false; comparisonPending = false;
  $('compare-view').hidden = true; $('compare-grid').replaceChildren();
}
function renderComparison() {
  if (!$('history-dialog').open) return;
  $('compare-grid').replaceChildren(); $('compare-grid').setAttribute('data-count', String(comparisonIds.size));
  for (const id of comparisonIds) if (historyJobs.has(id)) $('compare-grid').append(resultCard(historyJobs.get(id), true));
  comparisonIndex = 0; $('compare-position').textContent = `1 / ${comparisonIds.size}`;
  $('compare-view').hidden = false;
}
function invalidateResult(id) {
  resultImages.clear(job => job.id !== id);
  if (lightbox?.requestedId === id || lightbox?.job?.id === id) lightboxError(ui.text('ui085'));
  historyJobs.delete(id); comparisonIds.delete(id); comparisonRequest++;
  if (currentResult?.id === id) clearResult();
  renderHistory();
  if (comparing) { if (comparisonIds.size < 2) exitComparison(); else renderComparison(); }
  $('history-notice').textContent = ui.text('ui104'); controls();
  if (lightbox) lightboxNavigation();
}
async function downloadResult(job, revision = photoRevision, isCurrent = () => true) {
  if (!isCurrent() || !upload || upload.id !== job.uploadId || photoRevision !== revision || !availableResult(job) || (!historyJobs.has(job.id) && currentResult?.id !== job.id)) return;
  try {
    // Recheck owner and file at download time. Never retain a stale public URL or
    // fall back to a color swatch. This GET cannot create or retry an AI task.
    const response = await assetFetch(job.downloadUrl);
    if (!response.ok) throw new Error('unavailable');
    const blob = await response.blob();
    if (blob.type && blob.type !== 'image/png') throw new Error('invalid result MIME');
    if (!isCurrent() || upload?.id !== job.uploadId || photoRevision !== revision || !familyStore.read(job.uploadId).canView) return;
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = resultFilename(job);
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 0);
  } catch {
    if (isCurrent() && upload?.id === job.uploadId && photoRevision === revision) invalidateResult(job.id);
  }
}
function lightboxIds(session = lightbox) {
  if (!session || session.revision !== photoRevision || session.uploadId !== upload?.id || session.context !== sessionContext || adapter.cloud && !sessionReady) return [];
  return session.ids.filter(id => {
    if (id === 'original') return session.scope === 'preview' && familyStore.read(session.uploadId).canView;
    const job = historyJobs.get(id) || (currentResult?.id === id ? currentResult : null);
    return job?.uploadId === upload.id && availableResult(job) && (session.scope !== 'comparison' || comparisonIds.has(id));
  });
}
function lightboxImageSource(image, path, requested = false) {
  try {
    if (image === $('preview') && resultPreview) {
      return resultPreview.path === path && resultPreview.session === sessionContext && resultPreview.revision === photoRevision
        && Boolean(resultPreview.url) && (requested ? image.src : image.currentSrc) === resultPreview.url;
    }
    const source = new URL(requested ? image.src : image.currentSrc || image.src, location.href || image.currentSrc);
    const target = new URL(path, location.origin || source.origin);
    return (!location.origin || source.origin === location.origin) && source.href === target.href;
  } catch { return false; }
}
function reusableLightboxImage(path, preferred, { loading = false } = {}) {
  const images = [preferred, $('preview'), ...[...$('compare-grid').children, ...$('history').children].flatMap(card => [...card.children])];
  return images.find(image => {
    if (image?.tagName !== 'IMG' || !image.isConnected || !image.parentElement || image.hidden || image.closest?.('[hidden]')) return false;
    if (loading ? image.complete !== false : !image.complete || !(image.naturalWidth > 0)) return false;
    return lightboxImageSource(image, path, true) && (loading || lightboxImageSource(image, path));
  });
}
function restoreLightboxBorrow(session, borrowed, { discard = false } = {}) {
  const { image, placeholder, onclick, onkeydown, jobId } = borrowed;
  const permitted = !discard && session.context === sessionContext && session.revision === photoRevision && session.uploadId === upload?.id
    && (!adapter.cloud || sessionReady) && familyStore.read(session.uploadId).canView
    && (!jobId || lightboxIds(session).includes(jobId));
  if (!permitted) { image.removeAttribute('src'); image.hidden = true; }
  image.removeAttribute('data-lightbox-borrowed'); image.onclick = onclick; image.onkeydown = onkeydown;
  if (placeholder.isConnected) placeholder.replaceWith(image);
  else { image.removeAttribute('src'); image.remove(); }
}
function releaseLightboxBorrow({ discard = false } = {}) {
  const session = lightbox, borrowed = session?.borrowedImage;
  if (!borrowed) return;
  session.borrowedImage = null;
  // Restore a borrowed preview node to its existing place between slides. Keep
  // its decoded pixels and the viewer's reference; other controls still use it.
  restoreLightboxBorrow(session, borrowed, { discard });
  if (session.originalImage?.borrowed === borrowed) session.originalImage.borrowed = null;
}
function parkLightboxOriginal(session = lightbox) {
  const original = session?.originalImage;
  if (!original?.url || original.image !== $('lightbox-image')) return;
  const empty = document.createElement('img'); empty.id = 'lightbox-image'; empty.hidden = true;
  original.image.replaceWith(empty);
}
function releaseLightboxOriginal(session = lightbox, { discard = false } = {}) {
  const original = session?.originalImage;
  if (!original) return;
  original.disposed = true; original.controller?.abort();
  parkLightboxOriginal(session);
  if (original.borrowed) {
    if (session.borrowedImage === original.borrowed) session.borrowedImage = null;
    restoreLightboxBorrow(session, original.borrowed, { discard });
    original.borrowed = null;
  } else if (original.url) {
    original.image?.removeAttribute('src'); original.image?.remove();
  }
  if (original.url) URL.revokeObjectURL(original.url);
  original.image = null; original.url = null; session.originalImage = null;
}
function borrowLightboxImage(image, jobId = null) {
  releaseLightboxBorrow();
  parkLightboxOriginal();
  const placeholder = document.createElement('span'), rect = image.getBoundingClientRect();
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.style.setProperty('display', 'block');
  if (Number.isFinite(rect.width)) placeholder.style.setProperty('width', `${rect.width}px`);
  if (Number.isFinite(rect.height)) placeholder.style.setProperty('height', `${rect.height}px`);
  image.parentElement.insertBefore(placeholder, image);
  lightbox.borrowedImage = { image, placeholder, jobId, onclick: image.onclick, onkeydown: image.onkeydown };
  image.onclick = null; image.onkeydown = null; image.setAttribute('data-lightbox-borrowed', '');
  $('lightbox-image').hidden = true; $('lightbox-image').removeAttribute('src');
  if (lightbox.imageUrl) { URL.revokeObjectURL(lightbox.imageUrl); lightbox.imageUrl = null; }
  // Move the decoded, owner-authorized node itself. A cloned src can fetch again
  // under no-store and loses the immediate zoom of the image already on screen.
  $('lightbox-media').append(image);
}
function showLightboxJob(job) {
  lightbox.job = job; lightbox.displayedId = job.id; lightbox.loading = false; $('result-lightbox').setAttribute('data-job-id', job.id);
  $('lightbox-title').textContent = job.colorName || ui.text('ui081'); $('lightbox-code').textContent = job.colorId || ui.text('ui080');
  $('lightbox-mode').textContent = job.mode === 'real' ? ui.text('ui089') : ui.text('ui090');
  $('lightbox-job').textContent = jobLabel(job); $('lightbox-message').textContent = '';
  $('lightbox-media').setAttribute('aria-busy', 'false');
  $('lightbox-download').textContent = job.mode === 'real' ? ui.text('ui112') : ui.text('ui113'); $('lightbox-download').disabled = false;
  lightboxNavigation();
}
function clearLightboxImage({ discardBorrowed = false } = {}) {
  resetLightboxGestures();
  resetFeedback();
  releaseLightboxBorrow({ discard: discardBorrowed });
  releaseLightboxOriginal(lightbox, { discard: discardBorrowed });
  $('lightbox-image').hidden = true; $('lightbox-image').removeAttribute('src');
  $('lightbox-image').alt = '';
  $('lightbox-download').disabled = true; $('result-lightbox').removeAttribute('data-job-id');
  if (lightbox?.imageUrl) { URL.revokeObjectURL(lightbox.imageUrl); lightbox.imageUrl = null; }
  if (lightbox) lightbox.job = null;
  if (lightbox) lightbox.displayedId = null;
  if (lightbox) lightbox.loading = false;
  $('lightbox-media').setAttribute('aria-busy', 'false');
}
function lightboxNavigation() {
  const ids = lightboxIds(), displayed = lightbox?.displayedId, index = ids.indexOf(displayed);
  $('lightbox-position').textContent = ids.length ? `${index >= 0 ? index + 1 : '—'} / ${ids.length}` : ui.text('ui105');
  $('lightbox-dots').replaceChildren(); $('lightbox-dots').hidden = ids.length <= 1 || Boolean(feedbackView?.formOpen);
  if (ids.length > 1) for (const id of ids) {
    const dot = document.createElement('span'); dot.className = 'lightbox-dot'; dot.setAttribute('data-active', String(id === displayed));
    $('lightbox-dots').append(dot);
  }
  for (const id of ['lightbox-prev', 'lightbox-next']) { $(id).hidden = ids.length <= 1; $(id).disabled = ids.length <= 1; }
}
function lightboxError(message) {
  if (!lightbox) return;
  lightbox.sequence++; lightbox.controller?.abort(); clearLightboxImage({ discardBorrowed: true });
  $('lightbox-title').textContent = ui.text('ui106'); $('lightbox-code').textContent = '';
  $('lightbox-mode').textContent = ''; $('lightbox-job').textContent = ''; $('lightbox-message').textContent = message;
  lightboxNavigation();
}
async function openLightbox(id, scope, trigger) {
  if (scope === 'preview' && resultPreview && !resultPreview.url) {
    const entry = resultPreview;
    if (!await entry.ready || entry !== resultPreview || currentResult?.id !== id) return;
  }
  if (lightbox?.borrowedImage?.image === trigger && $('result-lightbox').open) return;
  if (!upload || adapter.cloud && !sessionReady || !familyStore.read(upload.id).canView) return;
  const original = id === 'original' && scope === 'preview';
  const candidate = historyJobs.get(id) || (currentResult?.id === id ? currentResult : null);
  if (!original && (!candidate || candidate.uploadId !== upload.id || !availableResult(candidate))) return;
  let ids = [id];
  if (scope === 'comparison') ids = [...comparisonIds];
  if (scope === 'history') ids = [...historyJobs.keys()];
  if (scope === 'preview') {
    if (busy) return;
    const jobs = new Map(historyJobs);
    if (currentResult?.uploadId === upload.id && availableResult(currentResult)) jobs.set(currentResult.id, currentResult);
    ids = ['original', ...orderedResults(jobs.values()).map(job => job.id)];
  }
  if (!ids.includes(id)) return;
  const dialog = $('result-lightbox');
  dialog.setAttribute('data-view', scope === 'feedback' ? 'feedback' : 'image');
  if (typeof dialog.showModal !== 'function') { $('history-notice').textContent = ui.text('ui107'); return; }
  if (lightbox) closeLightbox({ restoreFocus: false });
  const root = document.documentElement;
  lightbox = { ids, scope, requestedId: id, job: null, sequence: 0, revision: photoRevision, uploadId: upload.id, context: sessionContext, trigger,
    scrollX: window.scrollX, scrollY: window.scrollY, compareScrollLeft: $('compare-grid').scrollLeft, compareScrollTop: $('compare-grid').scrollTop,
    previousOffset: root.style.getPropertyValue('--lightbox-scroll-y') };
  try {
    root.style.setProperty('--lightbox-scroll-y', `${-window.scrollY}px`); root.classList.add('lightbox-open');
    dialogs.open(dialog, trigger);
  } catch { closeLightbox(); $('history-notice').textContent = ui.text('ui108'); return; }
  if (scope === 'feedback') {
    clearLightboxImage(); lightbox.job = candidate;
    $('lightbox-title').textContent = candidate.colorName || config.colors.find(color => color.id === candidate.colorId)?.name || candidate.colorId;
    $('lightbox-code').textContent = candidate.colorId;
    await checkFeedbackStatus();
    if (lightbox?.job?.id === id && lightbox.scope === 'feedback') openFeedbackForm();
    return;
  }
  return loadLightbox(id);
}
async function loadLightbox(id) {
  const session = lightbox;
  if (!session || !lightboxIds(session).includes(id)) return;
  session.controller?.abort(); session.controller = new AbortController();
  const sequence = ++session.sequence, signal = session.controller.signal;
  resetLightboxGestures();
  resetFeedback();
  const current = () => lightbox === session && session.sequence === sequence && session.revision === photoRevision && session.uploadId === upload?.id && lightboxIds(session).includes(id);
  session.requestedId = id; session.downloading = false; session.loading = true;
  resultImages.focus(id, showingOriginal ? null : currentResult?.id);
  $('result-lightbox').setAttribute('data-view', id === 'original' ? 'original' : 'image');
  if (id === 'original') return loadLightboxOriginal(session, current);
  const job = historyJobs.get(id) || (currentResult?.id === id ? currentResult : null);
  const displayed = resultPreview?.full && reusableLightboxImage(job.resultUrl, session.trigger);
  if (displayed) {
    borrowLightboxImage(displayed, id); showLightboxJob(job);
    return;
  }
  if (!session.job) { $('lightbox-title').textContent = ui.text('ui109'); $('lightbox-code').textContent = ''; $('lightbox-mode').textContent = ''; $('lightbox-job').textContent = ''; }
  $('lightbox-download').disabled = true; $('lightbox-media').setAttribute('aria-busy', 'true');
  $('lightbox-message').textContent = session.displayedId ? '' : ui.messages.imageLoading;
  lightboxNavigation();
  async function paint(blob) {
    const pending = await decodedImage(blob, current);
    if (!pending || !current()) {
      if (pending) URL.revokeObjectURL(pending.url);
      return;
    }
    parkLightboxOriginal(session);
    const previousUrl = session.imageUrl, previousImage = $('lightbox-image');
    if (!session.loading && session.displayedId === id && previousUrl) {
      // Upgrade in place; keep the same gesture target and pinch/pan transform.
      previousImage.src = pending.url; session.imageUrl = pending.url; URL.revokeObjectURL(previousUrl);
      return;
    }
    pending.image.id = 'lightbox-image';
    pending.image.alt = `${job.colorId || ui.text('ui080')} ${job.colorName || ui.text('ui081')} ${job.mode === 'mock' ? ui.text('ui111') : ui.text('ui095')}`;
    pending.image.onerror = () => { if (current()) invalidateResult(id); };
    releaseLightboxBorrow();
    previousImage.onerror = null;
    // Keep the image and label together until the next image is decoded.
    previousImage.replaceWith(pending.image); previousImage.removeAttribute('src');
    session.imageUrl = pending.url;
    showLightboxJob(job); if (previousUrl) URL.revokeObjectURL(previousUrl);
  }
  try {
    let first = resultImages.peek(job, true) || resultImages.peek(job, false);
    if (!first) {
      // Fetch the small authorized preview concurrently with cold revalidation.
      const [metadata, blob] = await Promise.all([
        request(adapter.historyPath(session.uploadId), { signal }),
        adapter.kind === 'cloud-browser' ? resultImages.preview(job) : resultImages.png(job),
      ]);
      if (!current()) return;
      if (!metadata.jobs.some(item => item.id === id && item.uploadId === session.uploadId && availableResult(item))) {
        invalidateResult(id); return;
      }
      first = blob;
    }
    await paint(first);
    if (!current()) return;
    if (first.type !== 'image/png') await paint(await resultImages.png(job));
    if (!current()) return;
    void resultImages.warm(job, orderedResults(historyJobs.values()));
    await checkFeedbackStatus();
  } catch {
    if (current() && session.displayedId !== id) {
      session.loading = false;
      $('lightbox-media').setAttribute('aria-busy', 'false');
      $('lightbox-message').textContent = ui.messages.imageFailed;
      lightboxNavigation();
    }
  }
}
function closeLightbox({ restoreFocus = true } = {}) {
  const session = lightbox;
  if (!session) return;
  session.sequence++; session.controller?.abort(); clearLightboxImage(); lightbox = null;
  resultImages.focus(showingOriginal ? null : currentResult?.id);
  const dialog = $('result-lightbox'), root = document.documentElement;
  if (dialog.open) dialogs.close(dialog, { restoreFocus });
  root.classList.remove('lightbox-open');
  if (session.previousOffset) root.style.setProperty('--lightbox-scroll-y', session.previousOffset); else root.style.removeProperty('--lightbox-scroll-y');
  $('lightbox-title').textContent = ui.text('ui109'); $('lightbox-code').textContent = ''; $('lightbox-mode').textContent = ''; $('lightbox-job').textContent = ''; $('lightbox-message').textContent = '';
  lightboxNavigation();
  if (session.revision === photoRevision) { $('compare-grid').scrollLeft = session.compareScrollLeft; $('compare-grid').scrollTop = session.compareScrollTop; }
  try {
    const target = restoreFocus && session.trigger?.isConnected && !session.trigger.hidden && !session.trigger.disabled ? session.trigger : $('preview-navigation');
    if (restoreFocus) dialogs.focus(target);
    window.scrollTo({ left: session.scrollX, top: session.scrollY, behavior: 'instant' });
  } catch { /* Closing and clearing private pixels does not depend on scrolling. */ }
}
function moveLightbox(delta) {
  const ids = lightboxIds(); if (ids.length <= 1) return;
  const index = ids.indexOf(lightbox.requestedId);
  return loadLightbox(ids[index < 0 ? 0 : (index + delta + ids.length) % ids.length]);
}
function feedbackCurrent(view = feedbackView) {
  return Boolean(view && feedbackView === view && lightbox === view.session && $('result-lightbox').open &&
    !lightbox.loading && lightbox.sequence === view.sequence && lightbox.job?.id === view.jobId &&
    lightbox.uploadId === view.uploadId && upload?.id === view.uploadId && photoRevision === view.revision);
}
function feedbackFormVisible(visible) {
  $('feedback-form').hidden = !visible; $('lightbox-media').hidden = visible;
  if (visible) $('lightbox-dots').hidden = true; else lightboxNavigation();
}
function resetFeedback() {
  feedbackView?.controller?.abort(); feedbackView = null;
  $('feedback-form').hidden = true; $('lightbox-media').hidden = false;
  $('feedback-open').hidden = false; $('feedback-open').disabled = true; $('feedback-check').hidden = true;
  $('feedback-status').textContent = adapter.capabilities.feedback ? '' : ui.text('ui114'); $('feedback-target').textContent = ''; $('feedback-error').textContent = '';
  $('feedback-comment').value = ''; $('feedback-counter').textContent = ui.text('ui115'); $('feedback-submit').disabled = true;
  $('feedback-comment').disabled = false;
  for (const code of FEEDBACK_CODES) { $(`feedback-${code}`).checked = false; $(`feedback-${code}`).disabled = false; }
}
function reportedResponse(data, view) {
  if (data?.reported === false && !data.feedback) return false;
  if (data?.reported === true && data.feedback?.jobId === view.jobId && typeof data.feedback.feedbackId === 'string' && FEEDBACK_CODES.includes(data.feedback.category)) return true;
  throw new Error('Invalid feedback response');
}
async function checkFeedbackStatus({ uncertain = false } = {}) {
  const session = lightbox, job = session?.job;
  if (!job || session.loading) return;
  resetFeedback();
  if (!adapter.capabilities.feedback) return;
  const view = { session, jobId: job.id, uploadId: session.uploadId, revision: photoRevision, sequence: session.sequence,
    state: 'checking', formOpen: false, controller: new AbortController() };
  feedbackView = view; $('feedback-status').textContent = ui.text('ui116');
  try {
    const data = await request(`/api/jobs/${view.jobId}/feedback`, { signal: view.controller.signal });
    if (!feedbackCurrent(view)) return;
    const reported = reportedResponse(data, view); view.state = reported ? 'reported' : 'unreported';
    $('feedback-open').hidden = reported; $('feedback-open').disabled = reported;
    $('feedback-status').textContent = reported ? ui.text('ui117') : uncertain ? ui.text('ui118') : '';
  } catch (error) {
    if (!feedbackCurrent(view)) return;
    if ([403, 404].includes(error.status)) { invalidateResult(view.jobId); return; }
    view.state = 'uncertain'; $('feedback-check').hidden = false;
    $('feedback-status').textContent = ui.text('ui119');
  }
}
function updateFeedbackForm() {
  const view = feedbackView, count = [...$('feedback-comment').value].length;
  $('feedback-counter').textContent = ui.text('ui120' , count);
  $('feedback-submit').disabled = !feedbackCurrent(view) || !view.formOpen || view.state !== 'form' || !FEEDBACK_CODES.some(code => $(`feedback-${code}`).checked) || count > 500;
  $('feedback-error').textContent = count > 500 ? ui.text('ui121') : '';
}
function openFeedbackForm() {
  if (!adapter.capabilities.feedback) return;
  const view = feedbackView;
  if (!feedbackCurrent(view) || view.state !== 'unreported') return;
  view.state = 'form'; view.formOpen = true; view.contentScroll = $('lightbox-content').scrollTop;
  $('feedback-target').textContent = `${lightbox.job.colorName || ui.text('ui081')} · ${lightbox.job.colorId || ui.text('ui080')}${lightbox.job.mode === 'mock' ? ui.text('ui122') : ''}`;
  feedbackFormVisible(true); $('feedback-open').hidden = true; $('lightbox-content').scrollTop = 0;
  updateFeedbackForm(); $(`feedback-${FEEDBACK_CODES[0]}`).focus({ preventScroll: true });
}
function cancelFeedbackForm() {
  const view = feedbackView; if (!view?.formOpen) return;
  if (lightbox?.scope === 'feedback') { closeLightbox(); return; }
  view.formOpen = false; feedbackFormVisible(false); $('lightbox-content').scrollTop = view.contentScroll || 0;
  if (view.state === 'form') { view.state = 'unreported'; $('feedback-open').hidden = false; $('feedback-open').disabled = false; }
  if (view.state === 'submitting') $('feedback-status').textContent = ui.text('ui123');
  ($('feedback-open').hidden || $('feedback-open').disabled ? $('lightbox-download') : $('feedback-open')).focus({ preventScroll: true });
}
async function submitFeedback(event) {
  event.preventDefault(); const view = feedbackView;
  if (!adapter.capabilities.feedback) return;
  if (!feedbackCurrent(view) || !view.formOpen || view.state !== 'form') return;
  const category = FEEDBACK_CODES.find(code => $(`feedback-${code}`).checked), comment = $('feedback-comment').value;
  if (!category || [...comment].length > 500) { updateFeedbackForm(); $('feedback-error').textContent = ui.text('ui124'); return; }
  view.state = 'submitting'; $('feedback-submit').disabled = true; $('feedback-comment').disabled = true;
  for (const code of FEEDBACK_CODES) $(`feedback-${code}`).disabled = true;
  $('feedback-status').textContent = ui.text('ui125');
  try {
    // Do not abort or automatically retry a POST: a disconnected response cannot
    // prove the server did not save it. A later GET is the authority.
    const data = await post(`/api/jobs/${view.jobId}/feedback`, { jobId: view.jobId, category, comment });
    if (!feedbackCurrent(view)) return;
    if (!reportedResponse(data, view)) throw new Error('Unconfirmed feedback');
    view.state = 'reported'; view.formOpen = false; feedbackFormVisible(false);
    $('feedback-open').hidden = true; $('feedback-status').textContent = ui.text('ui117'); $('feedback-check').hidden = true;
    (lightbox?.scope === 'feedback' ? $('lightbox-close') : $('lightbox-download')).focus({ preventScroll: true });
  } catch (error) {
    if (!feedbackCurrent(view)) return;
    if ([403, 404].includes(error.status)) { invalidateResult(view.jobId); return; }
    view.state = 'uncertain'; $('feedback-check').hidden = false;
    $('feedback-error').textContent = ui.text('ui126');
    $('feedback-status').textContent = ui.text('ui127');
  }
}
function clearPhoto() {
  releaseResultPreview();
  resetTimeContext('photo-context-changed');
  photoRevision++; upload = null; currentResult = null; delete state.upload;
  $('result-load-state').hidden = true;
  $('family-state').hidden = true;
  resetHistory();
  $('preview').hidden = true; $('preview').removeAttribute('src');
  $('preview-open').hidden = true;
  $('preview-error').hidden = true; $('upload-empty').hidden = false; $('replace').hidden = !integratedWorkbench;
  $('download').hidden = true; $('download').removeAttribute('href'); $('result-warning').hidden = true;
  $('history').replaceChildren(); $('history-count').textContent = ui.text('ui087'); $('history-empty').hidden = false;
  $('result-tab').textContent = ui.text('ui074');
  $('original-tab').setAttribute('aria-selected', 'true'); $('result-tab').setAttribute('aria-selected', 'false');
  $('caption').textContent = adapter.cloud ? ui.text('ui128') : ui.text('ui129');
}
function closeRecent() {
  $('recent-panel').close(); $('recent-open').setAttribute('aria-expanded', 'false'); $('recent-open').focus();
}
function renderRecent() {
  $('recent-list').replaceChildren();
  if (!$('recent-panel').open) return;
  $('recent-message').textContent = recentPhotos.length ? '' : ui.text('ui131');
  recentPhotos.forEach((photo, index) => {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'recent-photo';
    const family = familyStore.read(photo.id);
    button.setAttribute('aria-pressed', String(photo.id === upload?.id)); button.disabled = busy || !family.canView;
    const image = document.createElement('img'); image.loading = 'lazy';
    if (family.canView) image.src = apiUrl(photo.thumbnailUrl); image.hidden = !family.canView; image.alt = ui.text('ui132' , String(index + 1).padStart(2, '0'));
    image.onerror = () => { image.hidden = true; detail.textContent = ui.text('ui133'); if (upload?.id === photo.id) void invalidatePhoto(); };
    const info = document.createElement('span'), title = document.createElement('strong'), detail = document.createElement('small');
    title.textContent = photo.familySavedAt ? ui.date(photo.familySavedAt) : ui.text('ui134');
    detail.textContent = ui.text('ui136' , photo.familyExpiresAt ? ui.date(photo.familyExpiresAt, true) : ui.text('ui135'), photo.completedCount ?? photo.resultCount ?? 0);
    info.append(title, detail); button.append(image, info);
    button.onclick = () => selectPhoto(photo.id);
    $('recent-list').append(button);
  });
}
async function recent({ isCurrent = () => true, signal, selectedUploadId = config?.selectedUploadId } = {}) {
  const context = clockContext, serial = ++recentRequest;
  const current = () => context === clockContext && serial === recentRequest && isCurrent();
  const [result, active] = await Promise.all([
    request('/api/uploads', { signal, isCurrent: current }),
    adapter.cloud ? request('/api/jobs/active', { signal, isCurrent: current }) : Promise.resolve(null),
  ]);
  if (adapter.cloud && current()) {
    result.activeJobs = active.jobs;
    result.selectedUploadId = selectedUploadId;
  }
  if (!current()) return { ...result, stale: true };
  recentPhotos = result.uploads.map(photo => ({ ...photo, ...normalizeUpload(photo) })); renderRecent(); return result;
}
async function invalidatePhoto() {
  const pending = Boolean(state.requestId);
  clearPhoto(); if (!pending) state.uploadId = null; persist(); renderRecent();
  $('preview-error').hidden = false;
  // Losing an image must never discard an unresolved submission lock.
  if (!pending && !busy) photoReady();
  status(ui.text('ui137')); controls();
}
async function selectPhoto(id, { automatic = false, knownJob = null } = {}) {
  if (busy && !knownJob || initializing && !automatic && !knownJob) return;
  busy = true; controls(); clearPhoto();
  const selectionRevision = photoRevision;
  let chosen = false;
  try {
    let selectedPhoto = recentPhotos.find(photo => photo.id === id) || { id };
    if (knownJob && !recentPhotos.some(photo => photo.id === id)) {
      const access = await assetFetch(`/api/uploads/${id}`);
      if (!access.ok) throw new Error(ui.text('ui138'));
    } else if (!knownJob && !(automatic && adapter.cloud && config.selectedUploadId === id)) {
      selectedPhoto = { ...selectedPhoto, ...await post(`/api/uploads/${id}/select`, {}), id };
      config.selectedUploadId = id;
    }
    if (photoRevision !== selectionRevision) return;
    state = knownJob ? { ...state, uploadId: id, requestId: knownJob.requestId, jobId: knownJob.id, colorId: knownJob.colorId }
      : { uploadId: id, colorId: selected.id };
    // Resolve the first authorized slide before assigning any full-size src.
    // An active job still needs its original while the worker runs.
    persist(); setUpload(selectedPhoto, { deferOriginal: !knownJob });
    if (!knownJob) {
      await history().catch(() => status(ui.text('ui139')));
      if (photoRevision !== selectionRevision || upload?.id !== id) return;
      const first = orderedResults(historyJobs.values())[0]; if (first) setResult(first, { measure: false }); else show(true);
      photoReady();
      if (automatic) status(ui.text('ui140'));
      if (!automatic) await recent().catch(() => {});
      closeRecent();
      chosen = photoRevision === selectionRevision && upload?.id === id;
    }
  } catch (error) {
    if (error.status === 409 && !['generation-cutoff', 'family-review-required', 'request-conflict'].includes(error.code)) {
      // A different tab may have submitted since our last list read.
      try {
        const { jobs } = await request('/api/jobs/active');
        if (jobs.length) { await restoreActive(jobs[0]); return; }
      } catch {
        state.safetyCheck = true; persist(); busy = true; $('refresh-job').hidden = false;
        setPhase('unknown', ui.text('ui141'), 'error'); status(ui.text('ui142')); return;
      }
    }
    if (!knownJob && !state.requestId) { state = {}; persist(); }
    status(error.message); setPhase(knownJob || state.requestId ? 'unknown' : 'empty', ui.text('ui143'), 'error');
    if (automatic) throw error;
  } finally { if (!knownJob && !state.requestId && !state.safetyCheck) busy = false; renderRecent(); controls(); }
  if (chosen && !automatic && !knownJob) openEntryColorAfterPhoto(id);
}
// Only a validated /jobs/active response may adopt a job from another tab.
async function restoreActive(job) {
  if (polling || recovering) return;
  state = { uploadId: job.uploadId, colorId: job.colorId, requestId: job.requestId, jobId: job.id };
  persist();
  if (upload?.id !== job.uploadId) await selectPhoto(job.uploadId, { knownJob: job });
  finishPhotoEntry();
  void watch(job);
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function waitUntilActive() {
  if (!document.hidden && navigator.onLine !== false) return;
  generationProgress.stop();
  return new Promise(resolve => {
    const resume = () => {
      if (document.hidden || navigator.onLine === false) return;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      resolve();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
  });
}
// Retry only the authenticated GET for this exact job. A stale response on
// app resume is common when the Family clock is revalidated in parallel.
async function nextJob(job) {
  for (let retries = 0; ; retries++) {
    await waitUntilActive();
    try {
      const current = await request(`/api/jobs/${job.id}`, { signal: AbortSignal.timeout?.(8000) });
      if (current.requestId !== job.requestId || current.uploadId !== job.uploadId || current.colorId !== job.colorId) {
        throw new Error(ui.text('ui193'));
      }
      return current;
    } catch (error) {
      generationProgress.stop();
      const transient = error instanceof TypeError || error.name === 'TimeoutError'
        || error.code === 'stale-response' || [429, 502, 503, 504].includes(error.status);
      if (!sessionReady || !transient || retries >= 3) throw error;
      await wait(1000 * 2 ** retries);
    }
  }
}
async function watch(job) {
  if (polling) return;
  polling = true; busy = true; controls(); $('refresh-job').hidden = false;
  state.jobId = job.id; state.requestId = job.requestId; persist();
  if (job.status === 'processing' && job.mode === 'real') void ownerQuota.refresh();
  let deadline = Date.now() + 15 * 60 * 1000;
  try {
    while (job.status === 'processing') {
      setPhase('processing', ui.text('ui144'));
      generationStage(job.processingStage === 'finalizing' ? 4 : job.processingStage === 'generating' ? 3 : 2, job);
      status(ui.text('ui145' , jobLabel(job)));
      if (Date.now() > deadline) throw new Error(ui.text('ui146'));
      const started = Date.now();
      await wait(job.processingStage === 'queued' ? 2000 : 1000);
      job = await nextJob(job);
      // Background tabs can be suspended for longer than the query window.
      if (Date.now() - started > 15000) deadline = Date.now() + 15 * 60 * 1000;
    }
    if (job.mode === 'real') void ownerQuota.refresh();
    if (job.status === 'success') {
      generationStage(4, job);
      const viewable = job.uploadId === upload?.id && availableResult(job);
      if (viewable && !await setResult(job)) {
        setPhase('unknown', ui.text('ui157'), 'error'); status(ui.text('ui083')); return;
      }
      state.requestId = null; state.colorId = selected.id; persist();
      status(!viewable ? ui.text('ui147')
        : job.mode === 'real' ? ui.text('ui148') : ui.text('ui149'));
      setPhase('ready', ui.text('ui150'));
      if (viewable) status(`${job.colorId} · ${currentResult?.colorName || ''}`);
      $('refresh-job').hidden = true;
      await history().catch(() => status(ui.text('ui151')));
      if (viewable && !showingOriginal && currentResult?.id === job.id) void resultImages.warm(job, orderedResults(historyJobs.values()));
      busy = !sessionReady;
    } else if (job.status === 'failed') {
      state.requestId = null; state.colorId = selected.id; persist(); busy = false;
      setPhase('failed', ui.text('ui153'), 'error'); $('refresh-job').hidden = true;
      status(job.error || ui.text('ui152'));
    } else {
      setPhase('unknown', job.persistenceStatus === 'failed' ? ui.text('ui154') : ui.text('ui155'), 'error');
      status(job.error || ui.text('ui156'));
    }
  } catch (error) { busy = true; setPhase('unknown', ui.text('ui157'), 'error'); status(apiErrorMessage(error.code, ui.text('ui158'))); }
  finally { generationProgress.stop(); polling = false; $('processing').hidden = true; controls(); }
}
async function recover() {
  if (polling || recovering) return;
  recovering = true; busy = true; controls();
  setPhase('processing', ui.text('ui159'));
  try {
    if (state.safetyCheck) {
      const { jobs } = await request('/api/jobs/active');
      state.safetyCheck = false; persist();
      if (jobs.length) await selectPhoto(jobs[0].uploadId, { knownJob: jobs[0] });
    }
    const job = state.requestId
      ? await request(`/api/submissions/${state.requestId}`)
      : state.jobId ? await request(`/api/jobs/${state.jobId}`) : null;
    if (job && (state.jobId && job.id !== state.jobId || state.uploadId && job.uploadId !== state.uploadId)) {
      throw new Error(ui.text('ui193'));
    }
    if (job) await watch(job);
    else { busy = false; photoReady(); controls(); }
  } catch (error) {
    $('refresh-job').hidden = false;
    setPhase('unknown', ui.text('ui141'), 'error');
    status(apiErrorMessage(error.code, ui.text('ui160')));
  } finally { recovering = false; controls(); }
}
$('refresh-job').onclick = recover;
$('history-refresh').onclick = async () => { try { await history(); } catch { /* history() already clears unsafe comparison state */ } };
$('compare-open').onclick = async () => {
  if (!upload || comparisonPending || comparisonIds.size < 2 || comparisonIds.size > 3) return;
  const revision = photoRevision, attempt = ++comparisonRequest;
  comparisonPending = true; controls();
  try {
    const refreshed = await history();
    if (!refreshed || revision !== photoRevision || attempt !== comparisonRequest) return;
    if (comparisonIds.size < 2) { $('history-notice').textContent = ui.text('ui161'); return; }
    comparing = true; renderComparison(); $('compare-grid').focus();
  } catch { /* Keep task locks untouched and never retry generation. */ }
  finally { if (revision === photoRevision) { comparisonPending = false; controls(); } }
};
$('compare-exit').onclick = () => { exitComparison(); controls(); $('compare-open').focus(); };
$('compare-original').onclick = () => { show(true); controls(); focusPreview(); };
function moveComparison(delta) {
  if (!comparing || !$('compare-grid').children.length) return;
  comparisonIndex = Math.max(0, Math.min($('compare-grid').children.length - 1, comparisonIndex + delta));
  const card = $('compare-grid').children[comparisonIndex]; card.focus(); card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('compare-position').textContent = `${comparisonIndex + 1} / ${comparisonIds.size}`;
}
$('compare-prev').onclick = () => moveComparison(-1);
$('compare-next').onclick = () => moveComparison(1);
$('compare-grid').onscroll = () => {
  const grid = $('compare-grid');
  if (!comparing || !grid.clientWidth || grid.scrollWidth <= grid.clientWidth) return;
  comparisonIndex = Math.max(0, Math.min(grid.children.length - 1, Math.round(grid.scrollLeft / grid.clientWidth)));
  $('compare-position').textContent = `${comparisonIndex + 1} / ${comparisonIds.size}`;
};
$('compare-grid').onkeydown = event => {
  if (event.key === 'Escape') { event.preventDefault(); $('compare-exit').click(); }
  else if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); moveComparison(event.key === 'ArrowLeft' ? -1 : 1); }
};
$('download').onclick = event => {
  event.preventDefault();
  // Both toolbar actions prepare a protected PNG before a fresh system-share gesture.
  // Explicit PNG download remains inside that dialog as the fallback.
  return $('share-prepare').onclick();
};
$('preview-open').onclick = () => {
  return openLightbox(showingOriginal ? 'original' : currentResult?.id, 'preview', $('preview-open'));
};
$('lightbox-close').onclick = () => closeLightbox();
$('result-lightbox').oncancel = event => { event.preventDefault(); if (feedbackView?.formOpen) cancelFeedbackForm(); else closeLightbox(); };
$('result-lightbox').onclose = () => { if (!$('result-lightbox').open) closeLightbox(); };
$('lightbox-prev').onclick = () => moveLightbox(-1);
$('lightbox-next').onclick = () => moveLightbox(1);
$('feedback-open').onclick = openFeedbackForm;
$('feedback-cancel').onclick = cancelFeedbackForm;
$('feedback-check').onclick = async () => { await checkFeedbackStatus({ uncertain: true }); if (lightbox?.scope === 'feedback') openFeedbackForm(); };
$('feedback-form').onsubmit = submitFeedback;
$('feedback-comment').oninput = updateFeedbackForm;
for (const code of FEEDBACK_CODES) $(`feedback-${code}`).onchange = updateFeedbackForm;
$('lightbox-download').onclick = async () => {
  const session = lightbox, job = session?.job;
  if (!job || session.loading || session.downloading) return;
  const sequence = session.sequence;
  const current = () => lightbox === session && session.sequence === sequence && session.job?.id === job.id;
  session.downloading = true; $('lightbox-download').disabled = true;
  try { await downloadResult(job, session.revision, current); }
  finally { if (current()) { session.downloading = false; $('lightbox-download').disabled = false; } }
};
$('result-lightbox').onkeydown = event => {
  if (!lightbox) return;
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (feedbackView?.formOpen) cancelFeedbackForm(); else closeLightbox(); }
  else if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    if (feedbackView?.formOpen || ['INPUT', 'TEXTAREA', 'SELECT'].includes((event.target || document.activeElement)?.tagName)) return;
    event.preventDefault(); event.stopPropagation(); return moveLightbox(event.key === 'ArrowLeft' ? -1 : 1);
  } else if (event.key === 'Tab') {
    const checked = FEEDBACK_CODES.find(code => $(`feedback-${code}`).checked) || FEEDBACK_CODES[0];
    const ids = feedbackView?.formOpen
      ? ['lightbox-close', `feedback-${checked}`, 'feedback-comment', 'feedback-submit', 'feedback-cancel', 'lightbox-download', 'feedback-check']
      : ['lightbox-close'];
    const targets = ids.map($).filter(element => !element.hidden && !element.disabled);
    const index = targets.indexOf(document.activeElement);
    event.preventDefault(); targets[index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + targets.length) % targets.length].focus({ preventScroll: true });
  }
};
$('lightbox-image').onerror = () => { if (lightbox?.job) invalidateResult(lightbox.job.id); };
const resetLightboxGestures = wireLightboxGestures($('lightbox-media'), {
  isOpen: () => Boolean(lightbox && lightbox.scope !== 'feedback' && !feedbackView?.formOpen),
  getImage: () => lightbox?.loading ? null : lightbox?.borrowedImage?.image || $('lightbox-image'),
  navigate: moveLightbox,
});
$('choose').onclick = $('replace').onclick = $('recent-upload').onclick = () => { if (!busy || photoOperation) $('file').click(); };
$('camera').onclick = () => { if (!$('camera').disabled) $('camera-file').click(); };
$('recent-open').onclick = async () => {
  dialogs.open($('recent-panel')); $('recent-open').setAttribute('aria-expanded', 'true');
  try {
    const data = await recent();
    if (data.stale) return;
    // Opening this list never selects another Family or changes the main preview.
    // An unresolved task is recovered explicitly through its existing requestId.
    if (upload && !data.uploads.some(item => item.id === upload.id)) await invalidatePhoto();
  }
  catch { $('recent-list').replaceChildren(); $('recent-message').textContent = ui.text('ui162'); }
};
$('recent-close').onclick = closeRecent;
$('recent-panel').onkeydown = event => { if (event.key === 'Escape') closeRecent(); };
$('original-tab').onclick = () => show(true);
$('result-tab').onclick = () => show(false);
for (const id of ['original-tab', 'result-tab']) $(id).onkeydown = event => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  const other = $(id === 'original-tab' ? 'result-tab' : 'original-tab');
  if (!other.disabled) { event.preventDefault(); other.click(); other.focus(); }
};
$('preview').onerror = () => {
  if (resultPreview && resultPreview.url !== $('preview').src) return;
  $('preview').hidden = true; $('preview-error').hidden = false;
  if ($('original-tab').getAttribute('aria-selected') === 'true' && upload) void invalidatePhoto();
  else if (currentResult) invalidateResult(currentResult.id);
};
function releasePreparedPhoto(operation) {
  if (operation.url) { URL.revokeObjectURL(operation.url); operation.url = null; }
}
function hidePhotoPreparation() {
  $('photo-preparation').hidden = true; $('photo-candidate').hidden = true; $('photo-candidate').removeAttribute('src');
}
function cancelPhotoPreparation({ replacing = false } = {}) {
  const operation = photoOperation;
  if (!operation) return;
  resetTimeContext('photo-operation-cancelled');
  photoOperation = null; operation.controller.abort(); releasePreparedPhoto(operation); hidePhotoPreparation();
  busy = false; photoReady(); controls();
  if (!replacing) status(operation.sentAt !== undefined ? ui.text('ui163') : ui.text('ui164'));
}
$('photo-cancel').onclick = () => cancelPhotoPreparation();
async function selectVehicleFile(input) {
  const file = input.files[0];
  if (!file || initializing || adapter.cloud && !sessionReady || busy && !photoOperation || !config || !selected) return;
  cancelPhotoPreparation({ replacing: true }); input.value = '';
  $('photo-error').hidden = true; $('photo-error').textContent = '';
  resetTimeContext('photo-operation-changed');
  const operation = { controller: new AbortController(), started: performance.now(), url: null };
  const current = () => photoOperation === operation && !operation.controller.signal.aborted;
  photoOperation = operation; busy = true;
  $('photo-preparation').hidden = false; $('photo-candidate').hidden = true;
  $('photo-progress').hidden = true; $('photo-preparation').setAttribute('data-stage', 'preparing');
  $('photo-detail').textContent = ui.text('ui165');
  setPhase('preparing', ui.text('ui166')); controls(); status(ui.text('ui167'));
  try {
    const prepared = await preparePhoto(file, { limits: uploadLimits(), longEdge: config.photoPreparation?.longEdge ?? 2560,
      quality: config.photoPreparation?.quality ?? .90, signal: operation.controller.signal });
    if (!current()) return;
    const preparationMs = performance.now() - operation.started;
    operation.url = URL.createObjectURL(prepared.blob);
    $('photo-candidate').src = operation.url; $('photo-candidate').hidden = false;
    operation.sentAt = performance.now();
    const ticket = familyStore.begin(), timeTicket = serverClock.begin(), timeContext = clockContext;
    const uploadResponse = await sendPhoto(prepared.blob, { token: config.token, signal: operation.controller.signal,
      onResponse: (data, meta) => serverClock.observe(timeTicket, data, { ...meta, method: 'POST', path: '/api/uploads',
        current: current() && timeContext === clockContext, receivedAt: performance.now() }),
      onStage: (stage, progress) => {
        if (!current()) return;
        setPhase(stage, stage === 'saving' ? ui.text('ui168') : ui.text('ui169'));
        $('photo-preparation').setAttribute('data-stage', stage);
        $('photo-progress').hidden = stage !== 'uploading';
        if (stage === 'uploading' && progress) {
          const percent = Math.min(100, Math.max(0, progress.loaded / progress.total * 100));
          $('photo-progress').value = percent;
          $('photo-detail').textContent = ui.text('ui170' , progress.loaded.toLocaleString(ui.locale), progress.total.toLocaleString(ui.locale), Math.floor(percent));
        } else {
          $('photo-progress').removeAttribute('value');
          $('photo-detail').textContent = stage === 'saving' ? ui.text('ui171') : ui.text('ui172');
        }
        status(stage === 'saving' ? ui.text('ui173') : ui.text('ui174'));
      } });
    if (!current()) return;
    const next = normalizeUpload(uploadResponse);
    familyStore.observe(next.id, uploadResponse, ticket);
    const roundTripMs = performance.now() - operation.sentAt;
    await post(`/api/uploads/${next.id}/select`, {});
    if (!current()) return;
    config.selectedUploadId = next.id;
    photoRevision++;
    resetHistory();
    uploadStarted = operation.started;
    state = { uploadId: next.id, colorId: selected.id, pageId, photoPreparationMs: preparationMs, uploadRoundTripMs: roundTripMs }; persist(); currentResult = null; setUpload(next);
    $('history').replaceChildren(); $('result-tab').disabled = true; $('refresh-job').hidden = true;
    $('history-count').textContent = ui.text('ui087'); $('history-empty').hidden = false;
    photoReady();
    releasePreparedPhoto(operation); hidePhotoPreparation(); photoOperation = null; busy = false; controls();
    const revision = photoRevision;
    await recent({ isCurrent: () => photoRevision === revision && !photoOperation }).catch(() => {});
    if (photoRevision === revision && !photoOperation) { closeRecent(); openEntryColorAfterPhoto(next.id); }
  } catch (error) {
    if (!current()) return;
    if (adapter.cloud && [401, 403].includes(error.status)) invalidateCloudSession(error.code);
    const message = operation.sentAt === undefined ? error.message : uploadErrorMessage(error);
    setPhase('failed', ui.text('ui175'), 'error'); status(message);
    $('photo-error').textContent = message; $('photo-error').hidden = false;
    void verifyIfRequired(error, ui.messages.guardUpload);
    $('photo-error').focus({ preventScroll: true }); $('photo-error').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } finally {
    releasePreparedPhoto(operation);
    if (photoOperation === operation) { hidePhotoPreparation(); photoOperation = null; busy = false; controls(); }
  }
}
$('file').onchange = () => selectVehicleFile($('file'));
$('camera-file').onchange = () => selectVehicleFile($('camera-file'));
$('generate').onclick = async () => {
  if (initializing || adapter.cloud && !sessionReady || busy || hasPendingSubmission() || !upload || !selected || !canGenerateColor(config, selected, adapter.cloud) || state.colorId && state.colorId !== selected.id) return;
  if (!familyStore.read(upload.id).canGenerate) { controls(); return; }
  const input = { uploadId: upload.id, colorId: selected.id, requestId: crypto.randomUUID(), mode: config.mode };
  busy = true; controls(); $('color-dialog').close(); generationStage(1, input);
  try {
    // The confirmation endpoint verifies the chosen color against the current
    // release. Do not fetch the whole catalog to validate a single selection.
    const [freshFamily] = await Promise.all([refreshFamily({ forGeneration: true }), refreshRealState()]);
    if (hasPendingSubmission()) { busy = true; controls(); return; }
    if (!freshFamily || !sessionReady || upload?.id !== input.uploadId || selected?.id !== input.colorId
      || !familyStore.read(input.uploadId).canGenerate || !canGenerateColor(config, selected, adapter.cloud)) {
      busy = !sessionReady; controls(); showProblem(ui.text('ui176')); return;
    }
    if (config.mode === 'real') {
      setPhase('confirming', ui.text('ui177'));
      const confirmation = await post('/api/confirmations', input);
      // The existing confirmation button is the only user consent step, whether
      // it is in the color dialog or the integrated workbench's photo actions.
      // The server token and snapshot are still mandatory; no automatic retries.
      input.confirmationToken = confirmation.confirmationToken; input.paidConfirmed = true;
      // A blocking native dialog may invalidate the existing clock's sleep guard.
      // Revalidate with owner-protected reads while retaining this confirmation.
      if (adapter.cloud && !serverClock.read().fresh) {
        setPhase('confirming', ui.text('ui178'));
        const refreshed = await refreshFamily({ forGeneration: true });
        if (!sessionReady) return;
        if (!refreshed && !hasPendingSubmission()) {
          busy = false; setPhase('failed', ui.text('ui179'), 'error');
          const family = renderFamilyState();
          status(!family.canView || family.state === 'generationClosed' ? $('family-message').textContent
            : ui.text('ui180')); return;
        }
      }
      if (hasPendingSubmission()) {
        busy = true; $('refresh-job').hidden = false;
        setPhase('unknown', ui.text('ui181'), 'error');
        status(ui.text('ui182')); return;
      }
      if (!upload || upload.id !== input.uploadId || selected?.id !== input.colorId || config.mode !== input.mode
        || !canGenerateColor(config, selected, adapter.cloud)) {
        busy = false; setPhase('failed', ui.text('ui183'), 'error');
        status(ui.text('ui184')); return;
      }
      if (typeof input.confirmationToken !== 'string' || !input.confirmationToken) {
        busy = false; setPhase('failed', ui.text('ui185'), 'error');
        status(apiErrorMessage('confirmation-invalid')); return;
      }
    }
    if (!familyStore.read(input.uploadId).canGenerate) {
      showProblem($('family-message').textContent || ui.text('ui186'));
      busy = false; controls(); setPhase('failed', ui.text('ui187'), 'error');
      status($('family-message').textContent || ui.text('ui188')); return;
    }
    // 在送出之前保存識別碼；斷線只 GET 查詢，不再次 POST。
    generationStarted = performance.now(); generationRequestId = input.requestId;
    state.requestId = input.requestId; state.jobId = null; state.colorId = selected.id; persist();
    setPhase('processing', config.mode === 'real' ? ui.text('ui189') : ui.text('ui190'));
    $('refresh-job').hidden = false; status(ui.text('ui191'));
    const job = await post('/api/jobs', input);
    if (job.requestId !== input.requestId || job.uploadId !== input.uploadId || job.colorId !== input.colorId) {
      throw new Error(ui.text('ui193'));
    }
    await watch(job);
  } catch (error) {
    generationProgress.stop();
    if (adapter.cloud && !sessionReady && state.requestId) {
      busy = true; $('refresh-job').hidden = false; setPhase('unknown', ui.text('ui192'), 'error'); status(error.message); return;
    }
    if (error.code === 'request-conflict') {
      busy = true; $('refresh-job').hidden = false; setPhase('unknown', ui.text('ui193'), 'error'); status(error.message); return;
    }
    // A POST response lost during an app switch or disconnect may still have
    // committed. Resolve only the saved requestId, never resend either POST.
    if (adapter.cloud && state.requestId === input.requestId && !(error.status >= 400 && error.status < 500)) {
      await waitUntilActive();
      await recover(); return;
    }
    if (error.status === 409 && !['generation-cutoff', 'family-review-required', 'queue-full'].includes(error.code)) {
      try {
        const { jobs } = await request('/api/jobs/active');
        if (jobs.length) { await restoreActive(jobs[0]); return; }
      } catch {
        state.safetyCheck = true; persist(); busy = true; $('refresh-job').hidden = false;
        setPhase('unknown', ui.text('ui141'), 'error'); status(ui.text('ui142')); return;
      }
    }
    if (error.status >= 400 && error.status < 500) { state.requestId = null; persist(); busy = false; $('refresh-job').hidden = true; }
    else if (!state.requestId) busy = false;
    setPhase(busy ? 'unknown' : 'failed', busy ? ui.text('ui194') : ui.text('ui195'), 'error');
    status(error.status ? error.message : ui.text('ui196'));
    if (!busy) void verifyIfRequired(error, ui.messages.guardGenerate);
  } finally { if (!polling) { generationProgress.stop(); $('processing').hidden = true; } controls(); }
};
async function initializeWorkbench({ createSession = false, resume = false } = {}) {
if (initializing) return;
initializing = true; $('session-check').disabled = true; $('session-create').disabled = true;
$('workbench').setAttribute('data-entry-loading', '');
$('session-actions').hidden = true;
setPhase('loading', ui.text('ui263'));
const serial = ++initializationSerial;
try {
  adapter = createApiAdapter(configuredAdapter);
  if (adapter.cloud) {
    sessionReady = false; busy = true; sessionContext++; resetTimeContext('session-revalidation-required');
    state = JSON.parse(localStorage.getItem(STORAGE) || '{}');
    controls();
    if (createSession && hasPendingSubmission()) throw new Error(ui.text('ui197'));
  }
  const query = new URLSearchParams(location.search);
  if ([...query].some(([key, value]) => key.includes('\\') || value.includes('\\'))) throw new Error(ui.text('ui198'));
  if ([...query.keys()].some(key => !['color', 'colors'].includes(key) && !/^utm_[a-z0-9_]+$/i.test(key))) throw new Error(ui.text('ui199'));
  // Preserve every color occurrence so duplicate/mixed color parameters still fail server validation.
  const colorQuery = new URLSearchParams([...query].filter(([key]) => ['color', 'colors'].includes(key)));
  const { photos: initialPhotos, ...nextConfig } = await adapter.initialize(request, colorQuery, { createSession, loadPhotos: recent,
    allowDefaultColor: integratedWorkbench, allowGuest: !resume && configuredAdapter === 'cloud-browser' && !hasPendingSubmission() });
  if (serial !== initializationSerial) return;
  config = { ...nextConfig, colors: mergePublicColors(nextConfig.colors) }; sessionReady = true; $('session-actions').hidden = true;
  $('timing-support').hidden = adapter.capabilities.timing;
  if (adapter.cloud) $('timing-support').textContent = ui.text('ui200');
  const limits = uploadLimits();
  $('upload-limits').textContent = ui.text('ui201' , Math.min(16_000_000, limits.pixels).toLocaleString(ui.locale), uploadSizeLabel(), Math.min(16000, limits.dimension || 16000).toLocaleString(ui.locale));
  if (!Array.isArray(config.colors) || config.colors.length < 1) throw new Error(ui.text('ui202'));
  $('color-count').textContent = ui.text('ui203' , config.colors.length);
  const real = config.mode === 'real';
  $('mode-badge').textContent = real ? ui.text('ui204') : ui.text('ui205');
  $('mode-title').textContent = real ? ui.text('ui206') : ui.text('ui207');
  $('mode-description').textContent = real ? ui.text('ui208') : ui.text('ui209');
  if (adapter.cloud && !real) {
    $('mode-title').textContent = ui.text('ui210');
    $('environment-label').textContent = ui.text('ui211');
    $('preview-error').textContent = ui.text('ui212');
    $('mode-description').textContent = ui.text('ui213');
    $('color-title').textContent = ui.text('ui214'); $('color-guidance').textContent = ui.text('ui215');
    $('colors').setAttribute('aria-label', ui.text('ui216'));
  }

  if (adapter.cloud && real) {
    $('environment-label').textContent = ui.text('ui217');
    $('mode-title').textContent = config.realEnabled ? ui.text('ui218') : ui.text('ui219');
    $('mode-description').textContent = ui.text('ui220');

  }
  $('generation-notice').textContent = real ? '' : ui.text('ui222');
  if ($('brand-logo')) $('brand-logo').src = ui.navigation.logo;
  $('processing-title').textContent = real ? ui.text('ui223') : ui.text('ui224');
  selected = config.colors.find(color => color.id === selected?.id)
    || config.colors.find(color => color.id === config.selectedColorId) || config.colors[0];
  $('color-title').textContent = adapter.cloud && !real ? ui.text('ui227') : ui.text('ui228');
  $('color-guidance').textContent = config.mode === 'mock' && adapter.cloud ? ui.text('ui229') : ui.text('ui230');
  mountPicker(config.colors, integratedWorkbench && !initialPickerCreated && colorQuery.has('color'));
  renderSelectedColor();
  state = JSON.parse(localStorage.getItem(STORAGE) || '{}');
  const claim = new URLSearchParams(location.hash.slice(1)).get('claim');
  if (claim) {
    if (!adapter.capabilities.legacyClaim) throw new Error(ui.text('ui231'));
    window.history.replaceState(null, '', location.pathname + location.search);
    const imported = await post('/api/legacy-claim', { claim });
    state = { uploadId: imported.uploadId, colorId: selected.id }; persist();
  }
  const photos = initialPhotos || await recent();
  const active = photos.activeJobs?.find(job => job.requestId === state.requestId)
    || ((!adapter.cloud || !state.requestId) ? photos.activeJobs?.[0] : null);
  if (active) {
    await restoreActive(active);
  } else if (state.requestId || state.jobId && !state.colorId) {
    // An interrupted POST response is still queried once; never automatically POST.
    const pendingId = state.uploadId;
    if (photos.uploads.some(item => item.id === pendingId)) {
      setUpload(pendingId);
    } else { clearPhoto(); persist(); }
    finishPhotoEntry(); void recover();
  } else {
    const unavailable = photos.selectionUnavailable || state.uploadId && !photos.uploads.some(item => item.id === state.uploadId);
    const hinted = photos.uploads.find(item => item.id === photos.selectedUploadId)
      || (!unavailable && (photos.uploads.find(item => item.id === state.uploadId) || photos.uploads[0]));
    state = {}; persist(); busy = false;
    if (hinted) await selectPhoto(hinted.id, { automatic: true });
    else { clearPhoto(); photoReady(); if (unavailable) status(ui.text('ui232')); }
  }
  // Keep the private placeholder until a recovered image can actually be drawn.
  if (!hasPendingSubmission() && upload && !$('preview').hidden) await decodePreview().catch(() => {});
  finishPhotoEntry();
  if (!hasPendingSubmission() && state.colorId !== selected.id) { state.colorId = selected.id; persist(); }
  controls();
  notifyIntegration('ready', { selectedColorId: selected.id });
} catch (error) {
  if (serial !== initializationSerial) return;
  finishPhotoEntry();
  $('upload-empty').hidden = true;
  showProblem(error.message);
  if (adapter.cloud) {
    sessionReady = false; resetTimeContext('session-revalidation-required'); $('session-actions').hidden = false;
    $('session-create').hidden = error.code !== 'unauthorized' || hasPendingSubmission();
    $('session-message').textContent = error.message;
  }
  if (!selected) $('selected').textContent = ui.text('ui233'); setPhase('invalid', ui.text('ui234'), 'error'); status(error.message || ui.text('ui235')); busy = true; controls();
}
finally { initializing = false; controls(); $('session-check').disabled = false; $('session-create').disabled = false; void prepareVisibleShare(); }
}
$('session-check').onclick = () => initializeWorkbench();
$('session-create').onclick = () => initializeWorkbench({ createSession: true });
wireConsumer();
bootstrapPublicColors();
await initializeWorkbench();

// Resuming never creates a new anonymous Owner or replays a paid submission.
let lastResume = -Infinity;
async function resumeWorkbench() {
  if (initializing || document.hidden || navigator.onLine === false || performance.now() - lastResume < 1500) return;
  lastResume = performance.now();
  if (adapter.cloud && !sessionReady) return initializeWorkbench({ resume: true });
  if (!upload && state.requestId && !polling && !recovering) return initializeWorkbench({ resume: true });
  if (integratedWorkbench && sessionReady) void ownerQuota.refresh();
  await refreshFamily({ invalidate: true });
  if (sessionReady && hasPendingSubmission() && phase === 'unknown') await recover();
}
// Only existing owner-protected reads; no new Family HTTP endpoint or writes.
let lastFamilyRefresh = performance.now();
let clockWasFresh = serverClock.read().fresh;
window.setInterval(() => {
  if (!upload || document.visibilityState === 'hidden' || navigator.onLine === false) return;
  controls();
  const timing = serverClock.read(), family = familyStore.read(upload.id);
  const lostFreshness = clockWasFresh && !timing.fresh; clockWasFresh = timing.fresh;
  const interval = !timing.fresh || family.generationRemainingMs !== null && family.generationRemainingMs <= timing.marginMs + 30000 ? 5000 : 30000;
  if (!familyRefreshController && (lostFreshness || performance.now() - lastFamilyRefresh >= interval)) {
    lastFamilyRefresh = performance.now(); void refreshFamily();
  }
}, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { generationProgress.stop(); resetTimeContext('page-hidden'); if (upload) familyStore.suspend(upload.id); controls(); }
  else void resumeWorkbench();
});
window.addEventListener('focus', () => { void resumeWorkbench(); });
window.addEventListener('pageshow', event => { if (event.persisted) void resumeWorkbench(); });
window.addEventListener('online', () => { lastResume = -Infinity; void resumeWorkbench(); });
window.addEventListener('pagehide', () => { generationProgress.stop(); resetTimeContext('page-hidden'); controls(); });
window.addEventListener('offline', () => { resetTimeContext('network-offline'); controls(); });
window.addEventListener('storage', event => {
  if (event.key !== STORAGE && event.key !== null) return;
  if (integratedWorkbench && sessionReady) void ownerQuota.refresh();
  sessionContext++; resultImages.clear(); closeLightbox({ restoreFocus: false }); clearPreparedShare();
  if (resultPreview?.url) { $('preview').removeAttribute('src'); URL.revokeObjectURL(resultPreview.url); resultPreview.url = null; }
  historyObserver?.disconnect(); $('history').replaceChildren(); $('compare-grid').replaceChildren();
  void refreshFamily({ invalidate: true }).then(ok => {
    if (ok && $('history-dialog').open) { renderHistory(); if (comparing) renderComparison(); }
  });
});
$('family-refresh').onclick = () => refreshFamily({ invalidate: true });

function shareContext() {
  const job = !showingOriginal ? currentResult : null;
  if (!job || !availableResult(job) || !upload || job.uploadId !== upload.id || !sessionReady || initializing || document.visibilityState === 'hidden') return null;
  return { key: `${sessionContext}:${photoRevision}:${job.uploadId}:${job.id}`, jobId: job.id, uploadId: job.uploadId,
    revision: photoRevision, session: sessionContext, path: job.downloadUrl, filename: resultFilename(job) };
}
function shareContextCurrent(context) { return Boolean(context && shareContext()?.key === context.key); }
function clearPreparedShare() {
  pendingShare = null; $('share-prepare').setAttribute('aria-busy', 'false');
  resultShare.clear(); $('share-open').hidden = true;
  $('share-prepare').setAttribute('data-share-state', 'empty');
  if ($('share-dialog').open) dialogs.close($('share-dialog'));
}
function nativeFileShare() { return typeof globalThis.navigator?.share === 'function' && typeof globalThis.navigator?.canShare === 'function'; }
function updateShareFallback(context) {
  if (!shareContextCurrent(context)) return;
  const state = resultShare.state(context.key);
  $('share-prepare').setAttribute('data-share-state', state);
  $('share-open').hidden = state !== 'ready' && state !== 'failed';
  $('share-open').textContent = state === 'ready' ? ui.messages.shareRetry : ui.messages.sharePrepareRetry;
  $('share-message').textContent = !nativeFileShare() ? ui.text('ui239') : state === 'ready' ? ui.messages.shareReady
    : state === 'failed' ? ui.text('ui242') : ui.messages.sharePreparing;
}
async function prepareVisibleShare({ retry = false, userIntent = false } = {}) {
  const context = shareContext();
  if (!context || !nativeFileShare()) return false;
  try {
    await decodePreview();
    if (!shareContextCurrent(context) || $('preview').hidden || !lightboxImageSource($('preview'), currentResult.resultUrl)) return false;
    let displayPng = resultImages.peek(currentResult, true);
    // Reuse the exact authorized PNG. A periodic Family refresh
    // must not trigger a fresh download after the in-memory share expires.
    if (!displayPng && !retry && !userIntent) return resultShare.state(context.key) === 'ready';
    if (!displayPng) displayPng = await resultImages.png(currentResult);
    if (!shareContextCurrent(context)) return false;
    const preparing = resultShare.prepare(context, { retry, displayPng });
    updateShareFallback(context);
    const ready = await preparing;
    updateShareFallback(context);
    return ready;
  } catch { return false; }
}
function shareCurrentResult() {
  const context = shareContext();
  if (!context) { clearPreparedShare(); showProblem(ui.text('ui241')); return; }
  if (pendingShare) return;
  const intent = {}; pendingShare = intent;
  const isPending = () => pendingShare === intent && shareContextCurrent(context);
  const fallback = outcome => {
    if (!isPending() || outcome.state === 'cancelled') return;
    updateShareFallback(context);
    if (outcome.state === 'unsupported') { $('share-open').hidden = true; $('share-message').textContent = ui.text('ui239'); }
    dialogs.open($('share-dialog'), $('share-prepare'));
  };
  const finish = outcome => {
    if (outcome.state === 'sharing' || outcome.state === 'cancelled') return;
    if (outcome.state !== 'started') return fallback(outcome);
    $('share-open').hidden = true;
    if ($('share-dialog').open) dialogs.close($('share-dialog'));
    return outcome.completion.catch(error => {
      if (error.name !== 'AbortError' && isPending()) {
        fallback({ state: 'failed' }); $('share-message').textContent = ui.text('ui242');
      }
    });
  };
  const settled = () => { if (pendingShare === intent) { pendingShare = null; $('share-prepare').setAttribute('aria-busy', 'false'); } };
  try {
    const outcome = resultShare.shareFromClick(context, globalThis.navigator, {
      prepareCurrent: () => prepareVisibleShare({ retry: true }), isPending,
    });
    if (outcome.state === 'preparing') {
      $('share-prepare').setAttribute('aria-busy', 'true');
      return outcome.completion.then(finish).catch(() => fallback({ state: 'failed' })).finally(settled);
    }
    return Promise.resolve(finish(outcome)).finally(settled);
  } catch { settled(); showProblem(ui.text('ui242')); }
}
$('share-prepare').onclick = shareCurrentResult;
$('share-open').onclick = shareCurrentResult;
$('share-prepare').onpointerenter = $('share-prepare').onfocus = () => { void prepareVisibleShare({ userIntent: true }); };

let realRefreshSerial = 0;
async function refreshRealState() {
 if (initializing || !sessionReady || !adapter.cloud || !config || config.mode !== 'real') return;
 const serial = ++realRefreshSerial;
 try {
  const runtime = await request('/api/config');
  if (serial !== realRefreshSerial) return;
  config.realEnabled = runtime.mode === 'real' && runtime.realEnabled === true;
 } catch { if (serial === realRefreshSerial) config.realEnabled = false; }
 if (serial !== realRefreshSerial) return;
 $('mode-title').textContent = config.realEnabled ? ui.text('ui218') : ui.text('ui219');
 controls();
}
if (configuredAdapter === 'cloud-browser') {
  const refreshWhileIdle = () => {
    if (!busy && !document.hidden && navigator.onLine !== false) void refreshRealState();
  };
  window.setInterval(refreshWhileIdle, 15000);
  window.addEventListener('focus', refreshWhileIdle);
}

function renderSelectedColor() {
  const card = consumerColorText(selected);
  notifyIntegration('selected', { id: selected.id, name: card.name });
  $('selected').textContent = card.name; $('color-english').textContent = card.english;
  $('color-code').textContent = ui.text('ui243') + card.code; $('color-series').textContent = card.series;
  $('reference-state').textContent = selected.generationReady || selected.publicPreview ? '' : colorStatus(selected);
  $('reference-state').hidden = selected.generationReady === true || selected.publicPreview === true;
  const image = $('color-reference'); image.removeAttribute('src'); image.hidden = true;
  $('color-image-error').hidden = Boolean(card.image);
  if (card.image) { image.alt = ui.text('ui244' , card.code, card.name); image.hidden = false; image.src = card.image;
    image.onerror = () => { image.hidden = true; $('color-image-error').hidden = false; };
  }
}
function chooseColor(color) {
  const publicOnly = publicBrowsing();
  if (!publicOnly && (busy || hasPendingSubmission() || adapter.cloud && !sessionReady)) return false;
  selected = color;
  // A public selection must not overwrite an unresolved private request restored
  // from storage while Session/Owner/Family checks are still in flight.
  if (!publicOnly) { state.colorId = color.id; persist(); }
  const query = new URLSearchParams(location.search); query.delete('colors'); query.set('color', color.id);
  window.history.replaceState(null, '', location.pathname + '?' + query.toString());
  renderSelectedColor(); picker?.select(color.id); if (!publicOnly) photoReady(); controls();
  if (!publicOnly && !$('color-dialog').open) dialogs.open($('color-dialog'));
  return true;
}
async function refreshCatalog() {
  if (!adapter.cloud || config?.mode !== 'real') return;
  try {
    const next = adapter.normalizeCatalog(await request('/api/colors'));
    config.colors = mergePublicColors(next.colors); config.catalogVersion = next.catalogVersion; config.activeCatalogVersion = next.activeCatalogVersion;
    selected = config.colors.find(color => color.id === selected.id) || { ...selected, generationReady: false, referenceStatus: 'missing', imageUrl: null };
    picker?.update(config.colors, { selectedId: selected.id }); renderSelectedColor();
  } catch (error) {
    if (selected) selected = { ...selected, generationReady: false };
    controls(); throw error;
  }
}
$('catalog-refresh').onclick = async () => {
  if (busy || hasPendingSubmission()) return;
  try { await Promise.all([refreshCatalog(), refreshRealState()]); controls(); }
  catch { showProblem(ui.text('ui245')); }
};

function generationStage(number, job) {
  const titles = ui.messages.generationStages;
  const stage = generationProgress.update(number, job);
  const queued = stage === 2 && job.processingStage === 'queued';
  $('processing').hidden = false;
  const title = queued ? ui.messages.queueTitle : titles[stage-1];
  if ($('processing-title').textContent !== title) $('processing-title').textContent = title;
  $('queue-notice').hidden = !queued;
  if (queued) {
    const message = ui.messages.queueAhead(job.queueAhead);
    if ($('queue-ahead').textContent !== message) $('queue-ahead').textContent = message;
    if (!$('queue-return').textContent) $('queue-return').textContent = ui.messages.queueReturn;
  }
}
function renderCarousel() {
  const jobs = orderedResults(historyJobs.values()), index = showingOriginal ? 0 : jobs.findIndex(j=>j.id===currentResult?.id)+1;
  const allowed = Boolean(upload && familyStore.read(upload.id).canView);
  $('carousel-prev').disabled = !allowed || !jobs.length || busy;
  $('carousel-next').disabled = $('carousel-prev').disabled;
  const root = $('carousel-dots'), ids = allowed ? ['original', ...jobs.map(job => job.id)] : [];
  const key = `${upload?.id || ''}:${ids.join(',')}`;
  if (root.getAttribute('data-sequence') !== key) {
    root.replaceChildren(); root.setAttribute('data-sequence', key);
    ids.forEach((id, i) => {
      const button = document.createElement('button'); button.type = 'button';
      button.onclick = () => {
        if (busy || !familyStore.read(upload?.id).canView) return;
        if (id === 'original') show(true);
        else { const job = historyJobs.get(id); if (availableResult(job)) setResult(job, { measure: false }); }
      };
      root.append(button);
    });
  }
  [...root.children].forEach((button, i) => {
    const job = jobs[i - 1];
    button.setAttribute('aria-label', job ? ui.text('ui246', i, job.colorId) : ui.text('ui247'));
    button.setAttribute('aria-current', String(i === index)); button.disabled = busy;
  });
}
function adjacentResult(delta) {
  const sequence = [null, ...orderedResults(historyJobs.values())];
  const index = showingOriginal ? 0 : sequence.findIndex(job => job?.id === currentResult?.id);
  return sequence[(index + delta + sequence.length) % sequence.length];
}
function movePreview(delta) {
  if(busy||!upload||!familyStore.read(upload.id).canView)return;
  const next = adjacentResult(delta);
  if(next)setResult(next,{measure:false});else show(true);
}
function originalViewerCurrent(session, original) {
  return lightbox === session && !original.disposed && session.originalImage === original
    && lightboxIds(session).includes('original');
}
function decodeOriginalOnce(image, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(new DOMException('Viewer closed', 'AbortError')); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    image.decode().then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
  });
}
function prepareLightboxOriginal(session, photo) {
  if (session.originalImage) return session.originalImage;
  const original = { image: null, url: null, borrowed: null, ready: false, disposed: false, controller: new AbortController() };
  session.originalImage = original;
  const displayed = reusableLightboxImage(photo.imageUrl, $('preview'));
  if (displayed) { original.image = displayed; original.ready = true; return original; }
  // A single in-flight request belongs to this viewer, not to a slide change.
  // Navigating away and back waits for the same download/decode; closing aborts it.
  original.promise = (async () => {
    const signal = original.controller.signal;
    const pendingDisplay = reusableLightboxImage(photo.imageUrl, $('preview'), { loading: true });
    if (pendingDisplay) {
      // Do not start a fallback GET while the preview's original is in flight.
      // A decode/download failure stays a failure until this viewer is closed.
      await decodeOriginalOnce(pendingDisplay, signal);
      if (!originalViewerCurrent(session, original)) return;
      if (!pendingDisplay.isConnected || !lightboxImageSource(pendingDisplay, photo.imageUrl, true)) throw Error('Original changed');
      const decoded = reusableLightboxImage(photo.imageUrl, pendingDisplay);
      if (decoded) { original.image = decoded; original.ready = true; return; }
      throw Error('Original unavailable');
    }
    const response = await assetFetch(photo.imageUrl, { cache: 'no-store', signal });
    if (!response.ok) throw Error('Original access denied');
    const blob = await response.blob();
    if (!originalViewerCurrent(session, original)) return;
    if (!['image/jpeg','image/png','image/webp'].includes(blob.type)) throw Error('Unexpected original format');
    original.image = document.createElement('img'); original.url = URL.createObjectURL(blob);
    original.image.src = original.url; await decodeOriginalOnce(original.image, signal);
    if (!originalViewerCurrent(session, original)) return;
    original.image.alt = ui.messages.original; original.ready = true;
    original.image.onerror = () => {
      if (originalViewerCurrent(session, original)) lightboxError(ui.messages.imageFailed);
    };
  })();
  return original;
}
function showLightboxOriginal(session, original) {
  if (!original.ready || !originalViewerCurrent(session, original)) return;
  if (original.borrowed && session.borrowedImage === original.borrowed) {
    // Already displaying this decoded original.
  } else if (original.url) {
    releaseLightboxBorrow();
    const previous = $('lightbox-image');
    if (previous !== original.image) {
      original.image.id = 'lightbox-image'; original.image.hidden = false;
      previous.onerror = null; previous.replaceWith(original.image); previous.removeAttribute('src');
    }
    if (session.imageUrl) { URL.revokeObjectURL(session.imageUrl); session.imageUrl = null; }
  } else {
    borrowLightboxImage(original.image);
    original.borrowed = session.borrowedImage;
  }
  session.job = null; session.displayedId = 'original'; session.loading = false;
  $('result-lightbox').removeAttribute('data-job-id');
  $('lightbox-title').textContent = ui.messages.original; $('lightbox-code').textContent = '';
  $('lightbox-mode').textContent = ''; $('lightbox-job').textContent = '';
  $('lightbox-download').disabled = true; $('lightbox-media').setAttribute('aria-busy', 'false');
  $('lightbox-message').textContent = ''; lightboxNavigation();
}
async function loadLightboxOriginal(session, current) {
  if (session.originalFailed) { lightboxError(ui.messages.imageFailed); return; }
  const original = prepareLightboxOriginal(session, upload);
  // Reinsert the retained decoded node synchronously, keeping the committed
  // image visible until replacement. Do not clear it or flash a loading label.
  if (original.ready) { showLightboxOriginal(session, original); return; }
  $('lightbox-download').disabled = true; $('lightbox-media').setAttribute('aria-busy', 'true');
  $('lightbox-message').textContent = session.displayedId ? '' : ui.messages.imageLoading;
  lightboxNavigation();
  try {
    await original.promise;
    if (current()) showLightboxOriginal(session, original);
  } catch {
    session.originalFailed = true;
    if (current()) lightboxError(ui.messages.imageFailed);
    else releaseLightboxOriginal(session, { discard: true });
  }
}
function wireConsumer() {
  for (const id of ['problem-dialog','color-dialog','recent-panel','filter-dialog','info-dialog','history-dialog','share-dialog','delete-dialog']) dialogs.bind($(id));
  dialogs.bind($('result-lightbox'), { onDismiss: () => closeLightbox() });
  dialogs.bind($('recent-panel'), { onDismiss: closeRecent });
  wireWorkbenchLayout({ document, window, movePreview, hintPreview, canPreview: () => Boolean(upload && !busy && !$('preview').hidden && $('processing').hidden && familyStore.read(upload.id).canView),
    openPreview: () => openLightbox(showingOriginal ? 'original' : currentResult?.id, 'preview', $('preview')) });

  $('carousel-prev').onclick=()=>movePreview(-1);$('carousel-next').onclick=()=>movePreview(1);
  $('color-close').onclick=$('color-cancel').onclick=()=>$('color-dialog').close();
  for (const id of ['menu-open', 'brand-open']) if ($(id)) $(id).onclick=()=>dialogs.open($('info-dialog'));
  $('info-close').onclick=()=>$('info-dialog').close();
  $('history-open').onclick=()=>{
    $('info-dialog').close(); dialogs.open($('history-dialog')); renderHistory();
    if (comparing) renderComparison();
  };
  $('history-dialog').addEventListener('close', () => {
    if (!$('history-dialog').open) {
      historyObserver?.disconnect(); $('history').replaceChildren(); $('compare-grid').replaceChildren();
      resultImages.focus(showingOriginal ? null : currentResult?.id, lightbox?.requestedId, false);
    }
  });
  $('history-close').onclick=()=>$('history-dialog').close();
  $('share-close').onclick=()=>$('share-dialog').close();
  $('share-fallback').onclick=()=>{const job=currentResult;if(!showingOriginal&&availableResult(job))return downloadResult(job,photoRevision,()=>!showingOriginal&&currentResult?.id===job.id);};
  $('current-feedback').onclick=async()=>{const job=currentResult;if(showingOriginal||!availableResult(job))return;await openLightbox(job.id,'feedback',$('current-feedback'));};
  $('delete-family').onclick=()=>{if(upload&&!busy){$('info-dialog').close();dialogs.open($('delete-dialog'));}};
  $('delete-cancel').onclick=()=>$('delete-dialog').close();
  $('delete-confirm').onclick=async()=>{
    if(!upload||busy)return;const id=upload.id;busy=true;controls();$('delete-confirm').disabled=true;
    try {await request(`/api/uploads/${id}`,{method:'DELETE',headers:adapter.writeHeaders(config.token)});$('delete-dialog').close();clearPhoto();state={};persist();busy=false;await recent();photoReady();}
    catch(error){showProblem(ui.text('ui248'));familyStore.suspend(id,{denyView:true});}
    finally{busy=false;$('delete-confirm').disabled=false;controls();}
  };
}
