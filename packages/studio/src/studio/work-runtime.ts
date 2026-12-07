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

export interface WorkRuntime {
  readonly mode: 'direct' | 'isolated';
  readonly capabilities: WorkRuntimeCapabilities;
  readonly Viewport: ComponentType<WorkViewportProps>;
  readonly scene: WorkScene;
  readonly SnapshotScene: ComponentType<WorkSnapshotSceneProps>;
  snapshot(root: HTMLElement, request: WorkSnapshotRequest): Promise<WorkSnapshot>;
  renderControl(schema: CompositionSchema, document: CompositionDocument, request: BoundControlRequest, port: WorkControlPort): ReactNode;
  evaluateAction(schema: CompositionSchema, document: CompositionDocument, request: ComponentActionRequest): Promise<CompositionOperation[]>;
  sampleOutputs(schema: CompositionSchema, document: CompositionDocument, request: BakeRequest): Promise<BakedSamples[]>;
  createAudio(document: CompositionDocument, schema: CompositionSchema, resources: CompositionResources, options?: { solo?: ReadonlySet<string> }): CompositionAudio;
  readonly computed: AuthorComputed | undefined;
}

export interface WorkRuntimeCapabilities {
  readonly inlineControls: boolean;
  readonly computedAudio: boolean;
  readonly canvasEditing: boolean;
  readonly snapshots: boolean;
  readonly exportPreview: boolean;
}

export type AuthorComputed = Composition<any>;

type SurfaceProps = ComponentProps<typeof CompositionSurface>;
export type WorkFrame = Omit<SurfaceProps['frame'], 'composition'>;
export type WorkViewportProps = Omit<SurfaceProps, 'frame' | 'retainedDocuments'> & { frame: WorkFrame };

export type WorkControlPort = ComponentControlPort;

export type WorkSnapshot = HTMLCanvasElement | ImageBitmap;
export interface WorkSnapshotSceneProps {
  frame: WorkFrame & { frames: CompositionFrameScope };
  buildId: string;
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

export type WorkSceneStyle = Pick<CSSStyleDeclaration, 'transform' | 'rotate' | 'scale' | 'translate' | 'perspective' | 'zoom' | 'opacity' | 'visibility' | 'display'>;

export interface WorkScene {
  elements<T extends Element = HTMLElement>(root: ParentNode | null, selector: string): T[];
  parent(element: Element): Element | null;
  contains(root: Element, node: Node): boolean;
  bounds(element: Element): DOMRect;
  hits(document: Document, x: number, y: number, reveal?: readonly HTMLElement[]): Element[];
  style(element: Element): WorkSceneStyle;
  layout(element: Element): { width: number; height: number; offsetWidth: number; offsetHeight: number; rendered: boolean };
  pointerCapture(root: HTMLElement, pointer: number, capture: boolean): void;
  toggleAttribute(element: Element, name: string, force: boolean): void;
  observe(root: Element, targets: readonly Element[], listener: () => void): () => void;
  decoded(root: Element): Promise<void>;
}

const SceneContext = createContext<WorkScene>(domWorkScene);
export const WorkSceneProvider = SceneContext.Provider;
export function useWorkScene(): WorkScene { return useContext(SceneContext); }
