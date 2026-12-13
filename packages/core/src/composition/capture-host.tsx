import { createRoot, type Root } from 'react-dom/client';
import type { AssetReference, CompositionSchema } from '@motionharness/sdk';
import type { RenderRequest } from '@motionharness/sdk/host/render';
import type { CompositionDocument } from './document.js';
import { createCompositionFrameScope, type CompositionFrameScope } from './frames.js';
import type { CompositionViewportSource } from './surface.js';
import { mountExportSurface } from './export-surface.js';
import {
  createCaptureSession,
  requireMountRoot,
  type CaptureFramePayload,
  type MotionFrameSession,
} from '../runtime/frame-protocol.js';

export interface CompositionCaptureHostOptions {
  buildId: string;
  schema: CompositionSchema;
}

function buildSource(buildId: string, payload: CaptureFramePayload): CompositionViewportSource {
  const base = new URL(payload.buildBase ?? `/build/${buildId}/`, location.href);
  const assetBase = new URL(payload.assetBase ?? '/assets/', location.href);
  const originals = new Map(payload.assets.map(asset => [
    asset.reference.$asset,
    asset.url ? new URL(asset.url, location.href).href : new URL(asset.file, base).href,
  ]));
  return {
    entry: new URL('frame.js', base).href,
    imports: {},
    styles: payload.styles.map(path => new URL(path, base).href),
    assets: payload.assets.map(asset => asset.reference),
    assetUrl: (reference: AssetReference) => originals.get(reference.$asset) ?? new URL(reference.$asset, assetBase).href,
  };
}

export function mountCompositionCaptureHost(options: CompositionCaptureHostOptions): MotionFrameSession {
  let root: Root | undefined;
  let frames: CompositionFrameScope | undefined;
  let controller: AbortController | undefined;
  let renderSurface: ReturnType<typeof mountExportSurface> | undefined;
  let activeSourceKey: string | undefined;
  let activeSource: CompositionViewportSource | undefined;
  let activeViewportKey: string | undefined;

  return createCaptureSession({
    projectType: 'pro',
    buildId: options.buildId,
    schema: options.schema,
    async render(payload, alpha, displayRatio) {
      const work = payload.document as unknown as CompositionDocument;
      const request = { width: payload.request.width, height: payload.request.height, alpha } as RenderRequest;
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
      const viewportKey = JSON.stringify([sourceKey, work.settings.width, work.settings.height, request.width, request.height, displayRatio]);
      const sceneReused = Boolean(renderSurface && activeViewportKey === viewportKey);
      if (!renderSurface) {
        frames = createCompositionFrameScope();
        controller = new AbortController();
        root = createRoot(requireMountRoot());
        renderSurface = mountExportSurface(root, { document: work, schema: options.schema, buildId: options.buildId, request, frames, signal: controller.signal, source: activeSource });
      }
      const metrics = await renderSurface(payload.time, { document: work, request, source: activeSource });
      activeViewportKey = viewportKey;
      return {
        requestId: payload.requestId, buildId: options.buildId, revision: work.revision, time: payload.time,
        width: request.width, height: request.height, alpha,
        prepareMs: metrics.prepareMs ?? 0, reactMs: metrics.reactMs, readyMs: metrics.readyMs, sceneReused,
      };
    },
    async dispose() {
      controller?.abort(new DOMException('Motion frame session disposed', 'AbortError'));
      root?.unmount();
      const scope = frames;
      root = renderSurface = activeSource = activeSourceKey = activeViewportKey = frames = controller = undefined;
      if (scope) await scope.dispose();
    },
  });
}

export { mountCompositionCaptureHost as mountCompositionHost };
