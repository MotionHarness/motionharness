/** Host-only traversal across MotionHarness's same-origin composition viewport boundary. */
export function viewportParent(element: Element): Element | null {
  return element.parentElement ?? element.ownerDocument.defaultView?.frameElement ?? null;
}
export function viewportContains(root: Element, node: Node): boolean {
  for (let current: Node | null = node; current;) {
    if (root.contains(current)) return true;
    current = current.ownerDocument?.defaultView?.frameElement ?? null;
  }
  return false;
}
export function viewportElements<T extends Element = HTMLElement>(root: ParentNode | null, selector: string): T[] {
  if (!root) return [];
  const result = [...root.querySelectorAll<T>(selector)];
  for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe[data-mh-composition-viewport]')) {
    if (frame.style.visibility !== 'hidden' && !frame.closest('[inert]') && frame.contentDocument) result.push(...viewportElements<T>(frame.contentDocument, selector));
  }
  return result;
}
function frameTransform(frame: HTMLIFrameElement, bounds = frame.getBoundingClientRect()) {
  return { x: bounds.x, y: bounds.y, sx: bounds.width / frame.offsetWidth, sy: bounds.height / frame.offsetHeight };
}
export function viewportBounds(element: Element): DOMRect {
  const rect = element.getBoundingClientRect();
  let x = rect.x, y = rect.y, width = rect.width, height = rect.height;
  for (let frame = element.ownerDocument.defaultView?.frameElement as HTMLIFrameElement | null; frame; frame = frame.ownerDocument.defaultView?.frameElement as HTMLIFrameElement | null) {
    const transform = frameTransform(frame);
    x = transform.x + x * transform.sx; y = transform.y + y * transform.sy; width *= transform.sx; height *= transform.sy;
  }
  return new DOMRect(x, y, width, height);
}
export function viewportHits(document: Document, x: number, y: number): Element[] {
  return (document.elementsFromPoint?.(x, y) ?? []).flatMap(element => {
    if (!element.matches('iframe[data-mh-composition-viewport]')) return [element];
    const frame = element as HTMLIFrameElement, transform = frameTransform(frame);
    return frame.contentDocument && transform.sx && transform.sy
      ? [...viewportHits(frame.contentDocument, (x - transform.x) / transform.sx, (y - transform.y) / transform.sy), frame] : [frame];
  });
}
export function viewportPointerCapture(root: HTMLElement, pointer: number, capture: boolean) {
  const frame = root.querySelector<HTMLIFrameElement>('iframe[data-mh-composition-viewport]:not([style*="visibility: hidden"])');
  const target = frame?.contentDocument?.documentElement ?? root;
  if (capture) target.setPointerCapture(pointer);
  else { if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer); if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer); }
}

/** Author events keep their logical coordinates. The host receives a separate
 * event in host coordinates for selection, pan/zoom and keyboard shortcuts. */
export function relayViewportEvents(frame: HTMLIFrameElement) {
  const document = frame.contentDocument!;
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'click', 'dblclick', 'contextmenu', 'wheel', 'gesturestart', 'gesturechange', 'gestureend', 'keydown', 'keyup']) {
    document.addEventListener(type, event => {
      const target = event.target as Element;
      if (target.closest?.('input,textarea,select,[contenteditable="true"]')) {
        if (type.startsWith('gesture') || type === 'wheel' && ((event as WheelEvent).ctrlKey || (event as WheelEvent).metaKey)) event.preventDefault();
        return;
      }
      const mouse = event as MouseEvent, transform = frameTransform(frame, viewportBounds(frame));
      const init = { bubbles: true, cancelable: true, composed: true, ...Object.fromEntries(['detail','button','buttons','pointerId','pointerType','isPrimary','pressure','altKey','ctrlKey','metaKey','shiftKey','deltaX','deltaY','deltaZ','deltaMode','key','code','repeat'].map(key => [key, (event as unknown as Record<string, unknown>)[key]])),
        clientX: transform.x + mouse.clientX * transform.sx, clientY: transform.y + mouse.clientY * transform.sy };
      const keyboard = event as KeyboardEvent;
      const forwarded = type.startsWith('key') ? new KeyboardEvent(type, {
        ...init, isComposing: keyboard.isComposing, modifierAltGraph: keyboard.getModifierState('AltGraph'),
      }) : type === 'wheel' ? new WheelEvent(type, init) : type.startsWith('pointer') || type === 'lostpointercapture' ? new PointerEvent(type, init) : new MouseEvent(type, init);
      if (type.startsWith('gesture')) {
        const gesture = event as Event & { scale: number; rotation: number };
        Object.assign(forwarded, { scale: gesture.scale, rotation: gesture.rotation });
      }
      if (!frame.dispatchEvent(forwarded)) event.preventDefault();
    }, { passive: false, capture: true });
  }
}
