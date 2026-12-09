import type { AssetReference, CompositionSchema } from '@motionharness/sdk';
import type { StandardConfig } from '@motionharness/project-format';

export type ProjectType = 'standard' | 'pro';
export type BuilderKind = 'rust-rolldown' | 'vite-compat';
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
