import type { NativeExportCodec, NativeExportFormat } from '@motionharness/sdk/host/render';
import type { ReactNode } from 'react';

/** Capabilities belong to the running host, not to the composition or browser. */
export interface StudioExportCapabilities {
  proRes?: boolean;
  proRes422?: boolean;
  hevc?: boolean;
  mp4?: boolean;
  mp4Issue?: string;
  formats?: readonly NativeExportFormat[];
  motionBlur?: boolean;
}

export interface StudioExportOptions {
  format: NativeExportFormat;
  codec?: NativeExportCodec;
  alpha?: 'none' | 'straight';
  width: number;
  height: number;
  fps: number;
  start: number;
  duration: number;
  quality: 'balanced' | 'high' | 'master';
  motionBlur?: { shutterAngle: number; samples: number };
}

/** Product actions share range validation, planning and the export lock. */
export interface StudioExportActionContext {
  options: StudioExportOptions;
  busy: boolean;
  /** Drafts and pending or failed saves cannot be shown as already applied. */
  hasPendingEdits?: boolean;
  run(action: (request: StudioExportOptions) => Promise<void>): Promise<void>;
  /** Follow an already accepted task without planning or creating another export. */
  observe(action: () => Promise<void>): Promise<void>;
}

export type StudioExportActions = (context: StudioExportActionContext) => ReactNode;
