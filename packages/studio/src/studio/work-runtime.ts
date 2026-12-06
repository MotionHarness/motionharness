import { createContext, useContext, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import type { Composition, CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from '@motionharness/core/composition';
import type { CompositionOperation } from '@motionharness/core/composition-commands';
import type { CompositionResources } from '@motionharness/core/composition-resources';
import type { CompositionAudio } from '@motionharness/core/composition-audio';
import type { BakeRequest, BakedSamples } from '@motionharness/core/composition-bake';
import type { BoundControlRequest, ComponentActionRequest, ComponentControlPort } from '@motionharness/core/composition-editor';
import type { CompositionFrameScope } from '@motionharness/core/composition-frames';
import type { CompositionSurface } from '@motionharness/core/composition-surface';
import { domWorkScene } from './work-scene-dom.js';

/**
 * The only way Studio reaches template (author) code: its module, the DOM it
 * renders and its functions. Two implementations exist: direct (same page,
 * local CLI) and isolated (sandboxed cross-origin iframes, MessagePort).
 * Every member states what the isolated implementation must do to satisfy it.
 */
export interface WorkRuntime {
  /** Isolation: informational only; Studio branches on `capabilities`, never on mode. */
  readonly mode: 'direct' | 'isolated';
  /** Isolation: fixed for the runtime's lifetime; Studio hides features whose flag is false. */
  readonly capabilities: WorkRuntimeCapabilities;
  /** Canvas viewport. Isolation: a sandboxed iframe; inputs go out by message and `ready`/`failed` arrive asynchronously. */
  readonly Viewport: ComponentType<WorkViewportProps>;
  /** Synchronous canvas scene queries. Isolation: answered from the mirror the runtime pushes after each displayed frame. */
  readonly scene: WorkScene;
  /** Offscreen thumbnail scene (saved appearance at time 0). Isolation: a hidden runtime iframe; `ready` is asynchronous. */
  readonly SnapshotScene: ComponentType<WorkSnapshotSceneProps>;
  /** Capture one layer from a mounted SnapshotScene. Isolation: rendered in the runtime and transferred as an ImageBitmap. */
  snapshot(root: HTMLElement, request: WorkSnapshotRequest): Promise<WorkSnapshot>;
  /** Author custom control slot (same contract as the core component-control factory). Isolation: returns an element hosting a control iframe; `port` calls cross by message and `renderField` is ignored in favour of the runtime's own BoundParameterField. */
  renderControl(schema: CompositionSchema, document: CompositionDocument, request: BoundControlRequest, port: WorkControlPort): ReactNode;
  /** Author action operations for browser hosts. Isolation: evaluated in the runtime; the page applies them through the edit kernel. */
  evaluateAction(schema: CompositionSchema, document: CompositionDocument, request: ComponentActionRequest): Promise<CompositionOperation[]>;
  /** Bake sampling of computed outputs for browser hosts. Isolation: sampled in the runtime and returned by message. */
  sampleOutputs(schema: CompositionSchema, document: CompositionDocument, request: BakeRequest): Promise<BakedSamples[]>;
  /** Authored audio mix (monitor, export audition). Isolation: rendered in the canvas runtime; `prepare`/`render` are already asynchronous. */
  createAudio(document: CompositionDocument, schema: CompositionSchema, resources: CompositionResources, options?: { solo?: ReadonlySet<string> }): CompositionAudio;
  /** Synchronous computed-output handle forwarded to core audio/marker helpers. Isolation: undefined unless `capabilities.computedAudio` (then a prefetched mirror). */
  readonly computed: AuthorComputed | undefined;
}

/** Feature switches. All true for the direct runtime. */
export interface WorkRuntimeCapabilities {
  /** Author controls share Studio's React tree, focus and popovers. Isolation: false (controls render in iframes). */
  readonly inlineControls: boolean;
  /** `computed` is available, so waveforms, fades and source-time markers honour computed audio parameters. */
  readonly computedAudio: boolean;
  /** Canvas handles and drag editing (needs `scene.style` / `scene.layout`). */
  readonly canvasEditing: boolean;
  /** Layer thumbnails through SnapshotScene/snapshot. */
  readonly snapshots: boolean;
  /** A second read-only viewport for export preview and its audio audition. */
  readonly exportPreview: boolean;
}

/** Opaque author handle. Studio may only pass it to core helpers; it never calls author functions itself. */
export type AuthorComputed = Composition<any>;

type SurfaceProps = ComponentProps<typeof CompositionSurface>;
/** Author-free frame input; the runtime owns the module. */
export type WorkFrame = Omit<SurfaceProps['frame'], 'composition'>;
export type WorkViewportProps = Omit<SurfaceProps, 'frame' | 'retainedDocuments'> & { frame: WorkFrame };

export type WorkControlPort = ComponentControlPort;

export type WorkSnapshot = HTMLCanvasElement | ImageBitmap;
export interface WorkSnapshotSceneProps {
  frame: WorkFrame & { frames: CompositionFrameScope };
  buildId: string;
  /** The scene finished its first complete frame. */
  ready(): void;
  failed(reason: unknown): void;
}
export interface WorkSnapshotRequest {
  instanceId: string;
  width: number;
  height: number;
  document: CompositionDocument;
  resources: CompositionResources;
  signal: AbortSignal;
}

/** Computed style fields the canvas tools read. */
export type WorkSceneStyle = Pick<CSSStyleDeclaration, 'transform' | 'rotate' | 'scale' | 'translate' | 'perspective' | 'zoom' | 'opacity' | 'visibility' | 'display'>;

/**
 * Canvas scene queries. Scene nodes are Elements: the direct scene returns the
 * real rendered elements, the isolated scene returns elements of a detached
 * mirror document that reproduces tagged nodes (`data-mh-*`, `canvas[data-mh-canvas]`,
 * `img`) with their tag, attributes and ancestry. Studio may read attributes,
 * `matches`, `closest` and `dataset` on them, but must read layout and style
 * only through this interface.
 */
export interface WorkScene {
  /** Elements matching `selector` under `root`, including visible viewports. Isolation: mirror query. */
  elements<T extends Element = HTMLElement>(root: ParentNode | null, selector: string): T[];
  /** Parent element, crossing into the viewport host. Isolation: mirror ancestry. */
  parent(element: Element): Element | null;
  /** Whether `node` is under `root`, including nodes inside viewports. Isolation: mirror ancestry. */
  contains(root: Element, node: Node): boolean;
  /** Bounding box in host client coordinates. Isolation: pushed per displayed frame. */
  bounds(element: Element): DOMRect;
  /** Painted stack at a host client point; `reveal` is made hit-testable during the query. Isolation: the hit chain attached to the last relayed pointer event at that point. */
  hits(document: Document, x: number, y: number, reveal?: readonly HTMLElement[]): Element[];
  /** Computed style. Isolation: pushed with the mirror. */
  style(element: Element): WorkSceneStyle;
  /** Border-box size, rounded offset size, and whether the element has layout boxes. Isolation: pushed with the mirror. */
  layout(element: Element): { width: number; height: number; offsetWidth: number; offsetHeight: number; rendered: boolean };
  /** Route a pointer to the scene so drags continue outside it. Isolation: captured on the overlay above the iframe. */
  pointerCapture(root: HTMLElement, pointer: number, capture: boolean): void;
  /** Studio-owned marker attributes such as `data-mh-selected`. Isolation: posted to the runtime, mirrored locally. */
  toggleAttribute(element: Element, name: string, force: boolean): void;
  /** Calls `listener` when observed scene geometry or buffers change. Isolation: called on each mirror push. */
  observe(root: Element, targets: readonly Element[], listener: () => void): () => void;
  /** Resolves when visible scene images are decoded. Isolation: asked of the runtime. */
  decoded(root: Element): Promise<void>;
}

const SceneContext = createContext<WorkScene>(domWorkScene);
/** Studio provides the active runtime's scene; standalone canvas components default to the same-document DOM scene. */
export const WorkSceneProvider = SceneContext.Provider;
export function useWorkScene(): WorkScene { return useContext(SceneContext); }
