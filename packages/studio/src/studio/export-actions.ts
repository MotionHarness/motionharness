import type { NativeExportCodec, NativeExportFormat } from '@motionharness/sdk/host/render';
import type { StudioSaveState, StudioVersion } from './transport.js';
import type { StudioExport } from './ExportDialog.js';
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
  sourceVersion?: string;
  run(action: (request: StudioExportOptions) => Promise<void>): Promise<void>;
  observe(action: () => Promise<void>): Promise<void>;
}

export type StudioExportActions = (context: StudioExportActionContext) => ReactNode;

export interface StudioExportIntegration {
  exportActions?: StudioExportActions;
  presentExport?(task: StudioExport): boolean;
}

export function prepareExportActions(actions: StudioExportActions | undefined, state: StudioVersion & { sourceRevision?: number; generation?: string }, save: StudioSaveState,
  controls: { pause(): void; prepare(): Promise<void>; hasDraft(): boolean }): StudioExportActions | undefined {
  if (!actions) return;
  return context => actions({
    ...context,
    sourceVersion: [state.buildId, state.generation, state.document.revision, state.sourceRevision ?? 0].join(':'),
    hasPendingEdits: controls.hasDraft() || save.pending > 0 || ['saving', 'error', 'conflict'].includes(save.phase),
    observe: action => context.observe(async () => { controls.pause(); await action(); }),
    run: action => context.run(async options => {
      controls.pause();
      await controls.prepare();
      if (controls.hasDraft()) throw new Error('请先确认或取消当前编辑，再导出。');
      await action(options);
    }),
  });
}
