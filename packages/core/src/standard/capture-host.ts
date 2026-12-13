import type { StandardConfig } from '@motionharness/project-format';
import type { StandardState } from './viewport.js';
import { mountStandardExportSurface } from './export-surface.js';
import { createCaptureSession, requireMountRoot, type MotionFrameSession } from '../runtime/frame-protocol.js';

export interface StandardCaptureHostOptions {
  buildId: string;
  config: StandardConfig;
}

export function mountStandardCaptureHost(options: StandardCaptureHostOptions): MotionFrameSession {
  let surface: ReturnType<typeof mountStandardExportSurface> | undefined;
  let activeKey: string | undefined;

  return createCaptureSession({
    projectType: 'standard',
    buildId: options.buildId,
    schema: options.config,
    async render(payload, alpha, zoom) {
      const work = payload.document as unknown as StandardState['document'];
      const base = payload.buildBase ? payload.buildBase.replace(/\/build\/[^/]+\/?$/, '') : '';
      const key = JSON.stringify([base, work.settings.width, work.settings.height, payload.request.width, payload.request.height, zoom, payload.styles]);
      const started = performance.now();
      let sceneReused = false;
      if (surface && activeKey === key) {
        document.body.style.background = alpha === 'straight' ? 'transparent' : '#000';
        sceneReused = true;
      } else {
        const previous = surface;
        surface = activeKey = undefined;
        if (previous) await previous.dispose();
        surface = mountStandardExportSurface(
          requireMountRoot(),
          base,
          { buildId: options.buildId, generation: options.buildId, document: work, styles: payload.styles, schema: options.config, sourceCurrent: true, projectType: 'standard' },
          { width: payload.request.width, height: payload.request.height, alpha },
        );
        activeKey = key;
      }
      await surface.prepareFrame(payload.time);
      return {
        requestId: payload.requestId, buildId: options.buildId, revision: work.revision, time: payload.time,
        width: payload.request.width, height: payload.request.height, alpha,
        prepareMs: performance.now() - started, sceneReused,
      };
    },
    async dispose() {
      const current = surface;
      surface = activeKey = undefined;
      if (current) await current.dispose();
    },
  });
}

export { mountStandardCaptureHost as mountStandardHost };
