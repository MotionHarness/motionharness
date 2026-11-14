export { Studio, type StudioProps, type StudioHandle, type StudioProjectAction } from './studio/CompositionStudio.js';
export { studioFeatures, type StudioProduct, type StudioFeatures } from './studio/studio-product.js';
export { createProjectSession } from './studio/project-session.js';
export { createProjectRecovery, retainProjectEntry } from './studio/project-recovery.js';
export type { ProjectSession, ProjectSessionSnapshot, ProjectState, ProjectContent, PreparedComposition, StudioContext, StudioControlRequest, ProjectView } from './studio/project-session.js';
export { createHttpProjectSession } from './studio/http-project-session.js';
export { createBrowserProjectSession } from './studio/browser-project-session.js';
export type { BrowserProjectSession, BrowserProjectSessionOptions, BrowserProjectState, BrowserProjectInitialState, BrowserDraftStore, BrowserAuthoredRunner, BrowserAuthoredInputs, BrowserAuthoredResults } from './studio/browser-project-session.js';
export { createDirectWorkRuntime } from './studio/work-runtime-direct.js';
export { createIsolatedWorkRuntime } from './studio/work-runtime-isolated.js';
export type { IsolatedWorkRuntime, IsolatedWorkRuntimeOptions, IsolatedWorkRuntimeStatus } from './studio/work-runtime-isolated.js';
export type { WorkRuntime, WorkRuntimeCapabilities, WorkScene, WorkSceneStyle, WorkViewportProps, WorkFrame, WorkSnapshot, WorkSnapshotRequest, WorkSnapshotSceneProps, WorkControlPort, AuthorComputed } from './studio/work-runtime.js';
export { createOperationTransport, createStudioTransport, StudioRequestError } from './studio/transport.js';
export type { StudioTransport, StudioRequest, StudioSaveState, StudioRequestOptions } from './studio/transport.js';
export type { StudioOperation } from './studio/session.js';
export type { StudioTheme } from './lib/theme.js';

export type { StudioExportCapabilities, StudioExportOptions, StudioExportActions, StudioExportActionContext } from './studio/export-actions.js';
export type { StudioExport } from './studio/ExportDialog.js';
