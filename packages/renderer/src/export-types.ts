import type { MhCaptureLayout, MhCaptureTile } from "./capture-layout.js";
import type { MhExportQuality } from "./export-profile.js";

export type MhExportSurfaceAdapter = {
  element: HTMLElement;
  /** Reports the capture area after browser chrome or permission UI changes it. */
  captureViewport?(): { width: number; height: number };
  fit(layout: MhCaptureLayout): void | Promise<void>;
  renderFrame(time: number, options?: { signal?: AbortSignal }): void | Promise<void>;
  /** Invalidates one cropped-out rail pixel to request a fresh capture frame. */
  pulseCapture(): void;
  /** Moves the observation and publishes a unique pre-commit visual token. */
  renderTile(tile: MhCaptureTile): number | Promise<number>;
  /** Publishes the final token after capture acknowledges the pre-commit. */
  commitTile(tile: MhCaptureTile): number | Promise<number>;
  dispose?(): void | Promise<void>;
};

export type MhCaptureProbeReport = {
  /** Capture implementation used to produce this measured frame. */
  transport?: "element-capture";
  viewport: { width: number; height: number };
  frame: {
    displayWidth: number;
    displayHeight: number;
    codedWidth: number;
    codedHeight: number;
  };
  track: {
    width?: number;
    height?: number;
    frameRate?: number;
    resizeMode?: string;
    displaySurface?: string;
  };
  devicePixelRatio: number;
  hidpiWidth: number;
  hidpiHeight: number;
  source: "viewport" | "hidpi" | "rescaled";
};

export type MhExportForegroundState = "active" | "paused" | "resuming";

export interface ExportMhDomVideoOptions {
  audio?: import('@motionharness/core/composition-audio').CompositionAudio;
  width: number;
  height: number;
  /** Logical DOM/SVG canvas dimensions before export scaling. */
  logicalWidth?: number;
  logicalHeight?: number;
  fps: number;
  start: number;
  length: number;
  quality: MhExportQuality;
  surface: MhExportSurfaceAdapter;
  signal: AbortSignal;
  /** Optional host gate for a native capture request on a real user click.
   * The default continues to call navigator.mediaDevices.getDisplayMedia. */
  requestCapture?: (options: DisplayMediaStreamOptions) => Promise<MediaStream>;
  /** Compose one complete output frame at the requested dimensions, report the first restricted VideoFrame, and stop before video encoding. */
  captureProbeOnly?: boolean;
  onCaptureProbe?: (report: MhCaptureProbeReport) => void;
  onStatus?: (status: string) => void;
  /** Actual capture state, independent of human-readable progress messages. */
  onForegroundState?: (state: MhExportForegroundState) => void;
  onProgress?: (done: number, total: number, preview: HTMLCanvasElement) => void;
}
