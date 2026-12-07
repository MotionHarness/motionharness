import type { WorkScene } from './work-runtime.js';
import type { CompositionDocument } from '@motionharness/core/composition';
import type {MarkerLocation} from './ai-markers.js';

export const canvasOwnerSelector = '[data-mh-layer],[data-mh-owner],[data-mh-geometry]';
export const canvasSurfaceSelector = 'canvas[data-mh-canvas]';

export function canvasElementOwner(element: Element): string | undefined {
  return element.getAttribute('data-mh-layer') ?? element.getAttribute('data-mh-owner') ?? element.getAttribute('data-mh-geometry') ?? undefined;
}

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

export function canvasEditVisible(scene: WorkScene, element: Element, stage: HTMLElement): boolean {
  if (element.hasAttribute('data-mh-render-only')) return false;
  let node: Element | null = element;
  for (; node && node !== stage; node = scene.parent(node)) {
    if (node.matches('[data-mh-preview-buffer="hidden"],[hidden],[inert]')) return false;
    const style = scene.style(node);
    if (style.display === 'none'
      || ((node === element || node.localName === 'iframe') && style.visibility === 'hidden')
      || (node.matches(canvasOwnerSelector) && style.opacity === '0')) return false;
  }
  return node === stage;
}

export interface CanvasHit {
  element: Element;
  owner: string;
}

export function canvasHits(scene: WorkScene, stage: HTMLElement, point: {x:number;y:number}, target: EventTarget | null, rootInstanceId:string): CanvasHit[] {
  const rootSurface = (element: Element) =>
    element.matches(canvasSurfaceSelector) && canvasElementOwner(element) === rootInstanceId;
  const reveal = scene.elements<HTMLElement>(stage, `${canvasSurfaceSelector}[data-mh-owner]`)
    .filter(element => !rootSurface(element) && canvasEditVisible(scene, element, stage));
  const elements = typeof stage.ownerDocument.elementsFromPoint === 'function'
    ? scene.hits(stage.ownerDocument, point.x, point.y, reveal) : target instanceof Element ? [target] : [];
  return elements.flatMap(element => {
    const boundary = element.closest(canvasOwnerSelector);
    if (!boundary || !scene.contains(stage, boundary) || rootSurface(element)) return [];
    const owner = canvasElementOwner(boundary);
    return owner && canvasEditVisible(scene, element, stage) ? [{element, owner}] : [];
  });
}

export function canvasHitInstances(scene: WorkScene, stage: HTMLElement, point: {x:number;y:number}, target: EventTarget | null, document: CompositionDocument): string[] {
  const ids = new Set<string>();
  for (const {owner} of canvasHits(scene, stage, point, target, document.rootInstanceId))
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
