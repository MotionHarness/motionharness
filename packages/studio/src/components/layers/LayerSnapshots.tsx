import { Component, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { CompositionSchema } from '@motionharness/sdk';
import type { EffectInstance } from '@motionharness/sdk/effects';
import type { CompositionDocument } from '@motionharness/core/composition';
import { createCompositionFrameScope } from '@motionharness/core/composition-frames';
import type { CompositionResources } from '@motionharness/core/composition-resources';
import { useStudioScope } from '../../studio/scope.js';
import type { WorkRuntime, WorkSnapshot } from '../../studio/work-runtime.js';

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

type SnapshotInput = { runtime: WorkRuntime; schema: CompositionSchema; document: CompositionDocument; resources: CompositionResources; buildId?: string };
function createSnapshots(input: SnapshotInput) {
  const document = layerSnapshotDocument(input.document, input.schema);
  const frames = createCompositionFrameScope(), controller = new AbortController();
  const cache = new Map<string, Promise<WorkSnapshot>>(), images = new Set<WorkSnapshot>();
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
        if (!input.runtime.capabilities.snapshots) throw new Error('Layer snapshots are unavailable');
        const image = await input.runtime.snapshot(root, { instanceId, width: layerSnapshotWidth, height: layerSnapshotHeight, document, resources: input.resources, signal: controller.signal });
        images.add(image);
        return image;
      });
      cache.set(instanceId, work);
      queue = work.then(() => {}, () => {});
      return work;
    },
    dispose() {
      controller.abort(); rejectReady(controller.signal.reason);
      for (const image of images) { if ('close' in image) image.close(); else image.width = image.height = 0; }
      images.clear(); cache.clear();
      void frames.dispose().catch(() => {});
    },
  };
}
type Snapshots = ReturnType<typeof createSnapshots>;
const Context = createContext<{ load(instanceId: string): Promise<WorkSnapshot> } | null>(null);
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
  const root = useRef<HTMLDivElement>(null), { SnapshotScene: Scene } = snapshots.frame.runtime;
  return <div ref={root} style={{ width: snapshots.frame.document.settings.width, height: snapshots.frame.document.settings.height }}>
    <Scene frame={snapshots.frame} buildId={snapshots.frame.buildId!} ready={() => { if (root.current) snapshots.resolveReady(root.current); }} failed={snapshots.rejectReady} />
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
