import type { ComponentType } from 'react';
import type { StandardState } from '@motionharness/core/standard-viewport';
import type { PreviewReceipt } from '@motionharness/core/standard-preview';
import type { StandardAudioTrack, StandardValues } from '@motionharness/sdk/standard';

export interface StandardWorkRuntime {
  readonly mode: 'direct' | 'isolated';
  readonly capabilities: StandardWorkRuntimeCapabilities;
  createPreview(container: HTMLElement, state: StandardState, callbacks: StandardPreviewCallbacks, options: StandardPreviewOptions): StandardPreview;
  audioSources(generation: string): Promise<readonly StandardAudioTrack[]>;
  readonly ExportPreview?: ComponentType<StandardExportPreviewProps>;
}

export interface StandardWorkRuntimeCapabilities {
  readonly exportPreview: boolean;
}

export interface StandardPreviewCallbacks {
  presented(frame: PreviewReceipt): void;
  failed(error: Error): void;
}
export interface StandardPreviewOptions { doubleBuffered?: boolean; drawingPixelRatio?: number }
export interface StandardPreview {
  readonly element: HTMLElement;
  setTarget(value: { time: number; epoch: number; revision: number; values?: StandardValues; nativeVideoPlaying?: boolean }): void;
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
