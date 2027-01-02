import { createDialogUI } from '../ai-workbench/dialog-ui.js';

const start = document.getElementById('ai-start');
const button = document.getElementById('ai-start-button');

// The page has already chosen between the start screen and direct workbench entry.
if (start && !start.hidden && button) {
  const hero = start.querySelector('[data-start-src]');
  if (hero) hero.src = hero.dataset.startSrc;

  const usage = document.getElementById('ai-start-usage');
  const dialogs = createDialogUI({ document });
  button.addEventListener('click', () => dialogs.open(usage, button));
  document.getElementById('ai-usage-close').addEventListener('click', () => dialogs.close(usage));
  document.getElementById('ai-usage-confirm').addEventListener('click', () => {
    dialogs.close(usage, { restoreFocus: false });
    dialogs.destroy();
    document.dispatchEvent(new CustomEvent('aks:workbench-start'));
  });
}
