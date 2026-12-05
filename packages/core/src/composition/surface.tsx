import { randomUuid } from '../browser-crypto.js';
import { beginMetric, endMetric, recordPreviewMetric } from "../performance.js";
declare const __MH_PERF__: boolean;
import { Component, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ComponentProps } from "react";
import { createCompositionFrameScope } from "./frames.js";
import { CompositionView } from "./runtime.js";
import { animationDocument } from './animation-document.js';
import { MhRenderResolutionProvider } from '../graphics/resolution.js';
import { prepareSurfaceFrame } from './surface-ready.js';

export interface DisplayedFrame {
  buildId: string;
  generation: string;
  revision: number;
  time: number;
  draft: boolean;
  requestId?: number;
  nativeVideoPlaying?: boolean;
}
type Frame = ComponentProps<typeof CompositionView>;
class FrameBoundary extends Component<
  {
    version: string;
    fallback: ReactNode;
    failed(error: Error): void;
    children: ReactNode;
  },
  { version: string; failed: boolean }
> {
  state = { version: this.props.version, failed: false };
  static getDerivedStateFromProps(
    props: { version: string },
    state: { version: string },
  ) {
    return props.version !== state.version
      ? { version: props.version, failed: false }
      : null;
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.failed(error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
function ReadyFrame({
  frame,
  ready,
  failed,
  element,
}: {
  frame: Frame;
  ready(): void;
  failed(message: string): void;
  element(): HTMLElement;
}) {
  useLayoutEffect(() => {
    const controller = new AbortController();
    const metric = typeof __MH_PERF__ !== "undefined" && __MH_PERF__ ? beginMetric() : undefined;
    let settled = false;
    if (typeof __MH_PERF__ !== "undefined" && __MH_PERF__) recordPreviewMetric("commits", frame.document, frame.time);
    void (
      prepareSurfaceFrame(frame.frames, element, controller.signal)
    )
      .then(() => {
        if (!controller.signal.aborted) {
          settled = true;
          if (typeof __MH_PERF__ !== "undefined" && __MH_PERF__) { endMetric(metric, "preview.ready-wait"); }
          ready();
        }
      })
      .catch((error) => {
        settled = true;
        if (!controller.signal.aborted && typeof __MH_PERF__ !== "undefined" && __MH_PERF__) endMetric(metric, "preview.failed-wait");
        if (!controller.signal.aborted)
          failed(`Frame preparation failed: ${String(error)}`);
      });
    return () => {
      if (!settled && typeof __MH_PERF__ !== "undefined" && __MH_PERF__) endMetric(metric, "preview.cancelled-wait");
      controller.abort();
    };
  }, [frame]);
  return <CompositionView {...frame} />;
}
interface CompositionSurfaceProps {
  frame: Frame;
  generation: string;
  buildId: string;
  draft: boolean;
  failed(message: string): void;
  ready(frame: DisplayedFrame): void;
  preparing?(): void;
  /** Identifies an explicit request, including repeated requests for the same time. */
  requestId?: number;
  /** Used by the logical viewport host. Presentation scaling stays outside. */
  drawingPixelRatio?: number;
  transparent?: boolean;
  /** Optional preview isolation; a single visible scene is the default. */
  doubleBuffered?: boolean;
  /** Host resource ownership includes every mounted scene. */
  retainedDocuments?(documents: Frame['document'][]): void;
}
export function CompositionSurface(props: CompositionSurfaceProps) {
  return <PreviewSurface key={props.doubleBuffered===true?'double':'single'} {...props}/>;
}
function PreviewSurface({
  frame,
  generation,
  buildId,
  draft,
  failed,
  ready,
  requestId,
  drawingPixelRatio,
  retainedDocuments,
  transparent = false,
  doubleBuffered = false,
}: CompositionSurfaceProps) {
  const logical = frame.document.settings;
  const pixelRatio = drawingPixelRatio ?? 1;
  if (!Number.isFinite(pixelRatio) || pixelRatio <= 0) throw new Error('Drawing pixel ratio must be positive');
  // The optional second scene owns a separate work barrier and GPU device.
  const [backScope] = useState(()=>doubleBuffered?createCompositionFrameScope():undefined);
  const elements = useRef<(HTMLDivElement | null)[]>([]);
  const lifetime = useRef<object | null>(null);
  useLayoutEffect(() => {
    if(!backScope)return;
    const token = {}; lifetime.current = token;
    return () => queueMicrotask(() => {
      // A StrictMode effect replay reuses the scope rather than disposing it.
      if (lifetime.current !== token) return;
      const work = backScope.dispose();
      if (frame.frames) frame.frames.cleanup(work);
      else void work.catch(() => {});
    });
  }, [backScope, frame.frames]);
  const drawingDocument=animationDocument(frame.document,frame.schema);
  const content = useMemo(() => ({}), [frame.composition, frame.schema, drawingDocument, frame.resources, frame.frames, buildId, generation, draft, pixelRatio, frame.nativeVideoPlaying]);
  const request = useMemo(() => ({
    frame, content,
    plan: { width: logical?.width, height: logical?.height, pixelRatio },
    receipt: { buildId, generation, revision: frame.document.revision, time: frame.time, draft, requestId, ...(frame.nativeVideoPlaying ? {nativeVideoPlaying:true} : {}) },
    version: randomUuid(),
  }), [content, frame.time, frame.document.revision, requestId]);
  type Candidate = { request: typeof request; frame: Frame };
  type Buffers = { request: typeof request; visible: number | null; preparing: number | null; failure?: typeof request; slots: [Candidate | undefined, Candidate | undefined] };
  const candidate = (input: typeof request, index: number): Candidate => ({
    request: input, frame: { ...input.frame, frames: index === 0 ? input.frame.frames : backScope! },
  });
  const [buffers, setBuffers] = useState<Buffers>(() => ({ request, visible: null, preparing: 0, slots: [candidate(request, 0), undefined] }));
  if (buffers.request !== request) {
    const displayed=buffers.visible===null?undefined:buffers.slots[buffers.visible];
    const active = buffers.preparing === null ? undefined : buffers.slots[buffers.preparing];
    if(buffers.preparing===null&&displayed?.request!==buffers.failure&&displayed?.request.content===content&&displayed.frame.time===frame.time){
      // A marker edit changes the receipt, not the pixels. Keep the completed
      // buffer and acknowledge the current saved revision without redrawing it.
      const slots:Buffers['slots']=[...buffers.slots];slots[buffers.visible!]={...displayed,request};
      setBuffers({...buffers,request,slots,failure:undefined});
    } else if (active?.request.content === content) {
      // Time-only scrubs replace one pending target, not the active render.
      setBuffers({ ...buffers, request });
    } else {
      const next = doubleBuffered && buffers.visible === 0 ? 1 : 0;
      const slots: Buffers['slots'] = [...buffers.slots]; slots[next] = candidate(request, next);
      setBuffers({ ...buffers, request, preparing: next, failure: undefined, slots });
    }
  }
  const latest = useRef(request); latest.current = request;
  const callbacks = useRef({ ready, failed, retainedDocuments }); callbacks.current = { ready, failed, retainedDocuments };
  useLayoutEffect(() => {
    callbacks.current.retainedDocuments?.(buffers.slots.flatMap(slot => slot ? [slot.frame.document] : []));
  }, [buffers.slots]);
  // A single visible slot can mutate during preparation. It must not publish a
  // successful receipt until its work barrier completes.
  const visible = buffers.visible === null ? undefined : buffers.slots[buffers.visible];
  const presented = buffers.preparing === buffers.visible || visible?.request === buffers.failure ? undefined : visible;
  // Publish completed work after React commits, before advancing the clock.
  useLayoutEffect(() => {
    if (!presented) return;
    if (typeof __MH_PERF__ !== "undefined" && __MH_PERF__)
      recordPreviewMetric("ready", presented.frame.document, presented.frame.time);
    callbacks.current.ready(presented.request.receipt);
  }, [presented]);
  useLayoutEffect(() => {
    if (buffers.preparing !== null || buffers.request === presented?.request || buffers.failure === buffers.request) return;
    const next = doubleBuffered && buffers.visible === 0 ? 1 : 0;
    setBuffers(current => {
      if (current !== buffers) return current;
      const slots: Buffers['slots'] = [...current.slots]; slots[next] = candidate(current.request, next);
      return { ...current, preparing: next, failure: undefined, slots };
    });
  }, [buffers, presented]);
  const failedCandidate = (slot: Candidate, index: number, message: string) => {
    if (latest.current === slot.request) callbacks.current.failed(message);
    setBuffers(current => current.slots[index] === slot && current.preparing === index
      ? { ...current, preparing: null, failure: slot.request } : current);
  };
  const order = buffers.visible === 1 ? [1, 0] : [0, 1];
  const plan = (presented?.request ?? request).plan;
  return <div data-mh-render-surface style={{ position: 'relative', isolation: 'isolate', width: plan.width, height: plan.height, background: transparent ? 'transparent' : '#101110' }}>
    {order.map(index => {
      const slot = buffers.slots[index]; if (!slot) return null;
      const visible = buffers.visible === index;
      const slotPlan = slot.request.plan;
      const size = slot.frame.document.settings;
      return <div key={index} data-mh-preview-buffer={visible ? 'visible' : 'hidden'} data-mh-presented-time={slot.frame.time}
        ref={element => { elements.current[index] = element; }}
        inert={!visible} aria-hidden={!visible}
        style={{ position: 'absolute', left: 0, top: 0, width: size?.width, height: size?.height, opacity: visible ? 1 : 0, pointerEvents: visible ? undefined : 'none' }}>
        <MhRenderResolutionProvider pixelRatio={slotPlan.pixelRatio}>
        <FrameBoundary version={slot.request.version} fallback={null} failed={error => {
          failedCandidate(slot, index, `Preview failed: ${error.message}`);
        }}>
          <ReadyFrame frame={slot.frame} element={() => elements.current[index]!} failed={message => {
            failedCandidate(slot, index, message);
          }} ready={() => {
            if (latest.current.content === slot.request.content)
              setBuffers(current => current.slots[index] === slot && current.preparing === index
                ? { ...current, visible: index, preparing: null, failure: undefined } : current);
          }} />
        </FrameBoundary>
        </MhRenderResolutionProvider>
      </div>;
    })}
  </div>;
}

export { animationDocument } from "./animation-document.js";
export { CompositionViewport, type CompositionViewportProps, type CompositionViewportSource, type ViewportFrameInput, type ViewportWindow } from './viewport-host.js';
export { viewportParent, viewportContains, viewportElements, viewportBounds, viewportHits, viewportPointerCapture } from './viewport-dom.js';
