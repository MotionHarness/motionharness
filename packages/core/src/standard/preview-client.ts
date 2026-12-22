import type { StandardState } from './viewport.js';
import type { StandardAudioTrack, StandardValues, Viewport3DPose } from '@motionharness/sdk/standard';
import { previewProtocol, previewReceipt, readPreviewReply, readStandardAudioDeclarations, standardStudioProtocol, validPreviewTarget, type PreviewReceipt, type PreviewTarget, type Viewport3DReceipt, type WirePreviewTarget } from './preview-protocol.js';
import { isValidStandardValues, snapshotStandardValues } from './values.js';
import {beginMetric,endMetric,recordPreviewMetric,type MetricToken} from '../performance.js';
declare const __MH_PERF__: boolean;

export type { PreviewReceipt, PreviewTarget, Viewport3DReceipt } from './preview-protocol.js';

export interface StandardPreviewCallbacks {
  presented(frame: PreviewReceipt): void;
  failed(error: Error): void;
}
export interface StandardPreviewOptions { doubleBuffered?: boolean; drawingPixelRatio?: number }
export type StandardPreview = ReturnType<typeof openPreview>;

export function createStandardPreview(container: HTMLElement, base: string, state: StandardState, callbacks: StandardPreviewCallbacks, options: StandardPreviewOptions & { previewOrigin?: string } = {}) {
  const baseUrl = new URL(base, location.href);
  let url: URL;
  if (options.previewOrigin) {
    const preview = new URL(options.previewOrigin);
    if (!/^https?:$/.test(preview.protocol) || preview.protocol !== baseUrl.protocol
      || preview.username || preview.password || preview.pathname !== '/' || preview.search || preview.hash) throw new Error('Invalid Standard preview origin');
    url = new URL(`${baseUrl.pathname}/preview/${encodeURIComponent(state.generation)}`, preview.origin);
  } else {
    if (baseUrl.hostname !== '127.0.0.1') throw new Error('Standard preview requires a preview origin from the project host');
    baseUrl.hostname = 'localhost';
    baseUrl.pathname = `${baseUrl.pathname}/preview/${encodeURIComponent(state.generation)}`;
    url = baseUrl;
  }
  return openPreview(container, { url, sandboxed: false }, state, callbacks, options);
}

export function createSandboxedStandardPreview(container: HTMLElement, page: string, state: StandardState, callbacks: StandardPreviewCallbacks & {
  declared?(audio: readonly StandardAudioTrack[]): void;
}, options: StandardPreviewOptions & { runtimeBase: string }) {
  const url = new URL(page);
  if (!/^https?:$/.test(url.protocol)) throw new Error('Template runtime must be served over HTTP');
  return openPreview(container, { url, sandboxed: true, runtimeBase: options.runtimeBase, declared: callbacks.declared }, state, callbacks, options);
}

type Source = { url: URL; sandboxed: false } | { url: URL; sandboxed: true; runtimeBase: string; declared?(audio: readonly StandardAudioTrack[]): void };

function openPreview(container: HTMLElement, source: Source, state: StandardState, callbacks: StandardPreviewCallbacks, options: StandardPreviewOptions) {
  if (options.drawingPixelRatio !== undefined && (!Number.isFinite(options.drawingPixelRatio) || options.drawingPixelRatio <= 0)) throw new Error('Drawing pixel ratio must be positive');
  const initialStateValues = state.document.values !== undefined ? snapshotStandardValues(state.document.values) : undefined;
  const url = source.url;
  const element = document.createElement('iframe');
  element.title = 'MotionHarness preview';
  element.dataset.mhPreview = '';
  if (source.sandboxed) element.setAttribute('sandbox', 'allow-scripts');
  Object.assign(element.style, { width: `${state.document.settings.width}px`, height: `${state.document.settings.height}px`, border: '0', pointerEvents: 'none' });
  const channel = new MessageChannel();
  let disposed = false, unavailable = false, connected = false, id = 0, epoch = 0, lastSettled = -1;
  let target: WirePreviewTarget | undefined, inFlight: WirePreviewTarget | undefined;
  let syncedValues: StandardValues | undefined, syncedRevision = -1;
  let lastInputValues: StandardValues | undefined = state.document.values;
  let lastInputRevision = state.document.revision;
  let lastInputSnapshot: StandardValues | undefined = initialStateValues;
  const captures = typeof __MH_PERF__ !== 'undefined' && __MH_PERF__ ? new Map<number,MetricToken>() : undefined;
  const finishCaptures = (stage:string,through=Infinity) => {
    if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__)for(const [request,token] of captures!){
      if(request<=through){endMetric(token,stage);captures!.delete(request);}
    }
  };
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const clearWatchdog = () => { clearTimeout(watchdog); watchdog = undefined; };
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
    const includeValues = target.values !== undefined
      && (target.values !== syncedValues || target.revision !== syncedRevision);
    const wireTarget: WirePreviewTarget = includeValues
      ? target
      : { ...previewReceipt(target), ...(target.view3dOverride !== undefined ? { view3dOverride: target.view3dOverride } : {}) };
    channel.port1.postMessage({ type: 'target', target: wireTarget }); arm();
  };
  const readyTimer = setTimeout(() => { if (!connected) fail(new Error('Preview initialization timed out')); }, 30000);
  const buildConnect = () => {
    const initialValues = target?.values ?? initialStateValues;
    const initialRevision = target?.values !== undefined ? target.revision : state.document.revision;
    syncedValues = initialValues;
    syncedRevision = initialRevision;
    return {
      generation: state.generation, revision: initialRevision, styles: state.styles,
      doubleBuffered: options.doubleBuffered === true, drawingPixelRatio: options.drawingPixelRatio,
      ...(initialValues !== undefined ? { values: initialValues } : {}),
    };
  };
  const ready = (event: MessageEvent) => {
    if (disposed || unavailable || connected || event.source !== element.contentWindow) return;
    if (!source.sandboxed) {
      if (event.origin !== url.origin || event.data?.protocol !== previewProtocol || event.data?.type !== 'ready') return;
      connected = true; clearTimeout(readyTimer); window.removeEventListener('message', ready);
      element.contentWindow!.postMessage({ protocol: previewProtocol, type: 'connect', ...buildConnect() }, url.origin, [channel.port2]);
      sendTarget();
      return;
    }
    if (event.origin !== 'null' || event.data?.protocol !== standardStudioProtocol || event.data?.type !== 'ready') return;
    if (event.data.buildId !== state.buildId) { fail(new Error('The template runtime belongs to a different build')); return; }
    let audio: StandardAudioTrack[];
    try { audio = readStandardAudioDeclarations(event.data.audio, source.runtimeBase); }
    catch (error) { fail(error instanceof Error ? error : new Error(String(error))); return; }
    connected = true; clearTimeout(readyTimer); window.removeEventListener('message', ready);
    source.declared?.(audio);
    element.contentWindow!.postMessage({ protocol: standardStudioProtocol, type: 'connect', ...buildConnect() }, '*', [channel.port2]);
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
    if (inFlight.values !== undefined) {
      syncedValues = inFlight.values;
      syncedRevision = inFlight.revision;
    }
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
      let nextValues: StandardValues | undefined;
      if (value.values !== undefined) {
        if (value.values === lastInputValues && value.revision === lastInputRevision) {
          nextValues = lastInputSnapshot;
        } else {
          if (!isValidStandardValues(value.values)) throw new Error('Invalid Standard preview target');
          nextValues = snapshotStandardValues(value.values);
          lastInputValues = value.values;
          lastInputRevision = value.revision;
          lastInputSnapshot = nextValues;
        }
      }
      const nextTarget: WirePreviewTarget = {
        id: id + 1,
        epoch: value.epoch,
        revision: value.revision,
        time: value.time,
        buildId: state.buildId,
        generation: state.generation,
        ...(value.nativeVideoPlaying !== undefined ? { nativeVideoPlaying: value.nativeVideoPlaying } : {}),
        ...(nextValues !== undefined ? { values: nextValues } : {}),
        ...(value.view3d !== undefined ? { view3dOverride: value.view3d } : {}),
      };
      if (!validPreviewTarget(nextTarget)) throw new Error('Invalid Standard preview target');
      if(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__ && target && target !== inFlight){
        endMetric(captures!.get(target.id),'preview.cancelled-wait'); captures!.delete(target.id);
      }
      id = nextTarget.id;
      epoch = value.epoch;
      target = nextTarget;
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
