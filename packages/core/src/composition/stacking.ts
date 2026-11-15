import { createElement, useLayoutEffect, useRef, type ReactNode } from 'react';

/** Keep authored layout/transform ancestry. Only change painting order among
 * siblings; this deliberately cannot lift content out of an ancestor context. */
export function CompositionStackingBoundary({ order, children }: { order: number; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const saved: { element: HTMLElement | SVGElement; z: string; zp: string; position: string; pp: string }[] = [];
    const visit = (node: Element) => {
      if (!(node instanceof HTMLElement || node instanceof SVGElement)) return;
      if (getComputedStyle(node).display === 'contents') { Array.from(node.children).forEach(visit); return; }
      saved.push({ element: node, z: node.style.getPropertyValue('z-index'), zp: node.style.getPropertyPriority('z-index'), position: node.style.getPropertyValue('position'), pp: node.style.getPropertyPriority('position') });
      if (getComputedStyle(node).position === 'static') node.style.setProperty('position', 'relative');
      node.style.setProperty('z-index', String(order));
    };
    Array.from(root.current?.children ?? []).forEach(visit);
    return () => saved.forEach(({ element, z, zp, position, pp }) => {
      if (z) element.style.setProperty('z-index', z, zp); else element.style.removeProperty('z-index');
      if (position) element.style.setProperty('position', position, pp); else element.style.removeProperty('position');
    });
  });
  return createElement('div', { ref: root, 'data-mh-stacking': order, style: { display: 'contents' } }, children);
}
