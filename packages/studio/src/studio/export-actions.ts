import type { NativeExportCodec, NativeExportFormat } from '@motionharness/sdk/host/render';
import type { ReactNode } from 'react';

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

export interface StudioExportActionContext {
  options: StudioExportOptions;
  busy: boolean;
  hasPendingEdits?: boolean;
  run(action: (request: StudioExportOptions) => Promise<void>): Promise<void>;
  observe(action: () => Promise<void>): Promise<void>;
}

export type StudioExportActions = (context: StudioExportActionContext) => ReactNode;
