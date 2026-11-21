import type { StandardAudioTrack } from '@motionharness/sdk/standard';
import { createStandardPreview } from '@motionharness/core/standard-preview';
import { StandardExportPreview } from './export-preview.js';
import type { StandardExportPreviewProps, StandardWorkRuntime } from './runtime.js';

/** CLI project host: preview page, build modules and export monitor. */
export function createDirectStandardRuntime({ base, previewOrigin }: { base: string; previewOrigin?: string }): StandardWorkRuntime {
  let built: { generation: string; tracks: Promise<readonly StandardAudioTrack[]> } | undefined;
  const ExportPreview = (props: StandardExportPreviewProps) => <StandardExportPreview {...props} base={base}/>;
  return {
    mode: 'direct',
    capabilities: { exportPreview: true },
    createPreview: (container, state, callbacks, options) => createStandardPreview(container, base, state, callbacks, { ...options, previewOrigin }),
    audioSources(generation) {
      if (built?.generation !== generation) built = { generation, tracks: import(/* @vite-ignore */ `${base}/build/${generation}/project.js`).then(module => module.audio ?? []) };
      return built.tracks;
    },
    ExportPreview,
  };
}
