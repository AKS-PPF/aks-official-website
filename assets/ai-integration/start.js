const start = document.getElementById('ai-start');
const button = document.getElementById('ai-start-button');

if (start && button) {
  let active = false;
  const showImage = image => {
    if (!image.dataset.startSrc) return;
    if (image.dataset.startSrcset) image.srcset = image.dataset.startSrcset;
    image.src = image.dataset.startSrc;
    delete image.dataset.startSrc;
    delete image.dataset.startSrcset;
  };

  function activate() {
    if (start.hidden || active) return;
    active = true;
    start.querySelectorAll('.ai-start-hero-media img').forEach(showImage);
    const items = [...start.querySelectorAll('[data-start-reveal]')];
    if (!('IntersectionObserver' in window)) {
      start.querySelectorAll('img[data-start-src]').forEach(showImage);
      return;
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.querySelectorAll('img[data-start-src]').forEach(showImage);
        entry.target.classList.remove('ai-start-reveal-pending');
        observer.unobserve(entry.target);
      }
    }, { rootMargin: '120px 0px', threshold: 0.01 });
    for (const item of items) {
      if (!reduced) item.classList.add('ai-start-reveal-pending');
      observer.observe(item);
    }
  }

  button.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('aks:workbench-start'));
  });
  // The integration controller chooses the start page or the selected-color
  // workbench. Hidden start pages never fetch their decorative photography.
  new MutationObserver(activate).observe(start, { attributes: true, attributeFilter: ['hidden'] });
  activate();
}
