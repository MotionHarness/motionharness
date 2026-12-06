import type { AssetReference, CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from '@motionharness/core/composition';
import type { BakeRequest, BakedSamples } from '@motionharness/core/composition-bake';
import {
  KernelHistory, kernelBakeApply, kernelBakePlan, kernelComponentApply, kernelMutateWithReceipt,
  kernelRetainedAssets, kernelValidate, kernelValidateLibraryRemoval,
} from '@motionharness/core/composition-kernel-host';
import { readAudioLayout, type AudioLayout } from '@motionharness/project-format';
import { createProjectSession, type ProjectContent, type ProjectSession, type ProjectState } from './project-session.js';
import { createOperationTransport, StudioRequestError, type StudioRequest } from './transport.js';

/** One template version's work kept in this browser: the document and, once the
 * user has arranged them, the audio display rows. The store treats it as opaque. */
export interface BrowserDraft { format: 'mh-browser-draft-1'; document: CompositionDocument; audioLayout?: AudioLayout }
/** Browser-local persistence of one template version's work. The caller owns the key.
 * `load` may also return a bare document saved by earlier versions. */
export interface BrowserDraftStore {
  load(): Promise<unknown | undefined>;
  save(draft: BrowserDraft): Promise<void>;
  clear(): Promise<void>;
}
export interface BrowserAuthoredInputs {
  /** `component/action`: return the semantic operations produced by `actions.run`. */
  action: { document: CompositionDocument; schema: CompositionSchema; buildId: string; request: Record<string, unknown> };
  /** `bake`: return one sample envelope per target, evaluated at `times`. */
  bake: { document: CompositionDocument; schema: CompositionSchema; buildId: string; request: BakeRequest; times: number[] };
}
export interface BrowserAuthoredResults { action: readonly unknown[]; bake: readonly BakedSamples[] }
/** Executes author code in the isolated runtime. Results are untrusted and checked by the kernel. */
export type BrowserAuthoredRunner = <K extends keyof BrowserAuthoredInputs>(kind: K, input: BrowserAuthoredInputs[K]) => Promise<BrowserAuthoredResults[K]>;

export interface BrowserProjectState extends ProjectState {
  /** The stored draft did not match this template version and was deleted. */
  draftDiscarded?: boolean;
  /** The document was restored from the stored draft. */
  draftRestored?: boolean;
  projectType?: 'standard' | 'pro';
}
export type BrowserProjectInitialState = Pick<ProjectState, 'document' | 'schema' | 'buildId' | 'generation' | 'styles' | 'sourceAssets'> & Partial<Omit<BrowserProjectState, 'draftDiscarded' | 'draftRestored'>>;

/**
 * Product storage for markers, such as review comments on a server. The session checks
 * each change with the editing kernel first; the stored result replaces its markers.
 */
export interface BrowserMarkerStore {
  /** Save one kernel-checked change and return every stored marker. A rejection surfaces as a 409. */
  commit(change: { request: Record<string, unknown>; before: Readonly<Record<string, unknown>>; after: Readonly<Record<string, unknown>> }): Promise<Record<string, unknown>>;
}

export interface BrowserProjectSession extends ProjectSession<BrowserProjectState> {
  /** Show markers stored elsewhere, such as comments others wrote. Studio sees a new revision. */
  replaceMarkers(markers: Record<string, unknown>): Promise<BrowserProjectState>;
  /** Delete the draft and return to the published document. Undo history is cleared. */
  resetToTemplateDefaults(): Promise<BrowserProjectState>;
  /** Write a pending debounced draft now. */
  flushDraft(): Promise<void>;
}

export interface BrowserProjectSessionOptions {
  id: string;
  initialState: BrowserProjectInitialState;
  content: ProjectContent;
  drafts?: BrowserDraftStore;
  runAuthored?: BrowserAuthoredRunner;
  /** Debounce for draft writes after committed edits. Default 1000 ms. */
  draftDelay?: number;
  /** Larger drafts are not written. Default 5 MiB. */
  maxDraftBytes?: number;
  onDraftError?(error: unknown): void;
  clientId?: string;
  pollInterval?: number;
  /** Reject every write but markers. Marker changes then stay out of undo history. */
  readOnly?: boolean;
  markers?: BrowserMarkerStore;
}

export const unsupportedMessage = '此环境不支持';
const unsupported = (route: string) => new StudioRequestError(`${unsupportedMessage}：${route}`, 501);
const conflict = (error: unknown) => error instanceof StudioRequestError ? error
  : Object.assign(new StudioRequestError(error instanceof Error ? error.message : String(error), 409), (error as { operationIndex?: number })?.operationIndex === undefined ? {} : { operationIndex: (error as { operationIndex: number }).operationIndex });
// Host features that need a file system, native media, exports or an Agent.
const unsupportedRoutes = new Set(['document/reload', 'migrate', 'agent-sync', 'project/launch', 'project/pick-path', 'project/download', 'preview/capture', 'studio/control']);
const unsupportedPrefixes = ['exports/', 'assets/', 'checkpoints/'];
const isStandard = (document: unknown) => (document as { projectType?: unknown } | null)?.projectType === 'standard';
type Input = Record<string, any>;

/**
 * In-memory host for a published template in the browser. Writes go through the
 * WebAssembly editing kernel with the native daemon's version checks and undo
 * history; work is kept in a local draft instead of project files.
 */
export async function createBrowserProjectSession(options: BrowserProjectSessionOptions): Promise<BrowserProjectSession> {
  const { initialState, drafts } = options;
  const schema = initialState.schema;
  const template = structuredClone(initialState.document);
  const sources: AssetReference[] = initialState.sourceAssets;
  const delay = options.draftDelay ?? 1000, maxDraftBytes = options.maxDraftBytes ?? 5 * 1024 * 1024;
  const reportDraftError = (error: unknown) => { try { options.onDraftError?.(error); } catch { /* Observers cannot affect saving. */ } };
  kernelValidate(template, schema);
  // Without import, every retained original already belongs to the published template.
  const known = new Map<string, string>();
  for (const reference of [...sources, ...kernelRetainedAssets(template, schema, sources)]) known.set(reference.$asset, reference.kind);

  let document = template, draftDiscarded = false, draftRestored = false, audioLayout = initialState.audioLayout;
  if (drafts) {
    let draft: unknown;
    try { draft = await drafts.load(); } catch (error) { reportDraftError(error); }
    if (draft && typeof draft === 'object' && (draft as Partial<BrowserDraft>).format === 'mh-browser-draft-1') {
      // The rows only describe how sounds are shown; an unreadable layout keeps the document.
      audioLayout = readAudioLayout((draft as BrowserDraft).audioLayout) ?? audioLayout;
      draft = (draft as BrowserDraft).document;
    }
    if (draft !== undefined && draft !== null) {
      try {
        if (typeof draft !== 'object' || Array.isArray(draft)) throw new Error('Draft is not a document');
        // Revisions are session-local; the draft continues from the published revision.
        const candidate = { ...draft, revision: template.revision } as CompositionDocument;
        kernelValidate(candidate, schema);
        for (const reference of kernelRetainedAssets(candidate, schema, sources)) if (known.get(reference.$asset) !== reference.kind) throw new Error(`Unknown original: ${reference.name}`);
        if (JSON.stringify(candidate) !== JSON.stringify(template)) { document = { ...candidate, revision: template.revision + 1 }; draftRestored = true; }
      } catch {
        draftDiscarded = true;
        await drafts.clear().catch(reportDraftError);
      }
    }
  }

  let history = KernelHistory.create(), disposed = false;
  let state: BrowserProjectState = {
    ...initialState, document, assets: initialState.assets ?? [], history: initialState.history ?? { revision: 0, cursor: null, entries: [] },
    sourceCurrent: true, preparing: false, export: null, uiPreferences: initialState.uiPreferences ?? { theme: 'dark' },
    draftDiscarded, draftRestored, ...(audioLayout ? { audioLayout } : {}),
  };
  const snapshot = (extra: Record<string, unknown> = {}): BrowserProjectState => {
    const { undoHistory, editHistory } = history.read();
    return structuredClone({ ...state, undoHistory, editHistory, ...extra });
  };

  // Drafts are written in commit order; a reset waits for earlier writes.
  let draftTimer: ReturnType<typeof setTimeout> | undefined, draftDirty = false, draftChain = Promise.resolve();
  const flushDraft = () => {
    if (draftTimer !== undefined) clearTimeout(draftTimer);
    draftTimer = undefined;
    if (drafts && draftDirty) {
      draftDirty = false;
      const value: BrowserDraft = { format: 'mh-browser-draft-1', document: state.document, ...(state.audioLayout ? { audioLayout: state.audioLayout } : {}) };
      draftChain = draftChain.then(async () => {
        if (new TextEncoder().encode(JSON.stringify(value)).length > maxDraftBytes) throw new Error('草稿超过大小上限，未保存到本浏览器');
        await drafts.save(structuredClone(value));
      }).catch(reportDraftError);
    }
    return draftChain;
  };
  const scheduleDraft = () => {
    if (!drafts || disposed) return;
    draftDirty = true;
    if (draftTimer !== undefined) clearTimeout(draftTimer);
    draftTimer = setTimeout(() => { void flushDraft(); }, delay);
  };

  // One write at a time, like the daemon's mutation lock. Author code is awaited inside it.
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  };

  const authoredEdit = async (route: string, input: Input): Promise<CompositionDocument> => {
    if (input.expectedBuildId !== state.buildId || input.expectedRevision !== state.document.revision) throw new Error('Component edit version changed; inspect again');
    const current = state.document, buildId = state.buildId;
    if (route === 'component/control') {
      if (typeof input.control !== 'string') throw new Error('A declared component control is required');
      return kernelComponentApply(current, schema, input as never, input.operations, input.control);
    }
    if (!options.runAuthored) throw unsupported(route);
    if (route === 'bake') {
      const times = kernelBakePlan(current, schema, input as BakeRequest);
      const samples = await options.runAuthored('bake', { document: structuredClone(current), schema, buildId, request: structuredClone(input) as BakeRequest, times });
      return kernelBakeApply(current, schema, input as BakeRequest, samples);
    }
    const operations = await options.runAuthored('action', { document: structuredClone(current), schema, buildId, request: structuredClone(input) });
    return kernelComponentApply(current, schema, input as never, operations as unknown[]);
  };

  const completesPro = (request: Input) => request.operation === 'complete' && Array.isArray(request.completions)
    && request.completions.some((item: Input) => typeof item?.id === 'string' && state.document.timeMarkers?.[item.id]?.intent?.kind === 'pro-edit');
  const uploadsAttachments = (route: string, request: Input): boolean => route === 'batch'
    ? Array.isArray(request.operations) && request.operations.some((item: Input) => uploadsAttachments(String(item?.type ?? ''), item ?? {}))
    : route === 'markers' && request.attachmentUploads !== undefined;

  // Host failures surface as 409, as the daemon responds for rejected writes.
  const write = (route: string, input: Input) => exclusive(() => commit(route, input).catch(error => { throw conflict(error); }));
  const commit = async (route: string, input: Input) => {
    if (disposed) throw new Error('Project session is closed');
    const before = state.document;
    if ((route === 'batch' || route === 'history/seek' || Object.hasOwn(input, 'expectedBuildId')) && input.expectedBuildId !== state.buildId) throw new Error('Source changed; inspect before editing');
    if (input.expectedRevision !== before.revision) throw new Error('Document changed; inspect the latest values before editing');
    if (route === 'markers' && completesPro(input) || route === 'batch' && Array.isArray(input.operations) && input.operations.some((item: Input) => item?.type === 'markers' && completesPro(item)))
      throw new Error('Complete Pro requests with standalone marker complete and handoff.project / handoff.instanceIds so Studio can open the result');
    if (uploadsAttachments(route, input)) throw unsupported('markers/attachments');
    if (options.readOnly && route !== 'markers') throw new StudioRequestError('只读工程不能修改', 403);
    if (options.markers && route === 'markers') return commitMarkers(before, input);
    const candidate = history.clone();
    let committed = false, keyframeOccurrences: unknown[] = [];
    try {
      let next: CompositionDocument;
      if (route === 'history/seek') {
        if (typeof input.id !== 'string' || !input.id) throw new Error('History entry ID is required');
        next = candidate.seek(input.id, before, schema);
      } else if (route === 'undo' || route === 'redo') {
        if (input.expectedBuildId !== state.buildId) throw new Error('Work changed; inspect before undo/redo');
        next = candidate.step(route, before, schema);
      } else {
        if (route === 'component/action' || route === 'component/control' || route === 'bake') next = await authoredEdit(route, input);
        else ({ document: next, keyframeOccurrences } = kernelMutateWithReceipt(route, before, schema, input));
        const markerCompletion = input.origin !== 'studio' && (route === 'markers' && input.operation === 'complete'
          || route === 'batch' && Array.isArray(input.operations) && input.operations.some((item: Input) => item?.type === 'markers' && item.operation === 'complete'));
        if (markerCompletion) candidate.recordMarkerCompletion(before, next, schema);
        else candidate.record(before, next, schema, route !== 'bake' && input.origin === 'studio');
      }
      for (const reference of kernelRetainedAssets(next, schema, sources)) if (known.get(reference.$asset) !== reference.kind) throw new Error(`Unknown original: ${reference.name}`);
      kernelValidateLibraryRemoval(before, next, sources);
      if (disposed || state.document !== before) throw new Error('Document changed during component edit; candidate discarded');
      if (next.revision === before.revision) return snapshot();
      if (isStandard(next) && JSON.stringify((next as Input).audio) !== JSON.stringify((before as Input).audio)) throw unsupported('standard audio layout');
      state = { ...state, document: next };
      history.dispose(); history = candidate; committed = true;
      scheduleDraft();
      return snapshot({ keyframeOccurrences });
    } finally { if (!committed) candidate.dispose(); }
  };

  const withMarkers = (document: CompositionDocument, markers: Record<string, unknown>, revision: number): CompositionDocument => {
    const numbers = Object.values(markers).map(marker => Number((marker as { number?: unknown }).number) || 0);
    const sequence = Math.max(Number((document as { markerSequence?: unknown }).markerSequence) || 0, ...numbers);
    const next = { ...document, revision } as CompositionDocument & { markerSequence?: number; timeMarkers?: unknown };
    // Markers need document version 2, as the kernel's own marker edits upgrade to.
    if (Object.keys(markers).length && next.version < 2) next.version = 2 as never;
    if (Object.keys(markers).length) next.timeMarkers = structuredClone(markers) as never; else delete next.timeMarkers;
    if (sequence > 0) next.markerSequence = sequence;
    kernelValidate(next, schema);
    return next;
  };
  const commitMarkers = async (before: CompositionDocument, input: Input) => {
    const { document: next } = kernelMutateWithReceipt('markers', before, schema, input);
    const markerMap = (document: CompositionDocument) => ((document as { timeMarkers?: Record<string, unknown> }).timeMarkers ?? {});
    const stored = await options.markers!.commit({ request: structuredClone(input), before: markerMap(before), after: markerMap(next) });
    if (disposed || state.document !== before) throw new Error('Document changed during marker save; read the markers again');
    state = { ...state, document: withMarkers(before, stored, before.revision + 1) };
    return snapshot();
  };
  const replaceMarkers = (markers: Record<string, unknown>) => exclusive(async () => {
    if (disposed) throw new Error('Project session is closed');
    state = { ...state, document: withMarkers(state.document, markers, state.document.revision + 1) };
    return snapshot();
  });

  const send: StudioRequest = async <T>(path: string, body?: unknown): Promise<T> => {
    const route = path.split('?')[0];
    if (body === undefined) {
      if (route === 'state') return snapshot() as T;
      throw unsupported(route);
    }
    // Studio is the only writer in this host; match the HTTP transport's origin stamp.
    const input: Input = { ...(body as Input), origin: 'studio' };
    if (route === 'studio/attach') return { attached: true } as T;
    if (route === 'studio/report') return { command: null } as T;
    if (route === 'clients/release') return { released: true } as T;
    if (route === 'preview/ack') {
      if (input.buildId !== state.buildId || input.generation !== state.generation || input.revision !== state.document.revision) throw new StudioRequestError('Preview version changed', 409);
      return { accepted: true } as T;
    }
    if (route === 'studio/audio-layout') {
      // Display rows are saved with the draft, like the daemon keeps them beside the project.
      const layout = readAudioLayout(body);
      if (!layout) throw new StudioRequestError('Invalid audio layout', 409);
      state = { ...state, audioLayout: layout };
      if (!options.readOnly) scheduleDraft();
      return structuredClone(layout) as T;
    }
    if (route === 'studio/preferences') {
      const next = { ...state.uiPreferences } as Input;
      // Language and shortcuts stay in this browser's storage; the host never sees them.
      if (input.theme === undefined && input.previewPerformanceNoticeDismissed === undefined && input.locale === undefined && input.shortcuts === undefined)
        throw new StudioRequestError('Specify a Studio preference to update', 409);
      if (input.theme !== undefined) { if (input.theme !== 'dark' && input.theme !== 'light') throw new StudioRequestError('Theme must be dark or light', 409); next.theme = input.theme; }
      if (input.previewPerformanceNoticeDismissed !== undefined) {
        if (typeof input.previewPerformanceNoticeDismissed !== 'boolean') throw new StudioRequestError('Preview performance notice dismissal must be a boolean', 409);
        next.previewPerformanceNoticeDismissed = input.previewPerformanceNoticeDismissed;
      }
      state = { ...state, uiPreferences: next as ProjectState['uiPreferences'] };
      return structuredClone(next) as T;
    }
    if (route === 'template/reset') { if (options.readOnly) throw new StudioRequestError('只读工程不能修改', 403); return reset() as Promise<T>; }
    if (unsupportedRoutes.has(route) || unsupportedPrefixes.some(prefix => route.startsWith(prefix))) throw unsupported(route);
    return write(route, input) as Promise<T>;
  };

  const reset = () => exclusive(async () => {
    if (disposed) throw new Error('Project session is closed');
    if (draftTimer !== undefined) clearTimeout(draftTimer);
    draftTimer = undefined;
    const pendingDraft = draftDirty;
    draftDirty = false;
    if (drafts) {
      const clearing = draftChain.then(() => drafts.clear());
      draftChain = clearing.catch(() => {});
      // On failure the current work stays, so its pending draft write is kept too.
      try { await clearing; } catch (error) { if (pendingDraft) scheduleDraft(); throw error; }
    }
    history.clear();
    // Revisions only advance so every view accepts the restored document.
    state = { ...state, audioLayout: structuredClone(initialState.audioLayout), document: { ...structuredClone(template), revision: state.document.revision + 1 }, draftDiscarded: false, draftRestored: false };
    return snapshot();
  });

  const transport = createOperationTransport(send);
  const session = createProjectSession<BrowserProjectState>({
    id: options.id, clientId: options.clientId, pollInterval: options.pollInterval, content: options.content,
    transport, initialState: snapshot(),
  });
  const dispose = session.dispose;
  return Object.assign(session, {
    resetToTemplateDefaults: () => session.request<BrowserProjectState>('template/reset', {}),
    replaceMarkers: async (markers: Record<string, unknown>) => { const next = await replaceMarkers(markers); await session.refresh(); return next; },
    flushDraft: () => flushDraft(),
    dispose() {
      if (disposed) return;
      void flushDraft();
      disposed = true;
      dispose();
      void tail.finally(() => history.dispose());
    },
  });
}
