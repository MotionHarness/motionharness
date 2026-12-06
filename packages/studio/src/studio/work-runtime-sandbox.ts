/**
 * Runtime-side half of the isolated work runtime. Runs inside the sandboxed
 * template page: describes the rendered scene as a mirror and relays input to
 * Studio with the hit chain at the pointer.
 */
import { captureEvent, limits, mirroredAttribute, mirroredTag, mirrorStyleKeys, relayedEventTypes, type MirrorNode, type MirrorPayload, type RelayedEvent, type RelayedHits } from './work-runtime-protocol.js';

const hitTypes = new Set(['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click', 'dblclick', 'contextmenu', 'wheel']);
const revealSelector = 'canvas[data-mh-canvas][data-mh-owner]';
const unrendered = new Set(['head', 'script', 'style', 'link', 'meta', 'template', 'noscript']);

function tagged(element: Element): boolean {
  if (element.localName === 'img' || element.localName === 'canvas' || element.hasAttribute('hidden') || element.hasAttribute('inert')) return true;
  for (const name of element.getAttributeNames()) if (name.startsWith('data-mh-')) return true;
  return false;
}
/** Untagged ancestors still matter when they change what Studio reads through scene.style. */
function styled(style: CSSStyleDeclaration): boolean {
  const none = (value: string) => !value || value === 'none';
  return !none(style.transform) || !none(style.perspective) || !none(style.rotate) || !none(style.scale) || !none(style.translate)
    || !['', '1', 'normal'].includes(style.zoom || '') || !['', '1'].includes(style.opacity || '')
    || style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none';
}
function layout(element: Element, style: CSSStyleDeclaration): MirrorNode['layout'] {
  const html = element as HTMLElement;
  const box = (axis: 'width' | 'height') => {
    const base = Number.parseFloat(style[axis]);
    if (!Number.isFinite(base)) return axis === 'width' ? html.offsetWidth ?? 0 : html.offsetHeight ?? 0;
    if (style.boxSizing === 'border-box') return base;
    const sides = axis === 'width' ? ['left', 'right'] : ['top', 'bottom'];
    return base + sides.reduce((sum, side) => sum + (Number.parseFloat(style.getPropertyValue(`padding-${side}`)) || 0) + (Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0), 0);
  };
  return { width: box('width'), height: box('height'), offsetWidth: html.offsetWidth ?? 0, offsetHeight: html.offsetHeight ?? 0, rendered: element.getClientRects().length > 0 };
}

export interface SceneMirror {
  /** Describe the current DOM. Call after a frame is displayed. */
  build(): MirrorPayload;
  /** Nearest mirrored node for a real element (the document element when none). */
  nearest(element: Element): number;
  element(id: number): Element | undefined;
  /** Painted stacks at a runtime client point, without and with author canvases revealed. */
  hits(x: number, y: number): RelayedHits;
}

export function createSceneMirror(document: Document): SceneMirror {
  const ids = new WeakMap<Element, number>();
  let serial = 0, current = new Map<number, Element>();
  const idOf = (element: Element) => { let id = ids.get(element); if (id === undefined) { id = ++serial; ids.set(element, id); } return id; };
  const view = document.defaultView!;
  const describe = (element: Element, parent: number, style: CSSStyleDeclaration): MirrorNode => {
    const rect = element.getBoundingClientRect();
    const attributes: [string, string][] = [];
    for (const name of element.getAttributeNames()) {
      if (attributes.length >= limits.mirrorAttributes) break;
      if (mirroredAttribute(name)) attributes.push([name, (element.getAttribute(name) ?? '').slice(0, limits.attributeValue)]);
    }
    return {
      id: idOf(element), parent, tag: element === document.documentElement ? 'html' : element === document.body ? 'body' : mirroredTag(element.localName),
      attributes, rect: [rect.x, rect.y, rect.width, rect.height],
      style: Object.fromEntries(mirrorStyleKeys.map(key => [key, String((style as unknown as Record<string, unknown>)[key] ?? '')])) as MirrorNode['style'],
      layout: layout(element, style),
    };
  };
  const mirror: SceneMirror = {
    build() {
      const nodes: MirrorNode[] = [], next = new Map<number, Element>();
      const visit = (element: Element, parent: number) => {
        if (nodes.length >= limits.mirrorNodes || unrendered.has(element.localName)) return;
        const style = view.getComputedStyle(element);
        const root = element === document.documentElement || element === document.body;
        let id = parent;
        if (root || tagged(element) || styled(style)) {
          const node = describe(element, parent, style);
          nodes.push(node); next.set(node.id, element); id = node.id;
        }
        for (const child of element.children) visit(child, id);
      };
      if (document.documentElement) visit(document.documentElement, 0);
      current = next;
      return { nodes };
    },
    nearest(element) {
      for (let node: Element | null = element; node; node = node.parentElement) {
        const id = ids.get(node);
        if (id !== undefined && current.get(id) === node) return id;
      }
      return document.documentElement ? idOf(document.documentElement) : 0;
    },
    element: id => current.get(id),
    hits(x, y) {
      const chain = () => {
        const result: number[] = [];
        for (const element of document.elementsFromPoint?.(x, y) ?? []) {
          const id = mirror.nearest(element);
          if (id && result[result.length - 1] !== id) result.push(id);
          if (result.length >= limits.hitChain) break;
        }
        return result;
      };
      const plain = chain();
      const restored: { element: HTMLElement; value: string; priority: string }[] = [];
      try {
        for (const element of document.querySelectorAll<HTMLElement>(revealSelector)) {
          restored.push({ element, value: element.style.getPropertyValue('pointer-events'), priority: element.style.getPropertyPriority('pointer-events') });
          element.style.setProperty('pointer-events', 'auto', 'important');
        }
        return { plain, revealed: restored.length ? chain() : plain };
      } finally {
        for (const { element, value, priority } of restored) {
          if (value) element.style.setProperty('pointer-events', value, priority);
          else element.style.removeProperty('pointer-events');
        }
      }
    },
  };
  return mirror;
}

/**
 * Relay input to Studio, as the same-origin viewport host does. Author input
 * elements keep their events; everything else is forwarded in runtime client
 * coordinates with the hit chain at the pointer. Studio's default handling
 * cannot be awaited across the boundary, so browser defaults that Studio
 * always cancels on the canvas (context menu, zoom, scrolling) are cancelled here.
 */
export function relaySceneEvents(document: Document, mirror: SceneMirror, send: (event: RelayedEvent, hits?: RelayedHits) => void): () => void {
  const listeners = relayedEventTypes.map(type => {
    const listener = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.closest?.('input,textarea,select,[contenteditable="true"]')) {
        if (type.startsWith('gesture') || type === 'wheel' && ((event as WheelEvent).ctrlKey || (event as WheelEvent).metaKey)) event.preventDefault();
        return;
      }
      const relayed = captureEvent(event);
      const mouse = event as MouseEvent;
      const hits = hitTypes.has(type) && Number.isFinite(mouse.clientX) && Number.isFinite(mouse.clientY) ? mirror.hits(mouse.clientX, mouse.clientY) : undefined;
      if (type === 'contextmenu' || type === 'wheel' || type.startsWith('gesture')) event.preventDefault();
      send(relayed, hits);
    };
    document.addEventListener(type, listener, { passive: false, capture: true });
    return () => document.removeEventListener(type, listener, { capture: true });
  });
  return () => { for (const remove of listeners) remove(); };
}
