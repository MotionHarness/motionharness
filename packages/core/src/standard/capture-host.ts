import type { StandardConfig } from '@motionharness/project-format';
import type { StandardValues } from '@motionharness/sdk/standard';
import type { StandardState } from './viewport.js';
import { mountStandardExportSurface } from './export-surface.js';
import { createCaptureSession, requireMountRoot, type MotionFrameSession } from '../runtime/frame-protocol.js';
import { defaultStandardValues, EMPTY_STANDARD_VALUES, equalStandardValues, snapshotStandardValues } from './values.js';

export interface StandardCaptureHostOptions {
  buildId: string;
  config: StandardConfig;
}

export function mountStandardCaptureHost(options: StandardCaptureHostOptions): MotionFrameSession {
  let surface: ReturnType<typeof mountStandardExportSurface> | undefined;
  let activeKey: string | undefined;
  let activeValues: StandardValues | undefined;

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
      let nextValues: StandardValues | undefined;
      if (surface && activeKey === key) {
        document.body.style.background = alpha === 'straight' ? 'transparent' : '#000';
        sceneReused = true;
        if (work.values !== undefined) {
          if (!equalStandardValues(work.values, activeValues)) {
            nextValues = snapshotStandardValues(work.values);
          }
        } else if (activeValues !== undefined) {
          nextValues = defaultStandardValues(options.config) ?? EMPTY_STANDARD_VALUES;
        }
      } else {
        const previous = surface;
        surface = activeKey = activeValues = undefined;
        if (previous) await previous.dispose();
        const initialValues = work.values !== undefined ? snapshotStandardValues(work.values) : undefined;
        const documentState = initialValues !== undefined ? { ...work, values: initialValues } : work;
        surface = mountStandardExportSurface(
          requireMountRoot(),
          base,
          { buildId: options.buildId, generation: options.buildId, document: documentState, styles: payload.styles, schema: options.config, sourceCurrent: true, projectType: 'standard' },
          { width: payload.request.width, height: payload.request.height, alpha },
        );
        activeKey = key;
        activeValues = initialValues;
      }
      if (nextValues !== undefined) {
        await surface.prepareFrame(payload.time, undefined, false, nextValues);
        activeValues = nextValues;
      } else {
        await surface.prepareFrame(payload.time);
      }
      return {
        requestId: payload.requestId, buildId: options.buildId, revision: work.revision, time: payload.time,
        width: payload.request.width, height: payload.request.height, alpha,
        prepareMs: performance.now() - started, sceneReused,
      };
    },
    async dispose() {
      const current = surface;
      surface = activeKey = activeValues = undefined;
      if (current) await current.dispose();
    },
  });
}

export { mountStandardCaptureHost as mountStandardHost };
