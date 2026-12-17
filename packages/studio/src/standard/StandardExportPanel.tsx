import { useMemo } from 'react';
import { sessionExportDismissal } from '../studio/export-dismissal.js';
import type { StandardState } from '@motionharness/core/standard-viewport';
import type { StudioExportIntegration } from '../studio/export-actions.js';
import { ExportPanel } from '../studio/ExportPanel.js';
import type { createExportTask } from '../studio/export-task.js';
import { useLocalExportCapabilities } from '../studio/useLocalExportCapabilities.js';
import type { StudioRequest } from '../studio/transport.js';
import type { StandardStudioUrls } from './dialogs.js';
import type { StandardWorkRuntime } from './runtime.js';

export function StandardExportPanel({ state, runtime, urls, request, task, open, setOpen, time, fail, exportActions, presentExport }: StudioExportIntegration & {
  state: StandardState; runtime: StandardWorkRuntime; urls: StandardStudioUrls; request: StudioRequest;
  task: ReturnType<typeof createExportTask<StandardState>>; open: boolean; setOpen(value: boolean): void;
  time: number; fail(error: unknown): void;
}) {
  const capabilities = useLocalExportCapabilities(request);
  const dismissal = useMemo(() => sessionExportDismissal(urls.storageKey), [urls.storageKey]);
  return <ExportPanel presentExport={presentExport} open={open} setOpen={setOpen} fileName={state.document.title ?? 'animation'}
    configuration={{ actions:exportActions, format:'mp4', settings: state.document.settings, time, capabilities,
      preview: state.sourceCurrent && runtime.capabilities.exportPreview
        ? { kind:'standard', state, runtime, buildId: state.buildId, generation: state.generation } : undefined,
      plan: task.plan, start: task.start, renderPreview: task.preview }}
    result={{ task: state.export, status: task.status, cancel: id => void task.cancel(id).catch(fail), artifactUrl: urls.exportArtifact, dismissal }}/>;
}
