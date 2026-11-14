import { viewportElements, viewportContains, viewportHits, viewportParent } from '@motionharness/core/composition-surface';
import type { CompositionDocument } from '@motionharness/core/composition';
import type {MarkerLocation} from './ai-markers.js';

export const canvasOwnerSelector = '[data-mh-layer],[data-mh-owner],[data-mh-geometry]';
export const canvasSurfaceSelector = 'canvas[data-mh-canvas]';

export function canvasElementOwner(element: Element): string | undefined {
  return element.getAttribute('data-mh-layer') ?? element.getAttribute('data-mh-owner') ?? element.getAttribute('data-mh-geometry') ?? undefined;
}

/** DOM containment (including a portal host) must not transfer editing ownership. */
export function canvasTransformTarget(element: Element, owner: string, stage: HTMLElement): HTMLElement | undefined {
  let target: HTMLElement | undefined;
  for (let node: Element | null = element; node && node !== stage; node = node.parentElement) {
    const candidateOwner = canvasElementOwner(node);
    if (candidateOwner !== undefined && candidateOwner !== owner) break;
    if (node.hasAttribute('data-mh-readonly')) return;
    if (!target && node.matches('[data-mh-layer][data-mh-parameter], [data-mh-geometry-editable="true"][data-mh-parameter]')) target = node as HTMLElement;
  }
  return target;
}

/** A render-only surface has pixels but no editing outline or hit region.
 * An unowned transparent wrapper can still retain editable compositor inputs. */
export function canvasEditVisible(element: Element, stage: HTMLElement): boolean {
  if (element.hasAttribute('data-mh-render-only')) return false;
  let node: Element | null = element;
  for (; node && node !== stage; node = viewportParent(node)) {
    if (node.matches('[data-mh-preview-buffer="hidden"],[hidden],[inert]')) return false;
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (style?.display === 'none'
      || ((node === element || node.matches('iframe[data-mh-composition-viewport]')) && style?.visibility === 'hidden')
      || (node.matches(canvasOwnerSelector) && style?.opacity === '0')) return false;
  }
  return node === stage;
}

export interface CanvasHit {
  element: Element;
  owner: string;
}

/** Pick eligible instance surfaces even across portals or authored pointer-events.
 * Browser hit testing still owns clipping and CSS 3D order. */
export function canvasHits(stage: HTMLElement, point: {x:number;y:number}, target: EventTarget | null, rootInstanceId:string): CanvasHit[] {
  const restored: {element: HTMLElement; value: string; priority: string}[] = [];
  const rootSurface = (element: Element) =>
    element.matches(canvasSurfaceSelector) && canvasElementOwner(element) === rootInstanceId;
  try {
    for (const element of viewportElements<HTMLCanvasElement>(stage, `${canvasSurfaceSelector}[data-mh-owner]`)) {
      // A scene-wide compositor must leave picking to its retained Layers.
      if (rootSurface(element) || !canvasEditVisible(element, stage)) continue;
      restored.push({element, value:element.style.getPropertyValue('pointer-events'), priority:element.style.getPropertyPriority('pointer-events')});
      element.style.setProperty('pointer-events', 'auto', 'important');
    }
    const elements = typeof stage.ownerDocument.elementsFromPoint === 'function'
      ? viewportHits(stage.ownerDocument, point.x, point.y) : target instanceof Element ? [target] : [];
    return elements.flatMap(element => {
      const boundary = element.closest(canvasOwnerSelector);
      if (!boundary || !viewportContains(stage, boundary) || rootSurface(element)) return [];
      const owner = canvasElementOwner(boundary);
      return owner && canvasEditVisible(element, stage) ? [{element, owner}] : [];
    });
  } finally {
    for (const {element,value,priority} of restored) {
      if (value) element.style.setProperty('pointer-events',value,priority);
      else element.style.removeProperty('pointer-events');
    }
  }
}

/** Use the browser's painted stack, excluding the preview's preparing buffer. */
export function canvasHitInstances(stage: HTMLElement, point: {x:number;y:number}, target: EventTarget | null, document: CompositionDocument): string[] {
  const ids = new Set<string>();
  for (const {owner} of canvasHits(stage, point, target, document.rootInstanceId))
    if (document.instances[owner]) ids.add(owner);
  return [...ids];
}

export interface CanvasMenuTarget {
  x: number;
  y: number;
  hits: readonly string[];
  selection: readonly string[];
  marker?:MarkerLocation;
}
