/** Optional local-product UI. The embeddable Studio never selects filesystem paths. */
export { ProjectLaunchDialog } from './components/history/ProjectLaunchDialog.js';
export { ProjectSavePanel } from './components/history/ProjectSavePanel.js';
export { saveProjectFile } from './studio/project-download.js';
export { StudioChrome, StudioThemeProvider, useStudioTheme, studioThemeKey, defaultStudioTheme } from './lib/theme.js';
export { StudioMark, StudioWordmark } from './components/workspace/StudioLogo.js';
export { installStudioTelemetry } from './studio/ui-telemetry.js';
export { createStudioTelemetryController, type StudioTelemetryController, type TelemetrySettings, type TelemetrySnapshot } from './studio/telemetry-controller.js';
export { TelemetryControls } from './studio/TelemetryControls.js';
export { createDiscardInputConfirmation, DiscardInputDialog, type DiscardInputConfirmation } from './studio/discard-input-confirmation.js';
export { useLocalExportCapabilities } from './studio/useLocalExportCapabilities.js';
export { exportDismissalKey, sessionExportDismissal } from './studio/export-dismissal.js';
export { useProjectMenuItem } from './components/workspace/project-menu.js';
export { ExportPreviewMonitor } from './components/history/ExportPreviewMonitor.js';
export { ExportRangeTimeline } from './components/history/ExportRangeTimeline.js';
export { useExportPreviewPlayback } from './studio/useExportPreviewPlayback.js';
export type { ExportPreviewSource } from './studio/ExportCompositionPreview.js';

export {rememberTutorialHandoff, restoreTutorialHandoff} from './tutorial-handoff.js';

export { MarkerCard } from './components/markers/MarkerCard.js';
