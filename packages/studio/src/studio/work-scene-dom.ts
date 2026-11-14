import { viewportBounds, viewportContains, viewportElements, viewportHits, viewportParent, viewportPointerCapture } from '@motionharness/core/composition-surface';
import type { WorkScene } from './work-runtime.js';

/** Direct scene: the real same-origin viewport DOM. */
export const domWorkScene: WorkScene = {
  elements: viewportElements,
  parent: viewportParent,
  contains: viewportContains,
  bounds: viewportBounds,
  hits(document, x, y, reveal = []) {
    const restored: { element: HTMLElement; value: string; priority: string }[] = [];
    try {
      for (const element of reveal) {
        restored.push({ element, value: element.style.getPropertyValue('pointer-events'), priority: element.style.getPropertyPriority('pointer-events') });
        element.style.setProperty('pointer-events', 'auto', 'important');
      }
      return viewportHits(document, x, y);
    } finally {
      for (const { element, value, priority } of restored) {
        if (value) element.style.setProperty('pointer-events', value, priority);
        else element.style.removeProperty('pointer-events');
      }
    }
  },
  style: element => getComputedStyle(element),
  layout(element) {
    const html = element as HTMLElement, style = getComputedStyle(element);
    // offsetWidth rounds fractional CSS sizes; use the border box for accurate anchor compensation.
    const box = (axis: 'width' | 'height') => {
      const base = Number.parseFloat(style[axis]); if (!Number.isFinite(base)) return axis === 'width' ? html.offsetWidth : html.offsetHeight;
      if (style.boxSizing === 'border-box') return base;
      const sides = axis === 'width' ? ['Left', 'Right'] : ['Top', 'Bottom'];
      return base + sides.reduce((sum, side) => sum + (Number.parseFloat(style.getPropertyValue(`padding-${side.toLowerCase()}`)) || 0) + (Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) || 0), 0);
    };
    return { width: box('width'), height: box('height'), offsetWidth: html.offsetWidth, offsetHeight: html.offsetHeight, rendered: element.getClientRects().length > 0 };
  },
  pointerCapture: viewportPointerCapture,
  toggleAttribute: (element, name, force) => { element.toggleAttribute(name, force); },
  observe(root, targets, listener) {
    if (typeof ResizeObserver === 'undefined') return () => {};
    const observer = new ResizeObserver(listener);
    observer.observe(root);
    for (const element of targets) observer.observe(element);
    const swaps = new MutationObserver(listener), options = { subtree: true, attributes: true, attributeFilter: ['data-mh-preview-buffer', 'data-mh-render-only'], childList: true };
    swaps.observe(root, options);
    for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe[data-mh-composition-viewport]')) if (frame.contentDocument) swaps.observe(frame.contentDocument, options);
    return () => { observer.disconnect(); swaps.disconnect(); };
  },
  async decoded(root) {
    await Promise.all(viewportElements<HTMLImageElement>(root, 'img').filter(image => !image.closest('[data-mh-preview-buffer="hidden"]')).map(image => image.decode()));
  },
};
