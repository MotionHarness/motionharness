import { Component, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Composition, CompositionSchema } from '@motionharness/sdk';
import type { EffectInstance } from '@motionharness/sdk/effects';
import type { CompositionDocument } from '@motionharness/core/composition';
import { CompositionView } from '@motionharness/core/composition-runtime';
import { createCompositionFrameScope } from '@motionharness/core/composition-frames';
import type { CompositionResources } from '@motionharness/core/composition-resources';
import { useStudioScope } from '../../studio/scope.js';
import { captureCompositionSnapshot, CompositionViewport, type CompositionViewportSource, type ViewportWindow } from '@motionharness/core/composition-surface';

export const layerSnapshotWidth = 320, layerSnapshotHeight = 200;

/** A disposable material view: saved appearance, all layers present, no timeline animation. */
export function layerSnapshotDocument(document: CompositionDocument, schema: CompositionSchema): CompositionDocument {
  const snapshot = structuredClone(document);
  for (const instance of Object.values(snapshot.instances)) {
    instance.visible = true;
    instance.timing = { start: 0 };
    instance.tracks = {};
    for (const parameter of Object.keys(instance.drivers ?? {})) instance.drivers![parameter] = 'static';
    for (const [name, field] of Object.entries(schema.components[instance.componentId].parameters)) {
      if (field.kind === 'effects') for (const effect of instance.values[name] as EffectInstance[]) delete effect.tracks;
    }
  }
  return snapshot;
}

type SnapshotInput = { composition: Composition<any>; schema: CompositionSchema; document: CompositionDocument; resources: CompositionResources; source?: CompositionViewportSource; buildId?: string };
function createSnapshots(input: SnapshotInput) {
  const document = layerSnapshotDocument(input.document, input.schema);
  const frames = createCompositionFrameScope(), controller = new AbortController();
  const cache = new Map<string, Promise<HTMLCanvasElement>>(), images = new Set<HTMLCanvasElement>();
  let resolveReady!: (root: HTMLElement) => void, rejectReady!: (reason: unknown) => void;
  const ready = new Promise<HTMLElement>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  void ready.catch(() => {});
  let queue = Promise.resolve();
  return {
    frame: { ...input, document, frames, time: 0 },
    frames, signal: controller.signal, resolveReady, rejectReady,
    capture(instanceId: string) {
      const cached = cache.get(instanceId);
      if (cached) return cached;
      const work = queue.then(async () => {
        const root = await ready;
        controller.signal.throwIfAborted();
        if (input.source) {
          const frame = root.querySelector<HTMLIFrameElement>('iframe[data-mh-composition-viewport]');
          const bridge = (frame?.contentWindow as ViewportWindow | null)?.__mhFrameBridge;
          if (!bridge) throw new Error('Snapshot viewport unavailable');
          const image = await bridge.snapshot(instanceId, layerSnapshotWidth, layerSnapshotHeight);
          if (controller.signal.aborted) { image.width = image.height = 0; controller.signal.throwIfAborted(); }
          images.add(image); return image;
        }
        const scene = root.querySelector<HTMLElement>('[data-mh-scene]');
        if (!scene) throw new Error('No snapshot scene');
        const image = await captureCompositionSnapshot(scene, {
          instanceId, rootInstanceId: document.rootInstanceId, revision: document.revision, time: 0,
          width: layerSnapshotWidth, height: layerSnapshotHeight, signal: controller.signal, fontCss: input.resources.fontCss,
        });
        images.add(image);
        return image;
      });
      cache.set(instanceId, work);
      queue = work.then(() => {}, () => {});
      return work;
    },
    dispose() {
      controller.abort(); rejectReady(controller.signal.reason);
      for (const image of images) image.width = image.height = 0;
      images.clear(); cache.clear();
      void frames.dispose().catch(() => {});
    },
  };
}
type Snapshots = ReturnType<typeof createSnapshots>;
const Context = createContext<{ load(instanceId: string): Promise<HTMLCanvasElement> } | null>(null);
export function useLayerSnapshots() {
  const snapshots = useContext(Context);
  if (!snapshots) throw new Error('Layer snapshots require a provider');
  return snapshots;
}

class SnapshotBoundary extends Component<{ failed(reason: unknown): void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(reason: Error) { this.props.failed(reason); }
  render() { return this.state.failed ? null : this.props.children; }
}
function SnapshotScene({ snapshots }: { snapshots: Snapshots }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (snapshots.frame.source) return;
    const controller = new AbortController();
    void snapshots.frames.wait({ signal: controller.signal }).then(() => {
      if (!controller.signal.aborted && root.current) snapshots.resolveReady(root.current);
    }, reason => { if (!controller.signal.aborted) snapshots.rejectReady(reason); });
    return () => controller.abort();
  }, [snapshots]);
  return <div ref={root} style={{ width: snapshots.frame.document.settings.width, height: snapshots.frame.document.settings.height }}>
    {snapshots.frame.source ? <CompositionViewport frame={snapshots.frame} source={snapshots.frame.source}
      buildId={snapshots.frame.buildId!} generation={snapshots.frame.buildId!} draft={false}
      ready={() => { if (root.current) snapshots.resolveReady(root.current); }} failed={snapshots.rejectReady} /> : <CompositionView {...snapshots.frame} />}
  </div>;
}

/** Playback never enters this scope. A saved revision/source change invalidates its cache. */
export function LayerSnapshots({ version, children, ...input }: SnapshotInput & { version: string; children: ReactNode }) {
  const scope = useStudioScope();
  const [active, setActive] = useState(false), [portal, setPortal] = useState<HTMLDivElement | null>(null);
  // Polling supplies fresh objects at the same revision; only the saved identity invalidates snapshots.
  const snapshots = useMemo(() => createSnapshots(input), [version]);
  const value = useMemo(() => ({
    load(instanceId: string) { setActive(true); return snapshots.capture(instanceId); },
  }), [snapshots]);
  useLayoutEffect(() => {
    const parent = scope?.root.current ?? globalThis.document.body;
    const node = parent.ownerDocument.createElement('div');
    node.dataset.mhLayerSnapshots = ''; node.setAttribute('aria-hidden', 'true'); node.inert = true;
    Object.assign(node.style, { position: 'fixed', left: '-100000px', top: '0', pointerEvents: 'none', contain: 'layout style' });
    parent.append(node); setPortal(node);
    return () => node.remove();
  }, []);
  const activeSnapshots = useRef<Snapshots | null>(null);
  useEffect(() => {
    activeSnapshots.current = snapshots;
    return () => {
      activeSnapshots.current = null;
      queueMicrotask(() => { if (activeSnapshots.current !== snapshots) snapshots.dispose(); });
    };
  }, [snapshots]);
  return <Context.Provider value={value}>
    {children}
    {active && portal && createPortal(<SnapshotBoundary key={version} failed={snapshots.rejectReady}><SnapshotScene snapshots={snapshots}/></SnapshotBoundary>, portal)}
  </Context.Provider>;
}
