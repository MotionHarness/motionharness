import type { StandardAudioTrack } from '@motionharness/sdk/standard';
import { mountScene, type SceneOptions } from './scene.js';
import { standardStudioProtocol } from './preview-protocol.js';
import { servePreviewTargets } from './preview-server.js';
import { isValidStandardValues, snapshotStandardValues } from './values.js';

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
      || data.drawingPixelRatio !== undefined && (typeof data.drawingPixelRatio !== 'number' || !Number.isFinite(data.drawingPixelRatio) || data.drawingPixelRatio <= 0 || data.drawingPixelRatio > 8)
      || data.values !== undefined && !isValidStandardValues(data.values)) return;
    connected = true;
    window.removeEventListener('message', connect);
    const initialValues = data.values !== undefined ? snapshotStandardValues(data.values) : undefined;
    const mounted = scene = initialValues !== undefined
      ? mountScene(options, root, data.drawingPixelRatio ?? devicePixelRatio, initialValues)
      : mountScene(options, root, data.drawingPixelRatio ?? devicePixelRatio);
    mounted.catch(() => {});
    let syncedValues = initialValues;
    let lastView3D: ReturnType<Awaited<ReturnType<typeof mountScene>>['view3d']>;
    server = servePreviewTargets(event.ports[0], { buildId: options.buildId, generation: data.generation, duration: options.config.duration,
      ...(initialValues !== undefined ? { initialValues } : {}),
      async prepareFrame(time, current, _nativeVideoPlaying, values, view3d) {
        const value = await mounted;
        if (!current()) return false;
        if (values !== undefined && values !== syncedValues) {
          if (view3d !== undefined) await value.prepareFrame(time, false, values, view3d);
          else await value.prepareFrame(time, false, values);
          syncedValues = values;
        } else if (view3d !== undefined) {
          await value.prepareFrame(time, false, undefined, view3d);
        } else {
          await value.prepareFrame(time);
        }
        lastView3D = value.view3d?.();
        return current();
      },
      readView3D: () => lastView3D,
      dispose: () => { closed = true; release(); },
    });
  };
  window.addEventListener('message', connect);
  window.addEventListener('pagehide', dispose, { once: true });
  const audio = (options.audio ?? []).map(track => ({ ...track, src: new URL(track.src, location.href).href }));
  parent.postMessage({ protocol: standardStudioProtocol, type: 'ready', buildId: options.buildId, audio }, '*');
  return { dispose };
}
