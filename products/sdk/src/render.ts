/** Common lifecycle only. Mount targets, pixels, DOM and tiling belong to a
 * particular Scene/Renderer adapter, not every renderer implementation. */
export interface SceneSession {
  prepareFrame(time: number, options: { signal: AbortSignal }): void | Promise<void>;
  dispose(): void | Promise<void>;
}
export type NativeExportFormat = "png" | "mp4" | "mov" | "gif" | "webp" | "apng" | "png-sequence" | "wav";
export type NativeExportCodec = "h264" | "hevc" | "prores-422" | "prores-422-hq" | "prores-4444" | "prores-4444-xq";
export interface RenderRequest {
  readonly format: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly start: number;
  readonly duration: number;
  readonly quality: "balanced" | "high" | "master";
  /** Host encoding profile. ProRes is a native-host capability. */
  readonly codec?: NativeExportCodec;
  /** Preserve authored transparent pixels; opaque authored backgrounds remain opaque. */
  readonly alpha?: "none" | "straight";
  /** Native temporal supersampling. Omit to preserve single-sample rendering.
   * Samples are centered within shutterAngle / 360 / fps seconds, in authored
   * sRGB values with alpha-weighted averaging (not linear-light averaging). */
  readonly motionBlur?: { readonly shutterAngle: number; readonly samples: number };
}
export interface RendererCapabilities {
  readonly id: string;
  readonly outputs: readonly { readonly format: string; readonly mimeType: string }[];
  readonly available: boolean;
  readonly issues: readonly { readonly code: string; readonly message: string }[];
  readonly requiresForeground: boolean;
  readonly requiresUserAction: boolean;
  readonly maxConcurrentJobs: number;
}
export interface Renderer<TScene> {
  capabilities(): RendererCapabilities;
  createJob(scene: TScene, request: RenderRequest): RenderJob;
}
export type RenderPhase = "created" | "preparing" | "awaiting-action" | "rendering" | "paused" | "resuming" | "finalizing" | "cancelling" | "completed" | "cancelled" | "failed";
export interface RenderAction { readonly id: string; readonly kind: string; readonly label: string; readonly description: string }
export interface RenderProgress { readonly completed: number; readonly total: number }
export interface RenderFailure {
  readonly code: string;
  readonly message: string;
  readonly details?: {
    readonly stage: string;
    readonly originalName: string;
    readonly conditions: Readonly<Record<string, string | boolean>>;
    readonly nextAction: string;
  };
}
export interface RenderJobState {
  readonly phase: RenderPhase;
  readonly revision: number;
  readonly message?: string;
  readonly progress?: RenderProgress;
  readonly action?: RenderAction;
  readonly failure?: RenderFailure;
}
export type RenderJobEvent =
  | { readonly type: "state"; readonly state: RenderJobState }
  | { readonly type: "preview"; readonly blob: Blob; readonly frame: number }
  | { readonly type: "diagnostic"; readonly kind: string; readonly data: unknown };
export interface RenderArtifact {
  readonly blob: Blob;
  readonly mimeType: string;
  readonly format: string;
  readonly width: number;
  readonly height: number;
}
export type RenderOutcome =
  | { readonly status: "completed"; readonly artifact: RenderArtifact }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly failure: RenderFailure };
export interface RenderJob {
  read(): RenderJobState;
  subscribe(listener: (event: RenderJobEvent) => void): () => void;
  start(): void;
  /** Call directly from the runtime page's actual click handler. This flag-free
   * API does not manufacture or transfer browser user activation. */
  performAction(actionId: string): boolean;
  cancel(): void;
  /** Settles only after acquired resources have been released. A pending native
   * permission dialog cannot be programmatically dismissed: cancellation waits
   * for its result/refusal and late-result cleanup, retaining the reservation. */
  readonly done: Promise<RenderOutcome>;
}
