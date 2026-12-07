// Coordinates are in viewport pixels. Only the image inside the viewer is transformed.
export function wireLightboxGestures(media, { isOpen, getImage, navigate }) {
  const pointers = new Map();
  let scale = 1, x = 0, y = 0;
  let stroke = null, lastTap = null, suppressClickUntil = 0;
  const point = event => ({ x: event.clientX, y: event.clientY });
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

  function geometry() {
    const [a, b] = pointers.values();
    return b ? { x:(a.x + b.x) / 2, y:(a.y + b.y) / 2, span:distance(a, b) } : a;
  }
  function changeView(from, to, targetScale) {
    const image = getImage();
    if (!image || image.hidden) return;
    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const next = clamp(targetScale, 1, 4), ratio = next / scale;
    const maxX = Math.max(0, (rect.width * ratio - media.clientWidth) / 2);
    const maxY = Math.max(0, (rect.height * ratio - media.clientHeight) / 2);
    // Keep the touched image detail under the finger, also while pinching off-center.
    x = clamp(x + to.x - from.x + (rect.left + rect.width / 2 - from.x) * (ratio - 1), -maxX, maxX);
    y = clamp(y + to.y - from.y + (rect.top + rect.height / 2 - from.y) * (ratio - 1), -maxY, maxY);
    scale = next;
    media.style.setProperty('--aks-image-view', `translate(${x}px, ${y}px) scale(${scale})`);
  }
  function reset() {
    scale = 1; x = y = 0;
    media.style.removeProperty('--aks-image-view');
    pointers.clear(); stroke = null; lastTap = null;
  }
  media.addEventListener('pointerdown', event => {
    if (!isOpen() || event.button !== 0 || event.target.closest('button,a')) return;
    const pos = point(event);
    if (!pointers.size) {
      stroke = { start:pos, onImage:event.target === getImage(), startedAt:event.timeStamp, moved:false, multi:false };
    } else {
      stroke.multi = true; lastTap = null;
    }
    pointers.set(event.pointerId, pos);
    media.setPointerCapture(event.pointerId);
  });
  media.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    const previous = geometry(), pos = point(event);
    pointers.set(event.pointerId, pos);
    if (distance(stroke.start, pos) > 10) stroke.moved = true;
    const next = geometry();
    if (pointers.size === 2 && previous.span > 0) changeView(previous, next, scale * next.span / previous.span);
    else if (pointers.size === 1 && scale > 1) changeView(previous, next, scale);
  });
  media.addEventListener('pointerup', event => {
    if (!pointers.delete(event.pointerId) || pointers.size) return;
    const gesture = stroke, pos = point(event);
    stroke = null;
    const moved = gesture.moved || distance(gesture.start, pos) > 10;
    if (gesture.multi || moved) {
      lastTap = null; suppressClickUntil = performance.now() + 450;
      const dx = pos.x - gesture.start.x, dy = pos.y - gesture.start.y;
      if (!gesture.multi && scale === 1 && Math.abs(dx) >= 48 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
        navigate(dx < 0 ? 1 : -1);
      }
    } else if (gesture.onImage && event.timeStamp - gesture.startedAt < 350) {
      if (lastTap && event.timeStamp - lastTap.time <= 350 && distance(lastTap, pos) < 28) {
        changeView(pos, pos, scale > 1 ? 1 : 2);
        lastTap = null; suppressClickUntil = performance.now() + 450;
      } else lastTap = { ...pos, time:event.timeStamp };
    } else lastTap = null;
  });
  function cancel(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size) stroke.multi = true; else stroke = null;
    lastTap = null;
  }
  media.addEventListener('pointercancel', cancel);
  media.addEventListener('lostpointercapture', cancel);
  media.addEventListener('click', event => {
    if (performance.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  media.addEventListener('dragstart', event => event.preventDefault());
  window.addEventListener('resize', reset);
  return reset;
}
