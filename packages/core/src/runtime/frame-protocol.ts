import type { AssetReference, CompositionSchema } from '@motionharness/sdk';
import type { StandardConfig } from '@motionharness/project-format';

export type ProjectType = 'standard' | 'pro';
export type BuilderKind = 'rust-rolldown';
export type AlphaMode = 'none' | 'straight';

export interface BuildAssetEntry {
  reference: AssetReference;
  file: string;
  mime: string;
  url?: string;
}

export interface BuildArtifactEntries {
  frame: string;
  capture: string;
  discovery?: string;
}

export interface BuildArtifactManifest {
  version: 1;
  projectType: ProjectType;
  buildId: string;
  cacheKey: string;
  sourceHash: string;
  builder: BuilderKind;
  builderVersion: string;
  runtimeEntryVersion: string;
  directory: string;
  config: StandardConfig | Record<string, unknown>;
  styles: string[];
  assets: BuildAssetEntry[];
  entries: BuildArtifactEntries;
  standardAudioMutable?: boolean;
}

export interface CaptureRenderRequest {
  width: number;
  height: number;
  alpha?: AlphaMode;
}

export interface CaptureFramePayload {
  requestId: number;
  buildId?: string;
  buildBase?: string;
  assetBase?: string;
  time: number;
  document: Record<string, unknown>;
  request: CaptureRenderRequest;
  styles: string[];
  assets: BuildAssetEntry[];
}

export interface CaptureFrameReceipt {
  requestId: number;
  buildId: string;
  revision: number;
  time: number;
  width: number;
  height: number;
  alpha: AlphaMode;
  prepareMs: number;
  reactMs?: number;
  readyMs?: number;
  sceneReused: boolean;
}

export interface MotionFrameSession {
  readonly projectType: ProjectType;
  readonly buildId: string;
  readonly schema: CompositionSchema | StandardConfig;
  render(payload: CaptureFramePayload): Promise<CaptureFrameReceipt>;
  dispose(): Promise<void>;
}

export interface CaptureHostWindow extends Window {
  __mhMount?: Promise<unknown>;
  __mhFrameSession?: MotionFrameSession;
}

export function createCaptureSession(options: {
  projectType: ProjectType;
  buildId: string;
  schema: CompositionSchema | StandardConfig;
  render(payload: CaptureFramePayload, alpha: AlphaMode, displayRatio: number): Promise<CaptureFrameReceipt>;
  dispose(): Promise<void>;
}): MotionFrameSession {
  let disposed = false;
  const session: MotionFrameSession = {
    projectType: options.projectType,
    buildId: options.buildId,
    schema: options.schema,
    async render(payload: CaptureFramePayload): Promise<CaptureFrameReceipt> {
      if (disposed) throw new Error('Motion frame session was disposed');
      if (payload.buildId && payload.buildId !== options.buildId) {
        throw new Error(`Build identity mismatch: expected ${options.buildId}, got ${payload.buildId}`);
      }
      const alpha: AlphaMode = payload.request.alpha === 'straight' ? 'straight' : 'none';
      const displayRatio = (window.devicePixelRatio || 1) * (window.visualViewport?.scale || 1);
      return options.render(payload, alpha, displayRatio);
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      await options.dispose();
    },
  };
  (window as CaptureHostWindow).__mhFrameSession = session;
  window.addEventListener('pagehide', () => { void session.dispose().catch(() => {}); }, { once: true });
  return session;
}

export function requireMountRoot(): HTMLElement {
  const container = document.getElementById('root');
  if (!container) throw new Error('Missing mount container #root');
  return container;
}
