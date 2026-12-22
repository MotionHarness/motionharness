import type { StandardConfig } from '@motionharness/project-format';
import { createStandardViewport, type StandardState } from './viewport.js';
import { previewProtocol } from './preview-protocol.js';
import { servePreviewTargets } from './preview-server.js';
import { isValidStandardValues, snapshotStandardValues } from './values.js';

export function mountStandardPreview(options: { config: StandardConfig; buildId: string }) {
  const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)!.content;
  const parentOrigin = meta('mh-parent-origin'), base = meta('mh-base');
  let server: ReturnType<typeof servePreviewTargets> | undefined, viewport: ReturnType<typeof createStandardViewport> | undefined;
  let closed = false;
  const dispose = () => {
    if (closed) return; closed = true;
    window.removeEventListener('message', connect);
    if (server) server.close(); else void viewport?.dispose();
  };
  const connect = (event: MessageEvent) => {
    const data = event.data;
    if (closed || server || event.source !== parent || event.origin !== parentOrigin
      || data?.protocol !== previewProtocol || data?.type !== 'connect' || event.ports.length !== 1
      || typeof data.generation !== 'string' || !Number.isSafeInteger(data.revision)
      || !Array.isArray(data.styles) || !data.styles.every((path: unknown) => typeof path === 'string')
      || data.doubleBuffered!==undefined&&typeof data.doubleBuffered!=='boolean'
      || data.drawingPixelRatio!==undefined&&(!Number.isFinite(data.drawingPixelRatio)||data.drawingPixelRatio<=0)
      || data.values!==undefined&&!isValidStandardValues(data.values)) return;
    const generation: string = data.generation;
    const initialValues = data.values !== undefined ? snapshotStandardValues(data.values) : undefined;
    const state: StandardState = { projectType: 'standard', schema: options.config, buildId: options.buildId,
      generation, styles: data.styles, sourceCurrent: true,
      document: { revision: data.revision, settings: options.config, audio: [], ...(initialValues !== undefined ? { values: initialValues } : {}) },
    };
    const scene = viewport = createStandardViewport(document.getElementById('root')!, base, state, undefined, data.doubleBuffered===true, data.drawingPixelRatio);
    server = servePreviewTargets(event.ports[0], { buildId: options.buildId, generation, duration: options.config.duration,
      ...(initialValues !== undefined ? { initialValues } : {}),
      prepareFrame: (time, current, nativeVideoPlaying, values, view3d) => values !== undefined
        ? scene.prepareFrame(time, current, nativeVideoPlaying, values, view3d)
        : scene.prepareFrame(time, current, nativeVideoPlaying, undefined, view3d),
      readView3D: () => scene.readView3D?.(),
      stopNativeVideo: () => scene.stopNativeVideo?.(),
      dispose: () => { closed = true; window.removeEventListener('message', connect); void scene.dispose(); },
    });
  };
  window.addEventListener('message', connect);
  window.addEventListener('pagehide', dispose, { once: true });
  parent.postMessage({ protocol: previewProtocol, type: 'ready' }, parentOrigin);
}
