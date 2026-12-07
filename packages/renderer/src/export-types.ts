import type { MhCaptureLayout, MhCaptureTile } from "./capture-layout.js";
import type { MhExportQuality } from "./export-profile.js";

export type MhExportSurfaceAdapter = {
  element: HTMLElement;
  captureViewport?(): { width: number; height: number };
  fit(layout: MhCaptureLayout): void | Promise<void>;
  renderFrame(time: number, options?: { signal?: AbortSignal }): void | Promise<void>;
  pulseCapture(): void;
  renderTile(tile: MhCaptureTile): number | Promise<number>;
  commitTile(tile: MhCaptureTile): number | Promise<number>;
  dispose?(): void | Promise<void>;
};

export type MhCaptureProbeReport = {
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
  logicalWidth?: number;
  logicalHeight?: number;
  fps: number;
  start: number;
  length: number;
  quality: MhExportQuality;
  surface: MhExportSurfaceAdapter;
  signal: AbortSignal;
  requestCapture?: (options: DisplayMediaStreamOptions) => Promise<MediaStream>;
  captureProbeOnly?: boolean;
  onCaptureProbe?: (report: MhCaptureProbeReport) => void;
  onStatus?: (status: string) => void;
  onForegroundState?: (state: MhExportForegroundState) => void;
  onProgress?: (done: number, total: number, preview: HTMLCanvasElement) => void;
}
