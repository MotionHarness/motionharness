import { viewportElements, viewportContains, viewportHits } from '@motionharness/core/composition-surface';
import type { CompositionDocument } from '@motionharness/core/composition';
import type {MarkerLocation} from './ai-markers.js';

const ownerSelector = '[data-mh-layer],[data-mh-owner],[data-mh-geometry]';

export function canvasElementOwner(element: Element): string | undefined {
  return element.getAttribute('data-mh-layer') ?? element.getAttribute('data-mh-owner') ?? element.getAttribute('data-mh-geometry') ?? undefined;
}

/** DOM containment (including a portal host) must not transfer editing ownership. */
export function canvasTransformTarget(element: Element, stage: HTMLElement): HTMLElement | undefined {
  const boundary = element.closest(ownerSelector);
  if (!boundary || !viewportContains(stage, element)) return;
  const owner = canvasElementOwner(boundary);
  if (!owner) return;
  let target: HTMLElement | undefined;
  for (let node: Element | null = element; node && node !== stage; node = node.parentElement) {
    const candidateOwner = canvasElementOwner(node);
    if (candidateOwner !== undefined && candidateOwner !== owner) break;
    if (node.hasAttribute('data-mh-readonly')) return;
    if (!target && node.matches('[data-mh-layer][data-mh-parameter], [data-mh-geometry-editable="true"][data-mh-parameter]')) target = node as HTMLElement;
  }
  return target;
}

/** A Layer's opacity controls its edit visibility. An unowned transparent
 * wrapper may retain DOM sources for a compositor, so it must not disable
 * those Layers' existing browser hit targets. */
export function canvasElementVisible(element: Element, stage: HTMLElement): boolean {
  if (!viewportContains(stage, element) || element.closest('[data-mh-preview-buffer="hidden"],[hidden],[inert]')) return false;
  const window = stage.ownerDocument.defaultView;
  if (!window || window.getComputedStyle(element).visibility === 'hidden') return false;
  for (let node: Element | null = element; node && node !== stage; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || (node.matches(ownerSelector) && style.opacity === '0')) return false;
  }
  return true;
}

/** Selection can include an instance's drawing surface even when its author
 * disables pointer events or moves it through a React portal. Browser hit
 * testing still owns clipping and CSS 3D order; restore styles synchronously. */
export function canvasHitElements(stage: HTMLElement, point: {x:number;y:number}, target: EventTarget | null, rootInstanceId:string): Element[] {
  const restored: {element: HTMLElement; value: string; priority: string}[] = [];
  try {
    for (const element of viewportElements<HTMLElement>(stage, 'canvas[data-mh-canvas][data-mh-owner]')) {
      // A scene-wide compositor must leave picking to its retained Layers.
      if(element.dataset.mhOwner===rootInstanceId)continue;
      if (!canvasElementVisible(element, stage)) continue;
      restored.push({element, value:element.style.getPropertyValue('pointer-events'), priority:element.style.getPropertyPriority('pointer-events')});
      element.style.setProperty('pointer-events', 'auto', 'important');
    }
    const elements = typeof stage.ownerDocument.elementsFromPoint === 'function' ? viewportHits(stage.ownerDocument, point.x, point.y) : (target instanceof Element ? [target] : []);
    return elements.filter(element=>!(element.matches('canvas[data-mh-canvas]')&&element.getAttribute('data-mh-owner')===rootInstanceId)&&canvasElementVisible(element,stage));
  } finally {
    for (const {element,value,priority} of restored) {
      if (value) element.style.setProperty('pointer-events',value,priority);
      else element.style.removeProperty('pointer-events');
    }
  }
}

/** Use the browser's painted stack, excluding the preview's preparing buffer. */
export function canvasHitInstances(stage: HTMLElement, point: {x:number;y:number}, target: EventTarget | null, document: CompositionDocument): string[] {
  const candidates = canvasHitElements(stage, point, target, document.rootInstanceId);
  const ids = new Set<string>();
  for (const candidate of candidates) {
    if (!viewportContains(stage, candidate) || candidate.closest('[data-mh-preview-buffer="hidden"],[hidden],[inert]')) continue;
    const element = candidate.closest<HTMLElement>(ownerSelector);
    if (!element || !viewportContains(stage, element)) continue;
    const id = canvasElementOwner(element);
    if (id && document.instances[id]) ids.add(id);
  }
  return [...ids];
}

export interface CanvasMenuTarget {
  x: number;
  y: number;
  hits: readonly string[];
  selection: readonly string[];
  marker?:MarkerLocation;
}
