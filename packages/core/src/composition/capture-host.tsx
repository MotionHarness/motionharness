import { createRoot, type Root } from 'react-dom/client';
import type { AssetReference, CompositionSchema } from '@motionharness/sdk';
import type { RenderRequest } from '@motionharness/sdk/host/render';
import type { CompositionDocument } from './document.js';
import { createCompositionFrameScope, type CompositionFrameScope } from './frames.js';
import type { CompositionViewportSource } from './surface.js';
import { mountExportSurface } from './export-surface.js';
import type {
  AlphaMode,
  CaptureFramePayload,
  CaptureFrameReceipt,
  CaptureHostWindow,
  MotionFrameSession,
} from '../runtime/frame-protocol.js';

export interface CompositionCaptureHostOptions {
  buildId: string;
  schema: CompositionSchema;
}

function buildSource(buildId: string, payload: CaptureFramePayload): CompositionViewportSource {
  const base = new URL(payload.buildBase ?? `/build/${buildId}/`, location.href);
  const assetBase = new URL(payload.assetBase ?? '/assets/', location.href);
  const originals = new Map<string, string>();
  for (const asset of payload.assets) {
    originals.set(
      asset.reference.$asset,
      asset.url ? new URL(asset.url, location.href).href : new URL(asset.file, base).href,
    );
  }
  return {
    entry: new URL('frame.js', base).href,
    imports: {},
    styles: payload.styles.map(path => new URL(path, base).href),
    assets: payload.assets.map(asset => asset.reference),
    assetUrl(reference: AssetReference) {
      const mapped = originals.get(reference.$asset);
      if (mapped) return mapped;
      return new URL(reference.$asset, assetBase).href;
    },
  };
}

export function mountCompositionCaptureHost(options: CompositionCaptureHostOptions): MotionFrameSession {
  const host = window as CaptureHostWindow;
  let root: Root | undefined;
  let frames: CompositionFrameScope | undefined;
  let controller: AbortController | undefined;
  let renderSurface: ReturnType<typeof mountExportSurface> | undefined;
  let activeSourceKey: string | undefined;
  let activeSource: CompositionViewportSource | undefined;
  let activeViewportKey: string | undefined;
  let disposed = false;

  const session: MotionFrameSession = {
    projectType: 'pro',
    buildId: options.buildId,
    schema: options.schema,
    async render(payload: CaptureFramePayload): Promise<CaptureFrameReceipt> {
      if (disposed) throw new Error('Motion frame session was disposed');
      if (payload.buildId && payload.buildId !== options.buildId) {
        throw new Error(`Build identity mismatch: expected ${options.buildId}, got ${payload.buildId}`);
      }
      const work = payload.document as unknown as CompositionDocument;
      const alpha: AlphaMode = payload.request.alpha === 'straight' ? 'straight' : 'none';
      const request = {
        width: payload.request.width,
        height: payload.request.height,
        alpha,
      } as RenderRequest;
      document.body.style.background = alpha === 'straight' ? 'transparent' : '#000';
      const sourceKey = JSON.stringify([
        payload.buildBase ?? `/build/${options.buildId}/`,
        payload.assetBase ?? '/assets/',
        payload.styles,
        payload.assets.map(asset => [asset.reference.$asset, asset.file, asset.url ?? '']),
      ]);
      if (!activeSource || activeSourceKey !== sourceKey) {
        activeSource = buildSource(options.buildId, payload);
        activeSourceKey = sourceKey;
      }
      const displayRatio = (window.devicePixelRatio || 1) * (window.visualViewport?.scale || 1);
      const viewportKey = JSON.stringify([
        sourceKey,
        work.settings.width,
        work.settings.height,
        request.width,
        request.height,
        displayRatio,
      ]);
      const sceneReused = Boolean(renderSurface && activeViewportKey === viewportKey);
      if (!renderSurface) {
        const container = document.getElementById('root');
        if (!container) throw new Error('Missing mount container #root');
        frames = createCompositionFrameScope();
        controller = new AbortController();
        root = createRoot(container);
        renderSurface = mountExportSurface(root, {
          document: work,
          schema: options.schema,
          buildId: options.buildId,
          request,
          frames,
          signal: controller.signal,
          source: activeSource,
        });
      }
      const metrics = await renderSurface(payload.time, {
        document: work,
        request,
        source: activeSource,
      });
      activeViewportKey = viewportKey;
      return {
        requestId: payload.requestId,
        buildId: options.buildId,
        revision: work.revision,
        time: payload.time,
        width: request.width,
        height: request.height,
        alpha,
        prepareMs: metrics.prepareMs ?? 0,
        reactMs: metrics.reactMs,
        readyMs: metrics.readyMs,
        sceneReused,
      };
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      controller?.abort(new DOMException('Motion frame session disposed', 'AbortError'));
      root?.unmount();
      root = undefined;
      renderSurface = undefined;
      activeSource = undefined;
      activeSourceKey = undefined;
      activeViewportKey = undefined;
      const scope = frames;
      frames = undefined;
      controller = undefined;
      if (scope) await scope.dispose();
    },
  };

  host.__mhFrameSession = session;
  window.addEventListener('pagehide', () => {
    void session.dispose().catch(() => {});
  }, { once: true });
  return session;
}

export { mountCompositionCaptureHost as mountCompositionHost };
