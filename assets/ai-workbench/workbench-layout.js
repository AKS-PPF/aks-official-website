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
  const list = get('color-scroll'), header = get('site-header'), search = get('color-search');
  const workspace = get('ai-workbench') || get('workbench');
  let collapsed = false, keyboard = false, previousHeader = false, gesture = null, suppressClickUntil = 0, headerGesture = null;
  let baseHeight = window.innerHeight;
  const mobile = () => window.innerWidth < 992;
  const modalOpen = () => Boolean(document.querySelector('dialog[open]'));
  const setHeader = next => {
    collapsed = mobile() && next;
    root.classList.toggle('header-collapsed', collapsed);
    header.inert = collapsed; header.setAttribute('aria-hidden', String(collapsed));
  };
  const viewport = () => {
    const visual = window.visualViewport, zoomed = visual && Math.abs(visual.scale - 1) > .05;
    if (zoomed) return; // Never counteract browser pinch zoom.
    const height = visual?.height || window.innerHeight;
    if (document.activeElement !== search) baseHeight = Math.max(height, window.innerHeight);
    const open = mobile() && document.activeElement === search && baseHeight - height > 120;
    if (open && !keyboard) { previousHeader = collapsed; setHeader(true); }
    if (!open && keyboard) setHeader(previousHeader);
    keyboard = open; root.classList.toggle('search-keyboard', keyboard);
    root.style.setProperty('--workbench-height', `${Math.round(height)}px`);
    root.style.setProperty('--visual-top', `${Math.round(visual?.offsetTop || 0)}px`);
    if (!mobile()) setHeader(false);
  };
  window.visualViewport?.addEventListener('resize', viewport);
  window.visualViewport?.addEventListener('scroll', viewport);
  window.addEventListener('resize', viewport);
  search.addEventListener('focus', viewport); search.addEventListener('blur', () => window.requestAnimationFrame(viewport));
  workspace.addEventListener('touchstart', event => {
    const inList = list.contains(event.target);
    headerGesture = mobile() && !keyboard && !modalOpen() && Math.abs((window.visualViewport?.scale || 1) - 1) < .05
      && event.touches.length === 1 && (inList || collapsed) && !event.target.closest('input,textarea,select')
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY, inList, top: list.scrollTop } : null;
  }, { passive: true });
  workspace.addEventListener('touchmove', event => {
    if (!headerGesture || event.touches.length !== 1) return;
    const dx = event.touches[0].clientX - headerGesture.x, dy = event.touches[0].clientY - headerGesture.y;
    if (Math.abs(dy) < 24 || Math.abs(dy) <= Math.abs(dx) * 1.4) return;
    const hide = dy < 0 && !collapsed && headerGesture.inList;
    const reveal = dy > 42 && collapsed && (!headerGesture.inList || headerGesture.top <= 1 && list.scrollTop <= 1);
    if (hide || reveal) {
      if (event.cancelable) event.preventDefault();
      if (gesture) gesture.cancelled = true;
      suppressClickUntil = performance.now() + 500;
      setHeader(hide); headerGesture = null;
    }
  }, { passive: false });
  workspace.addEventListener('touchcancel', () => { headerGesture = null; });
  workspace.addEventListener('touchend', () => { headerGesture = null; });
  workspace.addEventListener('wheel', event => {
    if (!mobile() || keyboard || modalOpen() || event.ctrlKey || Math.abs(event.deltaY) < 14 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const inList = list.contains(event.target);
    if (!collapsed && inList && event.deltaY > 0 || collapsed && (!inList || list.scrollTop <= 1) && event.deltaY < -35) {
      event.preventDefault(); setHeader(event.deltaY > 0);
    }
  }, { passive: false });
  const stage = get('stage');
  stage.addEventListener('touchstart', event => {
    gesture = canPreview() && event.target === get('preview') && event.touches.length === 1
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
  }, { passive: true });
  stage.addEventListener('touchmove', event => { if (event.touches.length !== 1 && gesture) gesture.cancelled = true; }, { passive: true });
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
