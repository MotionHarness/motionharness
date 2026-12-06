import type { StandardState } from './viewport.js';
import type { StandardAudioTrack } from '@motionharness/sdk/standard';
import { previewProtocol, readPreviewReply, readStandardAudioDeclarations, standardStudioProtocol, validPreviewTarget, type PreviewReceipt, type PreviewTarget } from './preview-protocol.js';
import {beginMetric,endMetric,recordPreviewMetric,type MetricToken} from '../performance.js';
declare const __MH_PERF__: boolean;

export type { PreviewReceipt } from './preview-protocol.js';

export interface StandardPreviewCallbacks {
  presented(frame: PreviewReceipt): void;
  failed(error: Error): void;
}
export interface StandardPreviewOptions { doubleBuffered?: boolean; drawingPixelRatio?: number }
export type StandardPreview = ReturnType<typeof openPreview>;

/** The project host's read-only preview page, on a separate origin. */
export function createStandardPreview(container: HTMLElement, base: string, state: StandardState, callbacks: StandardPreviewCallbacks, options: StandardPreviewOptions & { previewOrigin?: string } = {}) {
  const url = new URL(base, location.href);
  if (options.previewOrigin) {
    const preview = new URL(options.previewOrigin);
    if (preview.protocol !== url.protocol || preview.hostname !== url.hostname || preview.port === url.port
      || preview.username || preview.password || preview.pathname !== '/' || preview.search || preview.hash) throw new Error('Invalid Standard preview origin');
    url.port = preview.port;
  } else {
    if (url.hostname !== '127.0.0.1') throw new Error('Standard preview requires a preview origin from the project host');
    url.hostname = 'localhost';
  }
  url.pathname = `${url.pathname}/preview/${encodeURIComponent(state.generation)}`;
  return openPreview(container, { url, sandboxed: false }, state, callbacks, options);
}

/**
 * A published template's runtime page in a sandboxed (opaque-origin) iframe.
 * The page reports its build and declared audio in its ready message; both are
 * validated before the channel is connected. Audio sources must stay under the
 * runtime's directory (`runtimeBase`).
 */
export function createSandboxedStandardPreview(container: HTMLElement, page: string, state: StandardState, callbacks: StandardPreviewCallbacks & {
  declared?(audio: readonly StandardAudioTrack[]): void;
}, options: StandardPreviewOptions & { runtimeBase: string }) {
  const url = new URL(page);
  if (!/^https?:$/.test(url.protocol)) throw new Error('Template runtime must be served over HTTP');
  return openPreview(container, { url, sandboxed: true, runtimeBase: options.runtimeBase, declared: callbacks.declared }, state, callbacks, options);
}

type Source = { url: URL; sandboxed: false } | { url: URL; sandboxed: true; runtimeBase: string; declared?(audio: readonly StandardAudioTrack[]): void };

/** A cross-site surface with one outstanding frame and one latest target.
 * Coalesce before transport: a busy child cannot merge undelivered messages. */
function openPreview(container: HTMLElement, source: Source, state: StandardState, callbacks: StandardPreviewCallbacks, options: StandardPreviewOptions) {
  if (options.drawingPixelRatio !== undefined && (!Number.isFinite(options.drawingPixelRatio) || options.drawingPixelRatio <= 0)) throw new Error('Drawing pixel ratio must be positive');
  const url = source.url;
  const element = document.createElement('iframe');
  element.title = 'MotionHarness preview';
  element.dataset.mhPreview = '';
  // Opaque origin: no storage, cookies, navigation of the Studio page, popups or forms.
  if (source.sandboxed) element.setAttribute('sandbox', 'allow-scripts');
  Object.assign(element.style, { width: `${state.document.settings.width}px`, height: `${state.document.settings.height}px`, border: '0', pointerEvents: 'none' });
  const channel = new MessageChannel();
  let disposed = false, unavailable = false, connected = false, id = 0, epoch = 0, lastSettled = -1;
  let target: PreviewReceipt | undefined, inFlight: PreviewReceipt | undefined;
  const captures = typeof __MH_PERF__ !== 'undefined' && __MH_PERF__ ? new Map<number,MetricToken>() : undefined;
  const finishCaptures = (stage:string,through=Infinity) => {
    if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__)for(const [request,token] of captures!){
      if(request<=through){endMetric(token,stage);captures!.delete(request);}
    }
  };
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const clearWatchdog = () => { clearTimeout(watchdog); watchdog = undefined; };
  // A failed channel is terminal. Studio owns replacement and scene teardown.
  const fail = (error: Error) => {
    if (disposed || unavailable) return;
    unavailable = true; clearTimeout(readyTimer); clearWatchdog();
    if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__)finishCaptures('preview.failed-wait');
    window.removeEventListener('message', ready);
    channel.port1.close(); channel.port2.close();
    callbacks.failed(error);
  };
  const arm = () => { watchdog ??= setTimeout(() => {
    watchdog = undefined;
    fail(new Error('The preview stopped responding'));
  }, 60000); };
  const sendTarget = () => {
    if (disposed || unavailable || !connected || inFlight || !target || target.id <= lastSettled) return;
    inFlight = target;
    channel.port1.postMessage({ type: 'target', target }); arm();
  };
  const readyTimer = setTimeout(() => { if (!connected) fail(new Error('Preview initialization timed out')); }, 30000);
  const connect = {
    generation: state.generation, revision: state.document.revision, styles: state.styles, doubleBuffered: options.doubleBuffered===true, drawingPixelRatio: options.drawingPixelRatio,
  };
  const ready = (event: MessageEvent) => {
    if (disposed || unavailable || connected || event.source !== element.contentWindow) return;
    if (!source.sandboxed) {
      if (event.origin !== url.origin || event.data?.protocol !== previewProtocol || event.data?.type !== 'ready') return;
      connected = true; clearTimeout(readyTimer); window.removeEventListener('message', ready);
      element.contentWindow!.postMessage({ protocol: previewProtocol, type: 'connect', ...connect }, url.origin, [channel.port2]);
      sendTarget();
      return;
    }
    // Sandboxed documents have an opaque origin, which messages report as "null".
    if (event.origin !== 'null' || event.data?.protocol !== standardStudioProtocol || event.data?.type !== 'ready') return;
    if (event.data.buildId !== state.buildId) { fail(new Error('The template runtime belongs to a different build')); return; }
    let audio: StandardAudioTrack[];
    try { audio = readStandardAudioDeclarations(event.data.audio, source.runtimeBase); }
    catch (error) { fail(error instanceof Error ? error : new Error(String(error))); return; }
    connected = true; clearTimeout(readyTimer); window.removeEventListener('message', ready);
    source.declared?.(audio);
    // An opaque origin cannot be named as a target; the window identity was checked above.
    element.contentWindow!.postMessage({ protocol: standardStudioProtocol, type: 'connect', ...connect }, '*', [channel.port2]);
    sendTarget();
  };
  channel.port1.onmessage = (event: MessageEvent<unknown>) => {
    if (disposed || unavailable) return;
    const reply = readPreviewReply(event.data);
    if (!reply) return;
    const frame = reply.frame;
    if (!inFlight || frame.buildId !== state.buildId || frame.generation !== state.generation
      || frame.id !== inFlight.id || frame.epoch !== inFlight.epoch
      || frame.revision !== inFlight.revision || frame.time !== inFlight.time || frame.nativeVideoPlaying !== inFlight.nativeVideoPlaying) return;
    // Obsolete work still owns the transport slot until it settles. Release it
    // before checking the current seek/revision, or the latest target can stall.
    inFlight = undefined;
    lastSettled = frame.id;
    clearWatchdog();
    if (target && frame.id < target.id) arm();
    if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__){
      finishCaptures('preview.cancelled-wait',frame.id-1);
      const token=captures!.get(frame.id);captures!.delete(frame.id);
      endMetric(token,frame.epoch!==epoch||frame.revision!==target?.revision||reply.type==='frame'&&!reply.presented?'preview.cancelled-wait':reply.type==='error'?'preview.failed-wait':'standard.frame-wait');
    }
    if (frame.epoch === epoch && frame.revision === target?.revision) {
      if (reply.type === 'frame' && reply.presented) {
        callbacks.presented(frame);
        if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__){recordPreviewMetric('commits',state.document,frame.time);recordPreviewMetric('ready',state.document,frame.time);}
      }
      if (reply.type === 'error') fail(new Error(reply.message));
    }
    sendTarget();
  };
  channel.port1.onmessageerror = () => fail(new Error('The preview connection failed'));
  window.addEventListener('message', ready);
  element.src = url.href;
  container.append(element);
  return {
    element,
    setTarget(value: Omit<PreviewTarget, 'id'>) {
      if (disposed || unavailable) return;
      if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__ && target && target !== inFlight){
        endMetric(captures!.get(target.id),'preview.cancelled-wait'); captures!.delete(target.id);
      }
      epoch = value.epoch;
      target = { ...value, id: ++id, buildId: state.buildId, generation: state.generation };
      if (!validPreviewTarget(target)) throw new Error('Invalid Standard preview target');
      if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__){const token=beginMetric();if(token)captures!.set(target.id,token);}
      if (connected) { arm(); sendTarget(); }
    },
    invalidate(value: number) {
      if (disposed || unavailable) return;
      epoch = value; target = undefined; clearWatchdog();
      if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__)finishCaptures('preview.cancelled-wait');
      if (connected) channel.port1.postMessage({ type: 'invalidate', epoch });
    },
    async dispose() {
      if (disposed) return; disposed = true;
      if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__)finishCaptures('preview.cancelled-wait');
      clearTimeout(readyTimer); clearWatchdog(); window.removeEventListener('message', ready);
      if (connected && !unavailable) channel.port1.postMessage({ type: 'dispose' });
      channel.port1.close(); channel.port2.close(); element.remove();
    },
  };
}
