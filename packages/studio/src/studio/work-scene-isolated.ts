import { domWorkScene } from './work-scene-dom.js';
import { mirroredAttribute, mirroredTag, type MirrorNode, type MirrorPayload, type RelayedHits } from './work-runtime-protocol.js';
import type { WorkScene, WorkSceneStyle } from './work-runtime.js';

/**
 * Local copy of the runtime's tagged scene in a detached, inert document.
 * Element identity is kept across pushes so Studio may hold on to nodes.
 */
export class SceneMirrorStore {
  readonly document: Document;
  private readonly elements = new Map<number, HTMLElement>();
  private readonly nodes = new WeakMap<Element, MirrorNode>();
  private readonly ids = new WeakMap<Element, number>();
  constructor(owner: Document) {
    this.document = owner.implementation.createHTMLDocument('');
    this.document.documentElement.remove();
  }
  get root(): HTMLElement | undefined { return (this.document.documentElement as HTMLElement | null) ?? undefined; }
  apply(payload: MirrorPayload) {
    const next = new Map<number, HTMLElement>();
    for (const node of payload.nodes) {
      const tag = node.parent === 0 ? 'html' : mirroredTag(node.tag);
      let element = this.elements.get(node.id);
      if (!element || element.localName !== tag) { element = this.document.createElement(tag); this.ids.set(element, node.id); }
      for (const name of element.getAttributeNames()) if (!node.attributes.some(([key]) => key === name)) element.removeAttribute(name);
      for (const [name, value] of node.attributes) if (mirroredAttribute(name) && element.getAttribute(name) !== value) element.setAttribute(name, value);
      this.nodes.set(element, node);
      next.set(node.id, element);
    }
    // Rebuild ancestry in payload order; parents precede children.
    for (const element of next.values()) element.replaceChildren();
    this.document.documentElement?.remove();
    for (const node of payload.nodes) {
      const element = next.get(node.id)!;
      if (node.parent === 0) { if (!this.document.documentElement) this.document.append(element); }
      else next.get(node.parent)?.append(element);
    }
    this.elements.clear();
    for (const [id, element] of next) this.elements.set(id, element);
  }
  clear() { this.document.documentElement?.remove(); this.elements.clear(); }
  element(id: number): HTMLElement | undefined { return this.elements.get(id); }
  node(element: Element): MirrorNode | undefined { return this.elements.get(this.ids.get(element) ?? -1) === element ? this.nodes.get(element) : undefined; }
  id(element: Element): number | undefined { return this.node(element) ? this.ids.get(element) : undefined; }
}

/** Studio's link to one runtime iframe as seen by scene queries. */
export interface SceneFrameLink {
  readonly iframe: HTMLIFrameElement;
  readonly store: SceneMirrorStore;
  /** The frame is the displayed buffer; candidates are not part of the scene. */
  visible: boolean;
  /** Last relayed hit chains in host client coordinates. */
  hits?: { x: number; y: number; chains: RelayedHits };
  /** Pointers pressed inside the frame and not yet released. */
  readonly pressed: Set<number>;
  capture(pointer: number, capture: boolean): void;
  toggle(id: number, name: string, force: boolean): void;
  decoded(): Promise<void>;
}

const frames = new WeakMap<HTMLIFrameElement, SceneFrameLink>();
const mirrors = new WeakMap<Document, SceneFrameLink>();
const listeners = new Set<(link: SceneFrameLink) => void>();
export const sceneFrameSelector = 'iframe[data-mh-work-runtime="viewport"]';

export function registerSceneFrame(link: SceneFrameLink): () => void {
  frames.set(link.iframe, link); mirrors.set(link.store.document, link);
  return () => { frames.delete(link.iframe); mirrors.delete(link.store.document); };
}
/** Call after a mirror push or a buffer swap. */
export function notifySceneFrame(link: SceneFrameLink) { for (const listener of [...listeners]) listener(link); }

function linkOf(element: Node): SceneFrameLink | undefined {
  return element.ownerDocument ? mirrors.get(element.ownerDocument) : element instanceof Document ? mirrors.get(element) : undefined;
}
function visibleLinks(root: ParentNode): SceneFrameLink[] {
  return [...root.querySelectorAll<HTMLIFrameElement>(sceneFrameSelector)].flatMap(iframe => {
    const link = frames.get(iframe);
    return link?.visible && link.store.root && !iframe.closest('[inert]') ? [link] : [];
  });
}
/** Host client transform of the frame's logical viewport, as for same-origin viewport frames. */
export function frameTransform(iframe: HTMLIFrameElement) {
  const bounds = iframe.getBoundingClientRect();
  return { x: bounds.x, y: bounds.y, sx: iframe.offsetWidth ? bounds.width / iframe.offsetWidth : 1, sy: iframe.offsetHeight ? bounds.height / iframe.offsetHeight : 1 };
}

export const isolatedWorkScene: WorkScene = {
  elements<T extends Element = HTMLElement>(root: ParentNode | null, selector: string): T[] {
    if (!root) return [];
    const result = [...root.querySelectorAll<T>(selector)];
    if (!linkOf(root as Node)) for (const link of visibleLinks(root)) result.push(...link.store.document.querySelectorAll<T>(selector));
    return result;
  },
  parent(element) {
    const link = linkOf(element);
    return element.parentElement ?? (link ? link.iframe : null);
  },
  contains(root, node) {
    if (root.contains(node)) return true;
    const link = linkOf(node);
    return Boolean(link && !linkOf(root) && root.contains(link.iframe));
  },
  bounds(element) {
    const link = linkOf(element), node = link?.store.node(element);
    if (!link || !node) return element.getBoundingClientRect();
    const transform = frameTransform(link.iframe), [x, y, width, height] = node.rect;
    return new DOMRect(transform.x + x * transform.sx, transform.y + y * transform.sy, width * transform.sx, height * transform.sy);
  },
  hits(document, x, y, reveal = []) {
    return (document.elementsFromPoint?.(x, y) ?? []).flatMap(element => {
      const link = element instanceof HTMLIFrameElement ? frames.get(element) : undefined;
      if (!link) return [element];
      const recorded = link.visible && link.hits && Math.abs(link.hits.x - x) < 1 && Math.abs(link.hits.y - y) < 1 ? link.hits.chains : undefined;
      if (!recorded) return [element];
      const chain = (reveal.length ? recorded.revealed : recorded.plain).flatMap(id => { const node = link.store.element(id); return node ? [node] : []; });
      return [...chain, element];
    });
  },
  style(element) {
    const node = linkOf(element)?.store.node(element);
    return node ? ({ ...node.style } as WorkSceneStyle) : getComputedStyle(element);
  },
  layout(element) {
    const node = linkOf(element)?.store.node(element);
    return node ? { ...node.layout } : domWorkScene.layout(element);
  },
  pointerCapture(root, pointer, capture) {
    const link = visibleLinks(root)[0];
    if (capture) {
      if (link?.pressed.has(pointer)) link.capture(pointer, true);
      else try { root.setPointerCapture(pointer); } catch { /* The pointer is no longer active. */ }
    } else {
      link?.capture(pointer, false);
      if (root.hasPointerCapture?.(pointer)) root.releasePointerCapture(pointer);
    }
  },
  toggleAttribute(element, name, force) {
    const link = linkOf(element), id = link?.store.id(element);
    element.toggleAttribute(name, force);
    if (link && id !== undefined && name === 'data-mh-selected') link.toggle(id, name, force);
  },
  observe(root, targets, listener) {
    const disposers: (() => void)[] = [];
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => listener());
      observer.observe(root);
      for (const element of targets) if (!linkOf(element)) observer.observe(element);
      disposers.push(() => observer.disconnect());
    }
    const swaps = new MutationObserver(() => listener());
    swaps.observe(root, { subtree: true, attributes: true, attributeFilter: ['data-mh-preview-buffer', 'data-mh-render-only'], childList: true });
    disposers.push(() => swaps.disconnect());
    const pushed = (link: SceneFrameLink) => { if (root.contains(link.iframe)) listener(); };
    listeners.add(pushed); disposers.push(() => listeners.delete(pushed));
    return () => { for (const dispose of disposers) dispose(); };
  },
  async decoded(root) {
    const images = [...root.querySelectorAll<HTMLImageElement>('img')].filter(image => !image.closest('[data-mh-preview-buffer="hidden"]'));
    await Promise.all([...images.map(image => image.decode()), ...visibleLinks(root).map(link => link.decoded())]);
  },
};
