import type { StandardState } from './viewport.js';
import { previewProtocol, validPreviewTarget, type PreviewReceipt, type PreviewReply } from './preview-protocol.js';
import {beginMetric,endMetric,recordPreviewMetric,type MetricToken} from '../performance.js';
declare const __MH_PERF__: boolean;

export type { PreviewReceipt } from './preview-protocol.js';

/** A cross-site surface with one outstanding frame and one latest target.
 * Coalesce before transport: a busy child cannot merge undelivered messages. */
export function createStandardPreview(container: HTMLElement, base: string, state: StandardState, callbacks: {
  presented(frame: PreviewReceipt): void;
  failed(error: Error): void;
}, options: {doubleBuffered?:boolean;drawingPixelRatio?:number} = {}) {
  if (options.drawingPixelRatio !== undefined && (!Number.isFinite(options.drawingPixelRatio) || options.drawingPixelRatio <= 0)) throw new Error('Drawing pixel ratio must be positive');
  const url = new URL(base, location.href);
  if (url.hostname !== '127.0.0.1') throw new Error('Standard preview requires the local project host');
  url.hostname = 'localhost';
  url.pathname = `${url.pathname}/preview/${encodeURIComponent(state.generation)}`;
  const element = document.createElement('iframe');
  element.title = 'MotionHarness preview';
  element.dataset.mhPreview = '';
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
  const ready = (event: MessageEvent) => {
    if (disposed || unavailable || connected || event.source !== element.contentWindow || event.origin !== url.origin
      || event.data?.protocol !== previewProtocol || event.data?.type !== 'ready') return;
    connected = true; clearTimeout(readyTimer); window.removeEventListener('message', ready);
    element.contentWindow!.postMessage({ protocol: previewProtocol, type: 'connect',
      generation: state.generation, revision: state.document.revision, styles: state.styles, doubleBuffered: options.doubleBuffered===true, drawingPixelRatio: options.drawingPixelRatio,
    }, url.origin, [channel.port2]);
    sendTarget();
  };
  channel.port1.onmessage = (event: MessageEvent<PreviewReply>) => {
    if (disposed || unavailable || !event.data || !validPreviewTarget(event.data.frame)) return;
    const reply = event.data, frame = reply.frame;
    if (reply.type !== 'frame' && reply.type !== 'error') return;
    if (!inFlight || frame.buildId !== state.buildId || frame.generation !== state.generation
      || frame.id !== inFlight.id || frame.epoch !== inFlight.epoch
      || frame.revision !== inFlight.revision || frame.time !== inFlight.time) return;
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
    setTarget(value: { time: number; epoch: number; revision: number }) {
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
