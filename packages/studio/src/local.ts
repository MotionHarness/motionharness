/** Optional local-product UI. The embeddable Studio never selects filesystem paths. */
export { ProjectLaunchDialog } from './components/history/ProjectLaunchDialog.js';
export { ProjectSavePanel } from './components/history/ProjectSavePanel.js';
export { saveProjectFile } from './studio/project-download.js';
export { StudioChrome, StudioThemeProvider, studioThemeKey, defaultStudioTheme } from './lib/theme.js';
export { StudioMark, StudioWordmark } from './components/workspace/StudioLogo.js';
export { installStudioTelemetry } from './studio/ui-telemetry.js';
export { createStudioTelemetryController, type StudioTelemetryController, type TelemetrySettings, type TelemetrySnapshot } from './studio/telemetry-controller.js';
export { TelemetryControls } from './studio/TelemetryControls.js';
export { useLocalExportCapabilities } from './studio/useLocalExportCapabilities.js';
export { StudioAccountSlot } from './components/workspace/account-slot.js';
export { useProjectMenuItem } from './components/workspace/project-menu.js';
export { openTemplateCommunity } from './studio/open-template-community.js';
export { ExportPreviewMonitor } from './components/history/ExportPreviewMonitor.js';
export { ExportRangeTimeline } from './components/history/ExportRangeTimeline.js';
export { useExportPreviewPlayback } from './studio/useExportPreviewPlayback.js';
export type { ExportPreviewSource } from './studio/ExportCompositionPreview.js';

export {rememberTutorialHandoff, restoreTutorialHandoff} from './tutorial-handoff.js';

export { MarkerCard } from './components/markers/MarkerCard.js';
