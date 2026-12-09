import type { StandardConfig } from '@motionharness/project-format';
import type { StandardState } from './viewport.js';
import { mountStandardExportSurface } from './export-surface.js';
import type {
  AlphaMode,
  CaptureFramePayload,
  CaptureFrameReceipt,
  CaptureHostWindow,
  MotionFrameSession,
} from '../runtime/frame-protocol.js';

export interface StandardCaptureHostOptions {
  buildId: string;
  config: StandardConfig;
}

export function mountStandardCaptureHost(options: StandardCaptureHostOptions): MotionFrameSession {
  const host = window as CaptureHostWindow;
  let surface: ReturnType<typeof mountStandardExportSurface> | undefined;
  let activeKey: string | undefined;
  let disposed = false;

  const session: MotionFrameSession = {
    projectType: 'standard',
    buildId: options.buildId,
    schema: options.config,
    async render(payload: CaptureFramePayload): Promise<CaptureFrameReceipt> {
      if (disposed) throw new Error('Motion frame session was disposed');
      if (payload.buildId && payload.buildId !== options.buildId) {
        throw new Error(`Build identity mismatch: expected ${options.buildId}, got ${payload.buildId}`);
      }
      const work = payload.document as unknown as StandardState['document'];
      const alpha: AlphaMode = payload.request.alpha === 'straight' ? 'straight' : 'none';
      const zoom = (window.visualViewport?.scale ?? 1) * (window.devicePixelRatio || 1);
      const base = payload.buildBase ? payload.buildBase.replace(/\/build\/[^/]+\/?$/, '') : '';
      const key = JSON.stringify([
        base,
        work.settings.width,
        work.settings.height,
        payload.request.width,
        payload.request.height,
        zoom,
        payload.styles,
      ]);
      const started = performance.now();
      let sceneReused = false;
      if (surface && activeKey === key) {
        document.body.style.background = alpha === 'straight' ? 'transparent' : '#000';
        sceneReused = true;
      } else {
        if (surface) {
          const previous = surface;
          surface = undefined;
          activeKey = undefined;
          await previous.dispose();
        }
        const container = document.getElementById('root');
        if (!container) throw new Error('Missing mount container #root');
        surface = mountStandardExportSurface(
          container,
          base,
          {
            buildId: options.buildId,
            generation: options.buildId,
            document: work,
            styles: payload.styles,
            schema: options.config,
            sourceCurrent: true,
            projectType: 'standard',
          },
          {
            width: payload.request.width,
            height: payload.request.height,
            alpha,
          },
        );
        activeKey = key;
      }
      await surface.prepareFrame(payload.time);
      return {
        requestId: payload.requestId,
        buildId: options.buildId,
        revision: work.revision,
        time: payload.time,
        width: payload.request.width,
        height: payload.request.height,
        alpha,
        prepareMs: performance.now() - started,
        sceneReused,
      };
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      const current = surface;
      surface = undefined;
      activeKey = undefined;
      if (current) await current.dispose();
    },
  };

  host.__mhFrameSession = session;
  window.addEventListener('pagehide', () => {
    void session.dispose().catch(() => {});
  }, { once: true });
  return session;
}

export { mountStandardCaptureHost as mountStandardHost };
