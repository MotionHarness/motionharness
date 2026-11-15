/** Optional local-product UI. The embeddable Studio never selects filesystem paths. */
export { ProjectLaunchDialog } from './components/history/ProjectLaunchDialog.js';
export { ProjectSavePanel } from './components/history/ProjectSavePanel.js';
export { saveProjectFile } from './studio/project-download.js';
export { StudioThemeProvider, studioThemeKey, defaultStudioTheme } from './lib/theme.js';
export { installStudioTelemetry } from './studio/ui-telemetry.js';
export { createStudioTelemetryController, type StudioTelemetryController, type TelemetrySettings, type TelemetrySnapshot } from './studio/telemetry-controller.js';
export { TelemetryControls } from './studio/TelemetryControls.js';
export { useLocalExportCapabilities } from './studio/useLocalExportCapabilities.js';

export {rememberTutorialHandoff, restoreTutorialHandoff} from './tutorial-handoff.js';
