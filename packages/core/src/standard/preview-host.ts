import type { StandardConfig } from '@motionharness/project-format';
import { createStandardViewport, type StandardState } from './viewport.js';
import { previewProtocol, validPreviewTarget, type PreviewReceipt, type PreviewReply } from './preview-protocol.js';

/** One preview owner, reusing the existing scene buffers and latest-target drain. */
export function mountStandardPreview(options: { config: StandardConfig; buildId: string }) {
  const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)!.content;
  const parentOrigin = meta('mh-parent-origin'), base = meta('mh-base');
  let port: MessagePort | undefined, viewport: ReturnType<typeof createStandardViewport> | undefined;
  let pending: PreviewReceipt | undefined, activeEpoch = 0, latestId = -1, busy = false, closed = false;
  const send = (reply: PreviewReply) => { if (!closed) port?.postMessage(reply); };
  async function drain() {
    if (busy || closed || !pending || !viewport) return;
    busy = true;
    try {
      while (pending && !closed) {
        const request = pending; pending = undefined;
        const current = () => !closed && request.epoch === activeEpoch;
        try {
          const presented = await viewport.prepareFrame(request.time, current);
          send({ type: 'frame', frame: request, presented });
        } catch (error) {
          if (current()) send({ type: 'error', frame: request, message: error instanceof Error ? error.message : String(error) });
          else send({ type: 'frame', frame: request, presented: false });
        }
      }
    } finally { busy = false; }
  }
  const dispose = () => {
    if (closed) return; closed = true;
    window.removeEventListener('message', connect); port?.close(); void viewport?.dispose();
  };
  const connect = (event: MessageEvent) => {
    const data = event.data;
    if (closed || port || event.source !== parent || event.origin !== parentOrigin
      || data?.protocol !== previewProtocol || data?.type !== 'connect' || event.ports.length !== 1
      || typeof data.generation !== 'string' || !Number.isSafeInteger(data.revision)
      || !Array.isArray(data.styles) || !data.styles.every((path: unknown) => typeof path === 'string')
      || data.doubleBuffered!==undefined&&typeof data.doubleBuffered!=='boolean'
      || data.drawingPixelRatio!==undefined&&(!Number.isFinite(data.drawingPixelRatio)||data.drawingPixelRatio<=0)) return;
    const generation: string = data.generation;
    const state: StandardState = { projectType: 'standard', schema: options.config, buildId: options.buildId,
      generation, styles: data.styles, sourceCurrent: true,
      document: { revision: data.revision, settings: options.config, audio: [] },
    };
    viewport = createStandardViewport(document.getElementById('root')!, base, state, undefined, data.doubleBuffered===true, data.drawingPixelRatio);
    port = event.ports[0];
    port.onmessage = event => {
      const message = event.data;
      if (closed) return;
      if (message?.type === 'dispose') { dispose(); return; }
      if (message?.type === 'invalidate' && Number.isSafeInteger(message.epoch) && message.epoch >= activeEpoch) {
        activeEpoch = message.epoch; pending = undefined; return;
      }
      const target = message?.target as PreviewReceipt;
      if (message?.type !== 'target' || !validPreviewTarget(target) || target.id <= latestId
        || target.epoch < activeEpoch || target.time > options.config.duration
        || target.buildId !== options.buildId || target.generation !== generation) return;
      latestId = target.id; activeEpoch = target.epoch; pending = target;
      void drain();
    };
    port.start();
  };
  window.addEventListener('message', connect);
  window.addEventListener('pagehide', dispose, { once: true });
  parent.postMessage({ protocol: previewProtocol, type: 'ready' }, parentOrigin);
}
