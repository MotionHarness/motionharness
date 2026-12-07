import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

const pendingLocks = new WeakMap<Document, object>();
interface NumericDragOptions {
  readVersion?(): string;
  subscribeVersion?(listener: () => void): () => void;
  disabled?: boolean;
  axis: 'horizontal' | 'diagonal';
  onMove(distance: number): void;
  onEnd(moved: boolean): void;
  onCancel(): void;
}

export function useNumericDrag(options: NumericDragOptions) {
  const current = useRef(options);
  current.current = options;
  const gesture = useRef<{ cancel(): void } | null>(null);
  const cancel = () => gesture.current?.cancel();
  useEffect(() => cancel, [options.disabled]);

  function start(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || current.current.disabled || gesture.current) return;
    const element = event.currentTarget, doc = element.ownerDocument, win = doc.defaultView;
    if (doc.pointerLockElement) return;
    const pointer = event.pointerId, mouse = !event.pointerType || event.pointerType === 'mouse';
    element.dataset.numericDragMode = 'capture';
    element.dataset.numericDragSupport = typeof element.requestPointerLock === 'function' ? 'available' : 'unavailable';
    delete element.dataset.numericDragError;
    delete element.dataset.numericDragErrorMessage;
    delete element.dataset.numericDragActivation;
    delete element.dataset.numericDragFocused;
    const axis = current.current.axis, context = current.current.readVersion?.();
    let x = event.clientX, y = event.clientY, distance = 0, moved = false, ended = false, pending = false, locked = false;
    const token = {};
    const valid = () => !ended && !current.current.disabled && current.current.readVersion?.() === context;
    const unsubscribeContext = current.current.subscribeVersion?.(() => { if (!valid()) finish(false); });
    const exitLock = () => { if (doc.pointerLockElement === element) doc.exitPointerLock(); };
    const detachLock = () => {
      doc.removeEventListener('pointerlockchange', lockChange);
      doc.removeEventListener('pointerlockerror', lockError);
      if (pendingLocks.get(doc) === token) pendingLocks.delete(doc);
    };
    function finish(commit: boolean) {
      if (ended) return;
      const accept = commit && valid();
      ended = true; gesture.current = null; unsubscribeContext?.();
      doc.removeEventListener('pointermove', pointerMove);
      doc.removeEventListener('pointerup', pointerUp);
      doc.removeEventListener('pointercancel', pointerCancel);
      element.removeEventListener('lostpointercapture', lostCapture);
      doc.removeEventListener('mousemove', mouseMove, true);
      doc.removeEventListener('mouseup', mouseUp, true);
      doc.removeEventListener('keydown', keyDown, true);
      doc.removeEventListener('visibilitychange', visibilityChange);
      win?.removeEventListener('blur', blur);
      if (!pending) detachLock();
      if (element.hasPointerCapture?.(pointer)) element.releasePointerCapture(pointer);
      exitLock();
      if (accept) current.current.onEnd(moved); else current.current.onCancel();
    }
    function lockChange() {
      if (doc.pointerLockElement === element) {
        pending = false; locked = true;
        element.dataset.numericDragMode = 'relative';
        if (pendingLocks.get(doc) === token) pendingLocks.delete(doc);
        if (ended) { detachLock(); exitLock(); }
      } else if (locked && !ended) finish(false);
    }
    function lockError(reason?: unknown) {
      pending = false;
      element.dataset.numericDragMode = 'capture';
      if (reason && typeof reason === 'object' && 'name' in reason && typeof reason.name === 'string'
        && 'message' in reason && typeof reason.message === 'string') {
        element.dataset.numericDragError = reason.name;
        element.dataset.numericDragErrorMessage = reason.message;
      } else if (!element.dataset.numericDragError) element.dataset.numericDragError = 'pointerlockerror';
      if (pendingLocks.get(doc) === token) pendingLocks.delete(doc);
      if (ended) detachLock();
      else if (!doc.pointerLockElement) {
        try { element.setPointerCapture?.(pointer); } catch { }
      }
    }
    function requestLock() {
      if (!mouse || !element.requestPointerLock || pendingLocks.has(doc)) return;
      pending = true; pendingLocks.set(doc, token);
      element.dataset.numericDragMode = 'requesting';
      element.dataset.numericDragActivation = String(win?.navigator.userActivation?.isActive);
      element.dataset.numericDragFocused = String(doc.hasFocus());
      try {
        if (element.hasPointerCapture?.(pointer)) element.releasePointerCapture(pointer);
        const request = element.requestPointerLock() as Promise<void> | void;
        request?.then(lockChange, lockError);
      } catch (error) { lockError(error); }
    }
    function move(dx: number, dy: number, event: MouseEvent) {
      if (!valid()) { finish(false); return; }
      const delta = axis === 'horizontal' ? dx : dx - dy;
      if (!moved && Math.abs(delta) < 3) return;
      event.preventDefault(); event.stopPropagation();
      if (!moved) { moved = true; requestLock(); }
      distance += delta * (event.shiftKey ? .1 : 1);
      current.current.onMove(distance);
    }
    function pointerMove(event: PointerEvent) {
      if (event.pointerId !== pointer || doc.pointerLockElement === element) return;
      move(event.clientX - x, event.clientY - y, event);
      if (moved) { x = event.clientX; y = event.clientY; }
    }
    function mouseMove(event: MouseEvent) {
      if (doc.pointerLockElement !== element) return;
      event.preventDefault(); event.stopPropagation();
      if (!(event.buttons & 1)) { finish(true); return; }
      move(event.movementX, event.movementY, event);
    }
    function pointerUp(event: PointerEvent) { if (event.pointerId === pointer) { event.preventDefault(); event.stopPropagation(); finish(true); } }
    function mouseUp(event: MouseEvent) { if (mouse && event.button === 0 && (locked || pending || moved)) { event.preventDefault(); event.stopPropagation(); finish(true); } }
    function pointerCancel(event: PointerEvent) { if (event.pointerId === pointer) finish(false); }
    function lostCapture(event: PointerEvent) {
      if (event.pointerId !== pointer || element.hasPointerCapture?.(pointer)) return;
      if (!pending && doc.pointerLockElement !== element) finish(false);
    }
    function blur() { finish(false); }
    function visibilityChange() { if (doc.visibilityState === 'hidden') finish(false); }
    function keyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
    }
    gesture.current = { cancel: () => finish(false) };
    doc.addEventListener('pointermove', pointerMove, { passive: false });
    doc.addEventListener('pointerup', pointerUp);
    doc.addEventListener('pointercancel', pointerCancel);
    element.addEventListener('lostpointercapture', lostCapture);
    doc.addEventListener('mousemove', mouseMove, { passive: false, capture: true });
    doc.addEventListener('mouseup', mouseUp, true);
    doc.addEventListener('pointerlockchange', lockChange);
    doc.addEventListener('pointerlockerror', lockError);
    doc.addEventListener('keydown', keyDown, true);
    doc.addEventListener('visibilitychange', visibilityChange);
    win?.addEventListener('blur', blur);
    element.setPointerCapture?.(pointer);
  }
  return { start, cancel, active: () => Boolean(gesture.current) };
}
