// Presentation/gesture state only. Never performs an HTTP request or changes generation eligibility.
export function swipeDirection(start, end, width) {
  if (!start || !end || start.cancelled || start.x < 24 || start.x > width - 24) return 0;
  const dx = end.x - start.x, dy = end.y - start.y;
  return Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.5 ? dx < 0 ? 1 : -1 : 0;
}
export function wireWorkbenchLayout({ document, window, movePreview, openPreview, canPreview, hintPreview = () => {} }) {
  const get = id => document.getElementById(id), root = document.documentElement;
  // The DOM substitute intentionally tests orchestration separately from native gesture/layout APIs.
  if (!get('stage')?.addEventListener) return;
  const header = get('site-header'), search = get('color-search'), list = get('color-scroll');
  const directionThreshold = 12;
  let collapsed = false, keyboard = false, previousHeader = false, gesture = null, suppressClickUntil = 0;
  let tracking = false, touching = false, scrollFrame = null, idleTimer = null, lastTop = 0;
  let travel = 0, baseHeight = window.innerHeight;
  const mobile = () => window.innerWidth < 992;
  const modalOpen = () => Boolean(document.querySelector('dialog[open], .aks-mobile-menu.is-open'));
  const canMoveHeader = () => mobile() && !keyboard && document.activeElement !== search && !modalOpen()
    && Math.abs((window.visualViewport?.scale || 1) - 1) < .05;
  const listLimit = () => Math.max(0, list.scrollHeight - list.clientHeight);
  const listPosition = (max = listLimit()) => Math.max(0, Math.min(list.scrollTop, max));
  function setCollapsed(value) {
    if (value === collapsed) return;
    collapsed = value;
    root.classList.toggle('header-collapsed', collapsed);
    header.inert = collapsed; header.setAttribute('aria-hidden', String(collapsed));
  }
  function stopTracking() {
    tracking = false; touching = false;
    if (scrollFrame !== null) window.cancelAnimationFrame(scrollFrame);
    if (idleTimer !== null) window.clearTimeout(idleTimer);
    scrollFrame = idleTimer = null;
  }
  function stopAfterMomentum() {
    if (!tracking || touching) return;
    if (idleTimer !== null) window.clearTimeout(idleTimer);
    // Limit tracking to a user gesture and its native momentum, including on
    // browsers without scrollend. The animation starts immediately in CSS.
    idleTimer = window.setTimeout(stopTracking, 120);
  }
  function startTracking() {
    if (!canMoveHeader()) return false;
    if (idleTimer !== null) window.clearTimeout(idleTimer);
    idleTimer = null; travel = 0;
    tracking = true; lastTop = listPosition();
    return true;
  }
  function followList() {
    scrollFrame = null;
    if (!canMoveHeader()) return stopTracking();
    const max = listLimit(), top = listPosition(max);
    // Expanding the viewport at the last row may clamp scrollTop. That layout
    // adjustment is not an upward user scroll and must not reverse the header.
    const delta = top - Math.min(lastTop, max);
    lastTop = top;
    if (top === 0) {
      travel = 0;
      setCollapsed(false);
    } else if (Math.abs(delta) > .1) {
      // Only switch endpoints on deliberate movement. CSS also handles a
      // reversal partway through the transition from the current position.
      travel = Math.sign(delta) === Math.sign(travel) ? travel + delta : delta;
      if (travel <= -directionThreshold) setCollapsed(false);
      // A short filtered list could otherwise hit the top as it grows and
      // immediately undo the collapse.
      if (!collapsed && travel >= directionThreshold && max > header.offsetHeight) setCollapsed(true);
    }
    stopAfterMomentum();
  }
  const viewport = () => {
    const visual = window.visualViewport, zoomed = visual && Math.abs(visual.scale - 1) > .05;
    if (zoomed) return; // Never counteract browser pinch zoom.
    const height = visual?.height || window.innerHeight;
    if (document.activeElement !== search) baseHeight = Math.max(height, window.innerHeight);
    const open = mobile() && document.activeElement === search && baseHeight - height > 120;
    if (open && !keyboard) { previousHeader = collapsed; stopTracking(); setCollapsed(true); }
    if (!open && keyboard) setCollapsed(previousHeader && listPosition() > 0);
    keyboard = open; root.classList.toggle('search-keyboard', keyboard);
    root.style.setProperty('--workbench-height', `${Math.round(height)}px`);
    root.style.setProperty('--visual-top', `${Math.round(visual?.offsetTop || 0)}px`);
    if (!mobile()) { stopTracking(); setCollapsed(false); }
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
  list.addEventListener('touchend', () => { touching = false; stopAfterMomentum(); }, { passive: true });
  list.addEventListener('touchcancel', () => { touching = false; stopAfterMomentum(); }, { passive: true });
  list.addEventListener('wheel', event => {
    if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    if (!tracking) startTracking();
    stopAfterMomentum();
  }, { passive: true });
  list.addEventListener('scroll', () => {
    if (tracking && scrollFrame === null) scrollFrame = window.requestAnimationFrame(followList);
    // Filtering can return the list to the top with no scrollable rows left.
    if (!tracking && collapsed && list.scrollTop <= 0 && canMoveHeader()) setCollapsed(false);
  }, { passive: true });
  const stage = get('stage');
  stage.addEventListener('touchstart', event => {
    gesture = canPreview() && event.target === get('preview') && event.touches.length === 1
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
  }, { passive: true });
  stage.addEventListener('touchmove', event => {
    if (!gesture) return;
    if (event.touches.length !== 1) { gesture.cancelled = true; hintPreview(0); return; }
    const dx = event.touches[0].clientX - gesture.x, dy = event.touches[0].clientY - gesture.y;
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.4) gesture.cancelled = true;
    const direction = swipeDirection(gesture, event.touches[0], window.innerWidth);
    if (direction !== gesture.hint) {
      gesture.hint = direction;
      hintPreview(direction && canPreview() ? direction : 0);
    }
  }, { passive: true });
  stage.addEventListener('touchcancel', () => { gesture = null; hintPreview(0); suppressClickUntil = performance.now() + 500; });
  stage.addEventListener('touchend', event => {
    const start = gesture; gesture = null;
    if (!start || !event.changedTouches.length || event.touches.length) { hintPreview(0); return; }
    const direction = swipeDirection(start, { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY }, window.innerWidth);
    if (direction && canPreview()) { suppressClickUntil = performance.now() + 600; movePreview(direction); }
    else if (start.cancelled) suppressClickUntil = performance.now() + 600;
    hintPreview(0);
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
