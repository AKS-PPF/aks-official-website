// Presentation only. Catalog and Family authorization remain server-owned.
export function canGenerateColor(config, color, cloud = false) {
  return color?.generationReady === true && !(cloud && config?.mode === 'real' && config.realEnabled !== true);
}
export function colorStatus(color) {
  if (color.publicPreview === true) return '色卡預覽';
  if (color.referenceStatus === 'missing') return '缺少參考圖';
  return color.generationReady === true ? '素材已就緒' : '尚未啟用';
}
// These are search shortcuts, not an invented color-family catalog or RGB mapping.
const colorKeywords = ['黑', '白', '灰', '銀', '紅', '黃', '綠', '藍', '紫', '粉'];
export function createColorPicker({ document, colors, selectedId, onSelect, revealInitialSelection = false,
  openDialog = dialog => dialog.showModal(), closeDialog = dialog => dialog.close(),
  requestFrame = document.defaultView?.requestAnimationFrame?.bind(document.defaultView),
  cancelFrame = document.defaultView?.cancelAnimationFrame?.bind(document.defaultView),
  Observer = document.defaultView?.IntersectionObserver,
  SizeObserver = document.defaultView?.ResizeObserver } = {}) {
  const get = id => document.getElementById(id), pageSize = 24;
  const root = get('colors'), scroll = get('color-scroll'), search = get('color-search');
  const track = get('color-scroll-indicator'), thumb = get('color-scroll-thumb'), view = document.defaultView;
  const filter = get('color-filter'), more = get('colors-more'), dialog = get('filter-dialog');
  const entries = new Map(), handlers = [];
  let limit = pageSize, locked = false, destroyed = false, matches = [], indexed = [];
  let renderFrame = null, moreFrame = null, indicatorFrame = null, revealFrame = null, observer, sizeObserver, imageObserver;
  const sentinel = document.createElement('div');
  sentinel.className = 'color-load-sentinel'; sentinel.setAttribute('aria-hidden', 'true');
  scroll.append(sentinel);

  function updateIndicator() {
    if (destroyed || !track || !thumb) return;
    const height = scroll.clientHeight, total = scroll.scrollHeight, overflow = total - height;
    track.hidden = height <= 0 || overflow <= 1;
    if (track.hidden) return;
    const thumbHeight = Math.min(height, Math.max(24, height * height / total));
    const position = Math.max(0, Math.min(overflow, scroll.scrollTop)) / overflow * (height - thumbHeight);
    const size = `${thumbHeight}px`, transform = `translateY(${position}px)`;
    if (thumb.style.height !== size) thumb.style.height = size;
    if (thumb.style.transform !== transform) thumb.style.transform = transform;
  }
  function queueIndicator() {
    if (destroyed || !track || indicatorFrame !== null) return;
    if (requestFrame) indicatorFrame = requestFrame(() => { indicatorFrame = null; updateIndicator(); });
    else updateIndicator();
  }
  function resumeIndicator() { if (document.visibilityState !== 'hidden') queueIndicator(); }
  function onScroll() { queueIndicator(); if (!observer) nearBottom(); }
  function indexColors() {
    indexed = colors.map(color => ({ color,
      text: `${color.id} ${color.name || ''} ${color.displayName || ''} ${color.titleEn || ''}`.toLocaleLowerCase() }));
  }
  function bind(node, property, handler) { node[property] = handler; handlers.push([node, property, handler]); }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function selected(id) {
    if (destroyed || id === selectedId) return;
    entries.get(selectedId)?.button.setAttribute('aria-pressed', 'false');
    selectedId = id;
    entries.get(selectedId)?.button.setAttribute('aria-pressed', 'true');
  }
  function createEntry(color) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'color-option';
    const orb = document.createElement('span'); orb.className = 'color-orb'; orb.setAttribute('aria-hidden', 'true');
    const info = document.createElement('span'); info.className = 'color-info';
    const labels = [['small', 'color-code'], ['strong', 'color-name'], ['span', 'color-status']].map(([tag, cls]) => {
      const node = document.createElement(tag); node.className = cls; info.append(node); return node;
    });
    button.append(orb, info);
    const entry = { button, orb, labels, color, thumbnail: undefined, image: null };
    button.onclick = () => { if (!destroyed && !locked && onSelect(entry.color) !== false) selected(entry.color.id); };
    return entry;
  }
  function loadThumbnail(image) {
    const path = image.getAttribute('data-thumbnail');
    if (!path) return;
    image.removeAttribute('data-thumbnail'); image.src = path;
    imageObserver?.unobserve(image);
  }
  function updateEntry(entry, color) {
    entry.color = color; entry.button.disabled = locked;
    entry.button.setAttribute('aria-pressed', String(color.id === selectedId));
    entry.button.setAttribute('data-readiness', color.publicPreview === true ? 'preview' : color.generationReady ? 'ready' : color.referenceStatus === 'missing' ? 'missing' : 'inactive');
    const name = color.displayName || color.name || color.id, status = colorStatus(color);
    [color.id, name, status].forEach((text, i) => setText(entry.labels[i], text));
    entry.button.setAttribute('aria-label', `${color.id} ${name}，${status}`);
    // Reuse the actual image node and src on selection, admission and unchanged catalog updates.
    // Only verified, same-origin public thumbnails; neutral fallback never guesses RGB.
    const publicThumbnail = /^GTPU-\d{4}$/.test(color.id) && typeof color.publicThumbnailUrl === 'string'
      && new RegExp(`^/assets/ai-color-thumbnails/${color.id}/[a-f0-9]{16}\\.webp$`).test(color.publicThumbnailUrl) ? color.publicThumbnailUrl : null;
    const thumbnail = publicThumbnail || (color.thumbnailUrl === `/api/colors/${color.id}/thumbnail` ? color.thumbnailUrl : null);
    if (thumbnail !== entry.thumbnail) {
      if (entry.image) { imageObserver?.unobserve(entry.image); entry.image.remove(); }
      entry.image = null; entry.thumbnail = thumbnail;
      if (thumbnail) {
        const image = document.createElement('img'); image.loading = 'lazy'; image.decoding = 'async'; image.alt = '';
        image.setAttribute('data-thumbnail', thumbnail);
        image.onerror = () => image.remove(); entry.orb.append(image); entry.image = image;
        if (imageObserver) imageObserver.observe(image); else loadThumbnail(image);
      }
    }
  }
  function hasMore() { return limit < matches.length; }
  function queueMore() {
    if (destroyed || locked || !hasMore() || moreFrame !== null || renderFrame !== null) return;
    const load = () => {
      moreFrame = null;
      if (destroyed || locked || !hasMore()) return;
      limit = Math.min(limit + pageSize, matches.length); render();
    };
    if (requestFrame) moreFrame = requestFrame(load); else load();
  }
  function nearBottom() {
    if (scroll.clientHeight > 0 && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 180) queueMore();
  }
  function render() {
    if (destroyed) return;
    const query = search.value.trim().toLocaleLowerCase();
    matches = indexed.filter(item => item.text.includes(query)).map(item => item.color);
    const visible = matches.slice(0, limit), wanted = new Set(visible.map(color => color.id));
    for (const [id, entry] of entries) if (!wanted.has(id)) { if (entry.image) imageObserver?.unobserve(entry.image); entry.button.remove(); entries.delete(id); }
    const nodes = visible.map(color => {
      let entry = entries.get(color.id);
      if (!entry) { entry = createEntry(color); entries.set(color.id, entry); }
      updateEntry(entry, color); return entry.button;
    });
    const wantedNodes = new Set(nodes);
    for (const child of [...root.children]) if (!wantedNodes.has(child)) child.remove();
    if (typeof root.insertBefore === 'function') {
      nodes.forEach((node, i) => { if (root.children[i] !== node) root.insertBefore(node, root.children[i] || null); });
    } else if (nodes.some((node, i) => root.children[i] !== node)) {
      // Minimal DOM fixtures do not implement insertBefore; preserve node identity there too.
      for (const node of [...root.children]) node.remove();
      root.append(...nodes);
    }
    setText(get('color-count'), `${colors.length} 款`);
    setText(get('color-search-status'), matches.length ? `找到 ${matches.length} 款 · 顯示 ${Math.min(limit, matches.length)} 款` : '沒有符合的色號或名稱');
    more.hidden = Boolean(observer || scroll.addEventListener) || !hasMore(); more.disabled = locked;
    sentinel.hidden = !hasMore();
    if (observer) { observer.unobserve(sentinel); if (hasMore() && !locked) observer.observe(sentinel); }
    else nearBottom();
    updateIndicator();
  }
  function queryChanged() {
    if (destroyed) return;
    limit = pageSize;
    if (moreFrame !== null) { cancelFrame?.(moreFrame); moreFrame = null; }
    if (renderFrame !== null) return;
    if (requestFrame) renderFrame = requestFrame(() => { renderFrame = null; render(); if (!observer) nearBottom(); });
    else render();
  }
  const options = get('filter-options'); options.replaceChildren();
  if (filter) {
    filter.replaceChildren();
    for (const value of ['', ...colorKeywords]) {
      const option = document.createElement('option'); option.value = value; option.textContent = value || '篩選膜色'; filter.append(option);
    }
    filter.value = '';
  }
  get('filter-current').textContent = '篩選膜色';
  options.setAttribute('aria-label', '膜色名稱關鍵字捷徑，非色系分類');
  for (const keyword of colorKeywords) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = keyword;
    button.setAttribute('aria-label', `搜尋名稱含「${keyword}」的膜色`);
    button.onclick = () => { if (destroyed) return; search.value = keyword; if (filter) filter.value = keyword; queryChanged(); closeDialog(dialog); };
    options.append(button);
  }
  bind(get('filter-open'), 'onclick', () => { if (!destroyed) { openDialog(dialog, get('filter-open')); get('filter-open').setAttribute('aria-expanded', 'true'); } });
  bind(get('filter-close'), 'onclick', () => closeDialog(dialog));
  // Native dialog / the shared dialog port restores focus according to the input modality.
  bind(dialog, 'onclose', () => get('filter-open').setAttribute('aria-expanded', 'false'));
  if (filter) bind(filter, 'onchange', () => { search.value = colorKeywords.includes(filter.value) ? filter.value : ''; queryChanged(); });
  bind(search, 'oninput', () => { if (filter) filter.value = ''; queryChanged(); });
  bind(more, 'onclick', queueMore);
  if (Observer) observer = new Observer(items => { if (items.some(item => item.target === sentinel && item.isIntersecting)) queueMore(); },
    { root: scroll, rootMargin: '0px 0px 180px 0px', threshold: 0 });
  if (Observer) imageObserver = new Observer(items => {
    for (const item of items) if (item.isIntersecting) loadThumbnail(item.target);
  }, { root: scroll, rootMargin: '80px 0px', threshold: 0 });
  scroll.addEventListener?.('scroll', onScroll, { passive: true });
  if (track) {
    view?.addEventListener?.('resize', queueIndicator);
    view?.addEventListener?.('pageshow', resumeIndicator);
    view?.addEventListener?.('focus', resumeIndicator);
    document.addEventListener?.('visibilitychange', resumeIndicator);
    if (SizeObserver) { sizeObserver = new SizeObserver(queueIndicator); sizeObserver.observe(scroll); sizeObserver.observe(root); }
  }
  indexColors();
  if (revealInitialSelection) {
    const index = colors.findIndex(color => color.id === selectedId);
    if (index >= 0) limit = Math.max(pageSize, Math.ceil((index + 1) / pageSize) * pageSize);
  }
  render();
  if (revealInitialSelection) {
    // Keep source order; materialize the selected batch, but only the visible
    // thumbnails receive a src. Move this scroll container, never the document.
    const reveal = () => {
      revealFrame = null;
      const button = entries.get(selectedId)?.button;
      if (destroyed || !button || scroll.clientHeight <= 0) return;
      const item = button.getBoundingClientRect(), bounds = scroll.getBoundingClientRect();
      scroll.scrollTop = Math.max(0, scroll.scrollTop + item.top - bounds.top
        - Math.max(0, (scroll.clientHeight - item.height) / 2));
      queueIndicator();
    };
    if (requestFrame) revealFrame = requestFrame(reveal); else reveal();
  }
  return {
    lock(value) {
      if (destroyed || locked === value) return;
      locked = value; for (const entry of entries.values()) entry.button.disabled = value; more.disabled = value;
      if (observer) { observer.unobserve(sentinel); if (!locked && hasMore()) observer.observe(sentinel); }
    },
    select: selected,
    update(nextColors, { selectedId: nextSelectedId = selectedId } = {}) {
      if (destroyed) return;
      // Session/catalog completion upgrades the existing presentation. Keep the
      // search, materialized batch, image nodes and native list position intact.
      colors = nextColors; selectedId = nextSelectedId; indexColors(); render();
    },
    destroy() {
      if (destroyed) return; destroyed = true;
      if (renderFrame !== null) cancelFrame?.(renderFrame);
      if (moreFrame !== null) cancelFrame?.(moreFrame);
      if (indicatorFrame !== null) cancelFrame?.(indicatorFrame);
      if (revealFrame !== null) cancelFrame?.(revealFrame);
      observer?.disconnect(); imageObserver?.disconnect(); sizeObserver?.disconnect(); scroll.removeEventListener?.('scroll', onScroll); sentinel.remove();
      view?.removeEventListener?.('resize', queueIndicator);
      view?.removeEventListener?.('pageshow', resumeIndicator);
      view?.removeEventListener?.('focus', resumeIndicator);
      document.removeEventListener?.('visibilitychange', resumeIndicator);
      if (track) track.hidden = true;
      for (const [node, property, handler] of handlers) if (node[property] === handler) node[property] = null;
      for (const entry of entries.values()) entry.button.onclick = null;
      entries.clear(); indexed = []; matches = []; colors = [];
    },
  };
}
