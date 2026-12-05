const root = document.documentElement;
const start = document.getElementById('ai-start');
const workbench = document.getElementById('ai-workbench');
const header = document.querySelector('body > .aks-header');
const colorDialog = document.getElementById('color-dialog');
const generate = document.getElementById('generate');
const originalActions = generate.parentElement;
const originalNext = generate.nextSibling;
const inlineActions = document.createElement('div');
inlineActions.id = 'inline-confirmation'; inlineActions.className = 'color-actions'; inlineActions.hidden = true;
document.querySelector('#ai-workbench .photo-toolbar').after(inlineActions);
let hasUpload = false, started = false;
// The original button and its explicit paid-confirmation handler are retained.
// Moving it is presentation only; state events never click or submit anything.
function placeConfirmation() {
  if (colorDialog.open) {
    if (generate.parentElement !== originalActions) originalActions.insertBefore(generate, originalNext);
    inlineActions.hidden = true;
  } else if (hasUpload) {
    if (generate.parentElement !== inlineActions) inlineActions.append(generate);
    inlineActions.hidden = false;
  } else {
    inlineActions.hidden = true;
    if (generate.parentElement !== originalActions) originalActions.insertBefore(generate, originalNext);
  }
}
document.addEventListener('aks:workbench-state', event => { hasUpload = event.detail.hasUpload; placeConfirmation(); });
new MutationObserver(placeConfirmation).observe(colorDialog, { attributes:true, attributeFilter:['open'] });
header.id = 'site-header';
function measureHeader() {
  document.body.style.setProperty('--aks-native-header-height', `${header.getBoundingClientRect().height}px`);
}
new ResizeObserver(measureHeader).observe(header); measureHeader();
root.dataset.apiAdapter = 'cloud-browser';
root.dataset.workbenchIntegration = 'jekyll';
async function enterWorkbench() {
  if (started) return;
  started = true;
  start.hidden = true; workbench.hidden = false;
  document.body.classList.add('ai-workbench-active');
  header.classList.remove('is-hidden', 'is-scrolled');
  // Discard the start-page scroll offset. Color entry positioning itself only
  // moves the independent color list, never the document.
  if (window.scrollY) window.scrollTo({ top:0, behavior:'instant' });
  measureHeader();
  try { await import('/assets/ai-workbench/app.js'); }
  catch {
    document.getElementById('processing').hidden = true;
    const status = document.getElementById('status');
    status.textContent = '工作台暫時無法載入，請重新整理頁面。';
    document.getElementById('task-state').dataset.tone = 'error';
  }
}
document.addEventListener('aks:workbench-start', () => { void enterWorkbench(); });
if (!workbench.hidden) void enterWorkbench();
