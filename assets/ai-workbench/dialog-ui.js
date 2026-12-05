// Presentation only: pointer/keyboard focus and modal dismissal never submit an action.
export function createDialogUI({ document }) {
  const root = document.documentElement, records = new Map(), stack = [];
  let modality = 'pointer';
  const setModality = value => { modality = value; root.setAttribute('data-input-modality', value); };
  const pointer = () => setModality('pointer');
  const keyboard = event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    const editable = ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName) || event.target?.isContentEditable;
    // Virtual-keyboard text/Return must not bring back touch focus rings. Tab and
    // navigation keys, or activating a button with Enter/Space, are keyboard UI.
    if (['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)
      || !editable && ['Enter', ' ', 'Escape'].includes(event.key)) setModality('keyboard');
  };
  setModality('pointer');
  document.addEventListener?.('pointerdown', pointer, true);
  document.addEventListener?.('keydown', keyboard, true);

  function focus(target) {
    if (!target || target.isConnected === false || target.hidden || target.disabled || target.closest?.('[hidden]')) return;
    const containingDialog = target.closest?.('dialog');
    if (containingDialog && !containingDialog.open) return;
    const activeDialog = stack.findLast(dialog => dialog.open) || document.querySelector?.('dialog[open]');
    if (activeDialog && target !== activeDialog && !activeDialog.contains?.(target)) return;
    target.focus?.({ preventScroll: true });
  }
  const outside = (event, rect) => Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
    && Number.isFinite(rect?.left) && Number.isFinite(rect?.right) && Number.isFinite(rect?.top) && Number.isFinite(rect?.bottom)
    && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
  function blank(dialog, event) {
    if (event.target === dialog && outside(event, dialog.getBoundingClientRect?.())) return true;
    if (!['image', 'original'].includes(dialog.getAttribute('data-view')) || !event.target?.hasAttribute?.('data-dismiss-space')) return false;
    const image = dialog.querySelector?.('[data-lightbox-borrowed]') || dialog.querySelector?.('#lightbox-image');
    // Loading or access failure leaves no private image on screen; the same
    // explicitly marked blank surface must still be dismissible.
    return Boolean(image && (image.hidden || outside(event, image.getBoundingClientRect?.())));
  }
  function restore(record) {
    if (record.dialog.open) return;
    const index = stack.indexOf(record.dialog); if (index >= 0) stack.splice(index, 1);
    const target = record.trigger; record.trigger = null; record.pointerOutside = false;
    focus(target);
  }
  function bind(dialog, options = {}) {
    if (!dialog) return;
    if (records.has(dialog)) { Object.assign(records.get(dialog).options, options); return; }
    dialog.setAttribute('tabindex', '-1');
    const record = { dialog, options: { ...options }, trigger: null, pointerOutside: false, pointerStart: null, listeners: [] };
    const listen = (type, fn) => { dialog.addEventListener?.(type, fn); record.listeners.push([type, fn]); };
    const dismiss = () => record.options.onDismiss ? record.options.onDismiss() : close(dialog);
    listen('pointerdown', event => {
      record.pointerOutside = (event.button === undefined || event.button === 0) && event.isPrimary !== false && blank(dialog, event);
      record.pointerStart = { x: event.clientX, y: event.clientY };
    });
    listen('pointercancel', () => { record.pointerOutside = false; record.pointerStart = null; });
    listen('click', event => {
      const start = record.pointerStart;
      const tapped = start && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 12;
      const dismissible = record.pointerOutside && tapped && event.detail !== 0 && blank(dialog, event);
      record.pointerOutside = false; record.pointerStart = null;
      if (!dismissible) return;
      event.preventDefault(); event.stopPropagation(); dismiss();
    });
    listen('cancel', event => {
      if (event.defaultPrevented) return;
      event.preventDefault(); dismiss();
    });
    listen('close', () => restore(record));
    records.set(dialog, record);
  }
  function open(dialog, trigger = document.activeElement) {
    bind(dialog);
    if (dialog.open) return;
    const record = records.get(dialog); record.trigger = trigger;
    dialog.showModal();
    stack.push(dialog);
    // A labelled static container announces the dialog without preselecting X
    // or a destructive/paid action. Native modal focus trapping remains intact.
    focus(dialog);
  }
  function close(dialog, { restoreFocus = true } = {}) {
    const record = records.get(dialog);
    if (!restoreFocus && record) record.trigger = null;
    if (dialog.open) dialog.close();
    if (record && !dialog.addEventListener) restore(record); // Limited offline DOM fixture.
  }
  function destroy() {
    document.removeEventListener?.('pointerdown', pointer, true);
    document.removeEventListener?.('keydown', keyboard, true);
    for (const record of records.values()) for (const [type, fn] of record.listeners) record.dialog.removeEventListener?.(type, fn);
    records.clear();
    stack.length = 0;
    root.removeAttribute('data-input-modality');
  }
  return { open, close, focus, bind, destroy, get modality() { return modality; } };
}
