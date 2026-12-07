// Presentation/gesture state only. Never performs an HTTP request or changes generation eligibility.
export function swipeDirection(start, end, width) {
  if (!start || !end || start.cancelled || start.x < 24 || start.x > width - 24) return 0;
  const dx = end.x - start.x, dy = end.y - start.y;
  return Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.5 ? dx < 0 ? 1 : -1 : 0;
}
export function wireWorkbenchLayout({ document, window, movePreview, openPreview, canPreview }) {
  const get = id => document.getElementById(id), root = document.documentElement;
  // The DOM substitute intentionally tests orchestration separately from native gesture/layout APIs.
  if (!get('stage')?.addEventListener) return;
  const header = get('site-header'), search = get('color-search'), list = get('color-scroll');
  let hiddenHeight = 0, collapsed = false, keyboard = false, previousHeader = 0, gesture = null, suppressClickUntil = 0;
  let tracking = false, touching = false, scrollFrame = null, settleTimer = null, lastTop = 0;
  let direction = 0, directionDistance = 0, baseHeight = window.innerHeight;
  const mobile = () => window.innerWidth < 992;
  const modalOpen = () => Boolean(document.querySelector('dialog[open], .aks-mobile-menu.is-open'));
  const canMoveHeader = () => mobile() && !keyboard && document.activeElement !== search && !modalOpen()
    && Math.abs((window.visualViewport?.scale || 1) - 1) < .05;
  const headerHeight = () => header.getBoundingClientRect().height;
  const listPosition = () => Math.max(0, Math.min(list.scrollTop, Math.max(0, list.scrollHeight - list.clientHeight)));
  function paintHeader(value, followScroll = false) {
    const height = headerHeight();
    hiddenHeight = mobile() ? Math.max(0, Math.min(height, value)) : 0;
    collapsed = height > 0 && hiddenHeight >= height - .5;
    root.classList.toggle('header-tracking', followScroll);
    root.classList.toggle('header-collapsed', collapsed);
    root.style.setProperty('--aks-header-hidden', `${hiddenHeight}px`);
    header.inert = collapsed; header.setAttribute('aria-hidden', String(collapsed));
  }
  function stopTracking() {
    tracking = false; touching = false;
    if (scrollFrame !== null) window.cancelAnimationFrame(scrollFrame);
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    scrollFrame = settleTimer = null;
    root.classList.remove('header-tracking');
    lastTop = listPosition();
  }
  function settleHeader() {
    if (touching) return;
    const allowed = canMoveHeader(), wasTracking = tracking;
    stopTracking();
    if (!allowed || !wasTracking) return;
    const hide = directionDistance >= 12 ? direction > 0 : hiddenHeight >= headerHeight() / 2;
    paintHeader(hide ? headerHeight() : 0);
  }
  function queueSettle() {
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    // Wait for native momentum to finish instead of interrupting it on touchend.
    settleTimer = window.setTimeout(settleHeader, 120);
  }
  function startTracking() {
    if (!canMoveHeader()) return false;
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    settleTimer = null;
    if (!tracking) {
      // A new gesture can interrupt the 280ms settle. Continue from the rendered
      // position, not its previous endpoint, so reversing never snaps the header.
      const transform = window.getComputedStyle(header).transform;
      if (transform && transform !== 'none' && window.DOMMatrixReadOnly) {
        hiddenHeight = Math.max(0, Math.min(headerHeight(), -new window.DOMMatrixReadOnly(transform).m42));
      }
      paintHeader(hiddenHeight, true);
      direction = 0; directionDistance = 0;
    }
    tracking = true; lastTop = listPosition();
    return true;
  }
  function followList() {
    scrollFrame = null;
    const top = listPosition(), max = Math.max(0, list.scrollHeight - list.clientHeight);
    // Expanding the viewport at the last row may clamp scrollTop. That layout
    // adjustment is not an upward user scroll and must not reverse the header.
    const delta = top - Math.min(lastTop, max);
    lastTop = top;
    if (!tracking || !canMoveHeader()) return;
    if (Math.abs(delta) > .1) {
      const nextDirection = Math.sign(delta);
      directionDistance = nextDirection === direction ? directionDistance + Math.abs(delta) : Math.abs(delta);
      direction = nextDirection;
      paintHeader(hiddenHeight + delta, true);
    }
    queueSettle();
  }
  const viewport = () => {
    const visual = window.visualViewport, zoomed = visual && Math.abs(visual.scale - 1) > .05;
    if (zoomed) return; // Never counteract browser pinch zoom.
    const height = visual?.height || window.innerHeight;
    if (document.activeElement !== search) baseHeight = Math.max(height, window.innerHeight);
    const open = mobile() && document.activeElement === search && baseHeight - height > 120;
    if (open && !keyboard) { previousHeader = hiddenHeight; stopTracking(); paintHeader(headerHeight()); }
    if (!open && keyboard) paintHeader(previousHeader);
    keyboard = open; root.classList.toggle('search-keyboard', keyboard);
    root.style.setProperty('--workbench-height', `${Math.round(height)}px`);
    root.style.setProperty('--visual-top', `${Math.round(visual?.offsetTop || 0)}px`);
    if (!mobile()) { stopTracking(); paintHeader(0); }
    else if (collapsed) paintHeader(headerHeight(), tracking);
  };
  window.visualViewport?.addEventListener('resize', viewport);
  window.visualViewport?.addEventListener('scroll', viewport);
  window.addEventListener('resize', viewport);
  search.addEventListener('focus', viewport); search.addEventListener('blur', () => window.requestAnimationFrame(viewport));
  // Only the color scroller supplies header movement. No workspace/photo-region
  // vertical gesture listener and no preventDefault or scrollTop assignment.
  list.addEventListener('touchstart', event => {
    if (event.touches.length !== 1 || !startTracking()) { stopTracking(); return; }
    touching = true;
  }, { passive: true });
  list.addEventListener('touchmove', event => {
    if (event.touches.length !== 1) stopTracking();
  }, { passive: true });
  list.addEventListener('touchend', () => { touching = false; if (tracking) queueSettle(); }, { passive: true });
  list.addEventListener('touchcancel', () => { touching = false; if (tracking) queueSettle(); }, { passive: true });
  list.addEventListener('wheel', event => {
    if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    if (!tracking) startTracking();
    if (tracking) queueSettle();
  }, { passive: true });
  list.addEventListener('scroll', () => {
    if (scrollFrame === null) scrollFrame = window.requestAnimationFrame(followList);
  }, { passive: true });
  list.addEventListener('scrollend', () => { if (!touching && tracking) queueSettle(); });
  const stage = get('stage');
  stage.addEventListener('touchstart', event => {
    gesture = canPreview() && event.target === get('preview') && event.touches.length === 1
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
  }, { passive: true });
  stage.addEventListener('touchmove', event => {
    if (!gesture) return;
    if (event.touches.length !== 1) { gesture.cancelled = true; return; }
    const dx = event.touches[0].clientX - gesture.x, dy = event.touches[0].clientY - gesture.y;
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.4) gesture.cancelled = true;
  }, { passive: true });
  stage.addEventListener('touchcancel', () => { gesture = null; suppressClickUntil = performance.now() + 500; });
  stage.addEventListener('touchend', event => {
    const start = gesture; gesture = null;
    if (!start || !event.changedTouches.length || event.touches.length) return;
    const direction = swipeDirection(start, { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY }, window.innerWidth);
    if (direction && canPreview()) { suppressClickUntil = performance.now() + 600; movePreview(direction); }
    else if (start.cancelled) suppressClickUntil = performance.now() + 600;
  }, { passive: true });
  get('preview').addEventListener('click', event => {
    if (performance.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation(); return; }
    if (canPreview()) void openPreview();
  });
  get('preview').addEventListener('keydown', event => {
    if (['Enter',' '].includes(event.key) && canPreview()) { event.preventDefault(); void openPreview(); }
  });
  viewport();
}
