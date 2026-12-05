import type { ComponentType } from 'react';
import type { StandardState } from '@motionharness/core/standard-viewport';
import type { PreviewReceipt } from '@motionharness/core/standard-preview';
import type { StandardAudioTrack } from '@motionharness/sdk/standard';

/**
 * The only way Standard Studio reaches template (author) code: the scene modules,
 * the frames they render and the audio they declare. Mirrors Pro's WorkRuntime:
 * direct (local CLI, today's behaviour) and isolated (sandboxed cross-origin
 * iframes for the web template Studio). Studio branches on `capabilities`, never
 * on `mode`.
 */
export interface StandardWorkRuntime {
  readonly mode: 'direct' | 'isolated';
  readonly capabilities: StandardWorkRuntimeCapabilities;
  /** Canvas for one build generation; frames arrive asynchronously as receipts. Isolation: the template's `studio/runtime.html` in a sandboxed iframe. */
  createPreview(container: HTMLElement, state: StandardState, callbacks: StandardPreviewCallbacks, options: StandardPreviewOptions): StandardPreview;
  /** The build's declared audio tracks with resolved sources. Isolation: reported (and validated) by the runtime page; never imported by Studio. */
  audioSources(generation: string): Promise<readonly StandardAudioTrack[]>;
  /** Read-only export monitor with its own scene. Present only when `capabilities.exportPreview`. */
  readonly ExportPreview?: ComponentType<StandardExportPreviewProps>;
}

export interface StandardWorkRuntimeCapabilities {
  /** The export monitor and its audio audition (a second scene). Isolation: false. */
  readonly exportPreview: boolean;
}

export interface StandardPreviewCallbacks {
  presented(frame: PreviewReceipt): void;
  failed(error: Error): void;
}
export interface StandardPreviewOptions { doubleBuffered?: boolean; drawingPixelRatio?: number }
export interface StandardPreview {
  readonly element: HTMLElement;
  setTarget(value: { time: number; epoch: number; revision: number; nativeVideoPlaying?: boolean }): void;
  invalidate(epoch: number): void;
  dispose(): Promise<void>;
}
export interface StandardExportPreviewProps {
  state: StandardState;
  time: number;
  maxHeight?: number;
  playing?: boolean;
  onReady?(time: number): void;
  onFailed?(): void;
}
