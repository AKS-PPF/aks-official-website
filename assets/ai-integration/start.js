const start = document.getElementById('ai-start');
const button = document.getElementById('ai-start-button');

// The page has already chosen between the start screen and direct workbench entry.
if (start && !start.hidden && button) {
  const hero = start.querySelector('[data-start-src]');
  if (hero) hero.src = hero.dataset.startSrc;

  const usage = document.getElementById('ai-start-usage');
  button.addEventListener('click', () => usage.showModal());
  document.getElementById('ai-usage-confirm').addEventListener('click', () => {
    usage.close();
    document.dispatchEvent(new CustomEvent('aks:workbench-start'));
  });
}
