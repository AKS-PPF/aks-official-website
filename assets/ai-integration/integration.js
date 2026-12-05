const root = document.documentElement;
const start = document.getElementById('ai-start');
const workbench = document.getElementById('ai-workbench');
const header = document.querySelector('body > .aks-header');
let started = false;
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
    const workspace = document.getElementById('workbench');
    workspace.removeAttribute('data-entry-loading');
    workspace.setAttribute('aria-busy', 'false');
    document.getElementById('processing').hidden = true;
    const status = document.getElementById('status');
    status.textContent = '工作台暫時無法載入，請重新整理頁面。';
    document.getElementById('task-state').dataset.tone = 'error';
  }
}
document.addEventListener('aks:workbench-start', () => { void enterWorkbench(); });
if (!workbench.hidden) void enterWorkbench();
