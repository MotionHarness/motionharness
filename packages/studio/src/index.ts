export { Studio, type StudioProps, type StudioHandle, type StudioProjectAction } from './studio/CompositionStudio.js';
export { createProjectSession } from './studio/project-session.js';
export { createProjectRecovery, retainProjectEntry } from './studio/project-recovery.js';
export type { ProjectSession, ProjectSessionSnapshot, ProjectState, ProjectContent, PreparedComposition, StudioContext, StudioControlRequest, ProjectView } from './studio/project-session.js';
export { createHttpProjectSession } from './studio/http-project-session.js';
export { createOperationTransport, createStudioTransport, StudioRequestError } from './studio/transport.js';
export type { StudioTransport, StudioRequest, StudioSaveState, StudioRequestOptions } from './studio/transport.js';
export type { StudioOperation } from './studio/session.js';
export type { StudioTheme } from './lib/theme.js';

export type { StudioExportCapabilities, StudioExportOptions, StudioExportActions, StudioExportActionContext } from './studio/export-actions.js';
export type { StudioExport } from './studio/ExportDialog.js';
