import { createDirectStandardPlaybackRuntime } from '../view/standard-runtime.js';
import { StandardExportPreview } from './export-preview.js';
import type { StandardExportPreviewProps, StandardWorkRuntime } from './runtime.js';

export function createDirectStandardRuntime({ base, previewOrigin }: { base: string; previewOrigin?: string }): StandardWorkRuntime {
  const ExportPreview = (props: StandardExportPreviewProps) => <StandardExportPreview {...props} base={base}/>;
  return {
    mode: 'direct',
    capabilities: { exportPreview: true },
    ...createDirectStandardPlaybackRuntime({ base, previewOrigin }),
    ExportPreview,
  };
}
