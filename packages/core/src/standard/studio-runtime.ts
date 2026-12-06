import type { StandardAudioTrack } from '@motionharness/sdk/standard';
import { mountScene, type SceneOptions } from './scene.js';
import { standardStudioProtocol } from './preview-protocol.js';
import { servePreviewTargets } from './preview-server.js';

/**
 * Template code side of the isolated Standard Studio: runs inside
 * `studio/runtime.html`, a sandboxed opaque-origin iframe. It announces its build
 * and declared audio, accepts one connection from the embedding Studio and then
 * prepares requested frames with the same port protocol as the local preview.
 */
export function mountStandardStudioRuntime(options: SceneOptions & { audio?: readonly StandardAudioTrack[] }) {
  const root = document.getElementById('root')!;
  let closed = false, connected = false;
  let scene: ReturnType<typeof mountScene> | undefined;
  let server: ReturnType<typeof servePreviewTargets> | undefined;
  const release = () => { void scene?.then(value => value.dispose(), () => {}); };
  const dispose = () => {
    if (closed) return; closed = true;
    window.removeEventListener('message', connect);
    if (server) server.close(); else release();
  };
  const connect = (event: MessageEvent) => {
    const data = event.data;
    if (closed || connected || event.source !== parent || data?.protocol !== standardStudioProtocol || data?.type !== 'connect' || event.ports.length !== 1
      || typeof data.generation !== 'string' || data.generation.length > 256 || !Number.isSafeInteger(data.revision) || data.revision < 0
      || data.drawingPixelRatio !== undefined && (typeof data.drawingPixelRatio !== 'number' || !Number.isFinite(data.drawingPixelRatio) || data.drawingPixelRatio <= 0 || data.drawingPixelRatio > 8)) return;
    connected = true;
    window.removeEventListener('message', connect);
    const mounted = scene = mountScene(options, root, data.drawingPixelRatio ?? devicePixelRatio);
    mounted.catch(() => {});
    server = servePreviewTargets(event.ports[0], { buildId: options.buildId, generation: data.generation, duration: options.config.duration,
      async prepareFrame(time, current) {
        const value = await mounted;
        if (!current()) return false;
        await value.prepareFrame(time);
        return current();
      },
      dispose: () => { closed = true; release(); },
    });
  };
  window.addEventListener('message', connect);
  window.addEventListener('pagehide', dispose, { once: true });
  const audio = (options.audio ?? []).map(track => ({ ...track, src: new URL(track.src, location.href).href }));
  // The parent's origin is not known to a published file; frame-ancestors limits who embeds it.
  parent.postMessage({ protocol: standardStudioProtocol, type: 'ready', buildId: options.buildId, audio }, '*');
  return { dispose };
}
