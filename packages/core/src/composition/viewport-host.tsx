import { useLayoutEffect, useRef, type ComponentProps } from 'react';
import type { AssetReference } from '@motionharness/sdk';
import type { CompositionSurface, DisplayedFrame } from './surface.js';
import { relayViewportEvents } from './viewport-dom.js';
import { getMetricSession, type MetricSession } from '../performance.js';
declare const __MH_PERF__: boolean;

export interface CompositionViewportSource {
  entry: string;
  styles: readonly string[];
  imports: Record<string, string>;
  assets: readonly AssetReference[];
  assetUrl(reference: AssetReference): string;
}
export type SurfaceProps = ComponentProps<typeof CompositionSurface>;
export interface CompositionViewportProps {
  frame: Pick<SurfaceProps['frame'], 'document' | 'schema' | 'time' | 'frames' | 'nativeVideoPlaying'>;
  source: CompositionViewportSource;
  generation: string;
  buildId: string;
  draft: boolean;
  requestId?: number;
  target?: { width: number; height: number };
  /** Preview drawing density; logical viewport and editing coordinates stay unchanged. Explicit output targets take precedence. */
  drawingPixelRatio?: number;
  transparent?: boolean;
  doubleBuffered?: boolean;
  /** Relay author-viewport input to editing tools. Read-only hosts opt out. */
  interactive?: boolean;
  ready(receipt: DisplayedFrame): void;
  failed(message: string): void;
  preparing?(): void;
}
export interface ViewportFrameInput {
  document: SurfaceProps['frame']['document'];
  schema: SurfaceProps['frame']['schema'];
  time: number;
  generation: string;
  buildId: string;
  draft: boolean;
  requestId?: number;
  pixelRatio: number;
  transparent?: boolean;
  doubleBuffered?: boolean;
  nativeVideoPlaying?: boolean;
  source: Pick<CompositionViewportSource, 'assets' | 'assetUrl'>;
}
export interface ViewportFrameBridge {
  metrics?(read: () => MetricSession | undefined): void;
  update(input: ViewportFrameInput): void;
  dispose(): Promise<void>;
  snapshot?(instanceId: string, width: number, height: number): Promise<HTMLCanvasElement>;
}
export interface ViewportWindow extends Window {
  __mhFrameBridge?: ViewportFrameBridge;
  __mhFrameConnect?(bridge: ViewportFrameBridge): void;
  __mhFrameReady?(receipt: DisplayedFrame): void;
  __mhFrameFailed?(message: string): void;
}

/** The browsing context owns authored CSS and JavaScript viewport semantics.
 * Output density is passed separately; resizing the Studio never resizes it. */
export function CompositionViewport(props: CompositionViewportProps) {
  if (props.target && ![props.target.width, props.target.height].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Render target dimensions must be positive integers');
  if (props.drawingPixelRatio !== undefined && (!Number.isFinite(props.drawingPixelRatio) || props.drawingPixelRatio <= 0)) throw new Error('Drawing pixel ratio must be positive');
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props); latest.current = props;
  type Entry = { key: string; element: HTMLIFrameElement; bridge?: ViewportFrameBridge; disposed: boolean; timer: ReturnType<typeof setTimeout>; readonly width: number; readonly height: number; input?: ViewportFrameInput };
  const entries = useRef<{ visible?: Entry; candidate?: Entry }>({});
  const release = (entry?: Entry) => {
    if (!entry || entry.disposed) return;
    entry.disposed = true; clearTimeout(entry.timer);
    const disposal = entry.bridge?.dispose();
    entry.element.remove();
    if (disposal) { if (latest.current.frame.frames) latest.current.frame.frames.cleanup(disposal); else void disposal.catch(() => {}); }
  };
  const update = (entry: Entry) => {
    const current = latest.current, logical = current.frame.document.settings;
    const ratio = current.target ? Math.max(current.target.width / logical.width, current.target.height / logical.height) : current.drawingPixelRatio ?? 1;
    if (!entry.bridge) return;
    const input = { document: current.frame.document, schema: current.frame.schema, time: current.frame.time, generation: current.generation,
      buildId: current.buildId, draft: current.draft, requestId: current.requestId, pixelRatio: ratio, transparent: current.transparent, doubleBuffered:current.doubleBuffered===true, nativeVideoPlaying: current.frame.nativeVideoPlaying, source: current.source };
    if (entry.input && (Object.keys(input) as (keyof ViewportFrameInput)[]).every(key => Object.is(input[key], entry.input![key]))) return;
    entry.input = input; entry.bridge.update(input);
  };
  useLayoutEffect(() => {
    const current = latest.current, logical = current.frame.document.settings;
    const displayRatio = (window.devicePixelRatio || 1) * (window.visualViewport?.scale || 1);
    const key = JSON.stringify([current.source.entry, current.buildId, current.generation, logical.width, logical.height, current.target?.width, current.target?.height, displayRatio,current.doubleBuffered===true,current.interactive!==false]);
    let entry = entries.current.candidate ?? entries.current.visible;
    if (entry?.key !== key) {
      release(entries.current.candidate);release(entries.current.visible);
      entries.current = {};
      current.preparing?.();
      const width = current.target ? current.target.width / displayRatio : logical.width;
      const height = current.target ? current.target.height / displayRatio : logical.height;
      const element = host.current!.ownerDocument.createElement('iframe');
      element.dataset.mhCompositionViewport = ''; element.title = 'Composition';
      Object.assign(element.style, { position: 'absolute', left: '0', top: '0', border: '0', width: `${logical.width}px`, height: `${logical.height}px`, transform: `scale(${width / logical.width}, ${height / logical.height})`, transformOrigin: '0 0', opacity: '0' });
      entry = { key, element, disposed: false, width, height, timer: setTimeout(() => latest.current.failed('Composition viewport did not load'), 20000) };
      host.current!.style.width = `${width}px`; host.current!.style.height = `${height}px`;
      const candidate = entry;
      entries.current.candidate = candidate;
      host.current!.append(element);
      const window = element.contentWindow as ViewportWindow;
      const document = element.contentDocument!;
      document.open(); document.write('<!doctype html><html><head></head><body style="margin:0;overflow:hidden"><div id="root"></div></body></html>'); document.close();
      if (current.interactive !== false) relayViewportEvents(element);
      else { element.inert = true; element.style.pointerEvents = 'none'; }
      window.__mhFrameConnect = bridge => {
        if (candidate.disposed) { void bridge.dispose(); return; }
        candidate.bridge = bridge; window.__mhFrameBridge = bridge;
        if (typeof __MH_PERF__ !== 'undefined' && __MH_PERF__) bridge.metrics?.(getMetricSession);
        update(candidate);
      };
      window.__mhFrameFailed = message => { if (!candidate.disposed) { clearTimeout(candidate.timer); latest.current.failed(message); } };
      window.__mhFrameReady = receipt => {
        if (candidate.disposed) return;
        clearTimeout(candidate.timer);
        if (entries.current.visible !== candidate) {
          release(entries.current.visible); entries.current.visible = candidate; entries.current.candidate = undefined;
          element.style.opacity = '1';
        }
        host.current!.style.width = `${candidate.width}px`; host.current!.style.height = `${candidate.height}px`;
        latest.current.ready(receipt);
      };
      const importMap = document.createElement('script'); importMap.type = 'importmap'; importMap.textContent = JSON.stringify({ imports: current.source.imports }); document.head.append(importMap);
      const script = document.createElement('script'); script.type = 'module'; script.src = current.source.entry;
      script.onerror = () => window.__mhFrameFailed?.('Composition viewport module failed to load');
      window.addEventListener('error', event => window.__mhFrameFailed?.(event.message));
      window.addEventListener('unhandledrejection', event => window.__mhFrameFailed?.(String(event.reason)));
      void Promise.all(current.source.styles.map(href => new Promise<void>((resolve, reject) => {
        const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = href;
        link.onload = () => resolve(); link.onerror = () => reject(new Error('Composition viewport styles failed to load')); document.head.append(link);
      }))).then(() => { if (!candidate.disposed) document.head.append(script); }, error => { if (!candidate.disposed) window.__mhFrameFailed?.(String(error)); });
    }
    update(entry);
  });
  useLayoutEffect(() => () => { release(entries.current.candidate); release(entries.current.visible); entries.current = {}; }, []);
  return <div ref={host} data-mh-viewport-host style={{ position: 'relative', isolation: 'isolate' }} />;
}
