import { randomUuid } from '@motionharness/core/browser-crypto';
import {projectFailure,type ProjectFailure} from './transport.js';
import {waitForFrameCommit,isFrameNavigation} from './frame-commit.js';
import type { AssetReference, CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from '@motionharness/core/composition';
import type { CompositionEditHistoryEntry } from '@motionharness/core/composition-history';
import type { StudioExport } from './ExportDialog.js';
import type { DisplayedFrame } from './CompositionPreview.js';
import type { StudioOperation, createStudioSession } from './session.js';
import type { StudioSaveState, StudioTransport, StudioRequest } from './transport.js';

/** Host/session metadata shared by Standard and Pro; authored documents stay distinct. */
export interface HostProjectState {
  document: {revision: number}; schema: unknown; buildId: string; generation: string;
  sourceRevision?: number; history?: {revision: number}; error?: string; preparing?: boolean;
  sourceCurrent?: boolean; documentConflict?: unknown; historyOperation?: unknown;
  assets?: unknown; export?: unknown; uiPreferences?: unknown;
}

export interface ProjectState {
  projectDirectory?:string;
  proHandoff?:import('../components/workspace/pro-workflow-context.js').ProHandoff;
  editHistory?: CompositionEditHistoryEntry[];
  undoHistory?: { undo: number; redo: number };
  uiPreferences?: {
    theme: 'dark' | 'light';
    markerAgentDecides?: boolean;
    /** The person's language; null follows the browser. Browser-only Studio omits it. */
    locale?: 'zh-CN' | 'en' | null;
    /** Keyboard shortcut overrides by action id. Browser-only Studio omits it. */
    shortcuts?: Record<string, string>;
    previewPerformanceNoticeDismissed?: boolean;
  };
  export?: StudioExport | null;
  /** Studio display rows for sounds; editor metadata, never authored data. */
  audioLayout?: import('@motionharness/project-format').AudioLayout | null;
  history: { revision: number; cursor: string | null; entries: { id: string; label: string; created: string }[] };
  historyOperation?: { kind: string };
  document: CompositionDocument;
  schema: CompositionSchema;
  buildId: string;
  generation: string;
  /** Product-owned readable browser entry, independent of this runtime. */
  projectEntry?: string;
  styles: string[];
  sourceRevision?: number;
  error?: string;
  preparing?: boolean;
  sourceCurrent?: boolean;
  documentConflict?: { message: string; actualHash?: string };
  sourceAssets: AssetReference[];
  assets: { reference: import('@motionharness/sdk').MarkerAttachment; mime: string; bytes: number }[];
}

export interface StudioContext extends ReturnType<ReturnType<typeof createStudioSession>['read']> {
  generation: string;
  locked: boolean;
  preview: { displayed?: DisplayedFrame; error?: string };
}
export interface StandardViewState {
  zoom: number;
  pan: { x: number; y: number };
  monitorMuted: boolean;
}
export interface StudioControlRequest {
  id: string;
  operation: StudioOperation | { type: 'project-transition'; phase: 'prepare' | 'resume' };
  expectedRevision?: number;
  expectedBuildId?: string;
  expectedDocumentRevision?: number;
  /** Host-selected frame identity; not an author request option. */
  expectedGeneration?: string;
  expiresAt: number;
}
export interface PreparedComposition {
  /** The only access to this build's author code (see work-runtime.ts). */
  runtime: import('./work-runtime.js').WorkRuntime;
  /** Activate only after resources are ready. Releasing an old build must not affect a newer one. */
  activate(): void;
  dispose(): void;
}
export interface ProjectContent {
  loadBuild(state: ProjectState, options: { document: Document; signal: AbortSignal }): Promise<PreparedComposition>;
  assetUrl(reference: import('@motionharness/sdk').MarkerAttachment): string;
  downloadProject(): Promise<Blob>;
  exportArtifactUrl(id: string): string;
}
export interface ProjectSessionSnapshot<S extends HostProjectState = ProjectState> extends ProjectFailure {
  readonly state: S | null;
  readonly connection: 'connecting' | 'connected' | 'disconnected' | 'closed';
  readonly save: StudioSaveState;
}
export interface ProjectView {
  clientId: string;
  read(): Pick<StudioContext,'revision'|'buildId'|'documentRevision'|'generation'|'locked'|'preview'|'playback'> & {projectType?: 'standard'|'pro';standardView?: StandardViewState};
  dispatch(command: StudioControlRequest): void | Promise<void>;
  playbackFailed?(error: Error): void;
  cancelPlayback?(): void;
}
/** A connection to one authoritative host. The product owns its lifetime; Studio only attaches a view. */
export interface ProjectSession<S extends HostProjectState = ProjectState, C = ProjectContent> {
  readonly id: string;
  readonly content: C;
  readonly transport: StudioTransport;
  readonly request: StudioRequest;
  getSnapshot(): ProjectSessionSnapshot<S>;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<S>;
  /** Reattach existing views and read current state. Never replay edits. */
  reconnect(): Promise<void>;
  createClientId(): string;
  attachView(view: ProjectView): () => void;
  dispose(): void;
}

function rank(state: HostProjectState) {
  return [Number(state.generation), state.document.revision, state.sourceRevision ?? 0, state.history?.revision ?? 0];
}
function compare(left: HostProjectState, right: HostProjectState) {
  const previous = rank(right);
  return rank(left).map((value, index) => value - previous[index]).find(value => value !== 0) ?? 0;
}
/** Host versions identify document/schema contents; status fields can change at the same version. */
function stateIdentity(state: HostProjectState) {
  return JSON.stringify([rank(state), state.buildId, state.error, state.preparing, state.sourceCurrent,
    state.documentConflict, state.historyOperation, state.assets, state.export, state.uiPreferences]);
}
function isState<S extends HostProjectState>(value: unknown): value is S {
  const state = value as Partial<HostProjectState> | null;
  return Boolean(state?.document && state.schema && state.buildId && state.generation !== undefined);
}

export function createProjectSession<S extends HostProjectState = ProjectState, C = ProjectContent>(options: {
  id: string;
  transport: StudioTransport;
  content: C;
  initialState?: S;
  clientId?: string;
  pollInterval?: number;
}): ProjectSession<S,C> {
  const { transport } = options;
  const interval = options.pollInterval ?? 200;
  if (!Number.isFinite(interval) || interval < 1) throw new Error('Project polling interval must be positive');
  let closed = false, firstClient = true;
  let requestSerial = 0, acceptedSerial = 0;
  let snapshot: ProjectSessionSnapshot<S> = Object.freeze({ state: options.initialState ?? null, connection: options.initialState ? 'connected' : 'connecting', save: transport.read() });
  let identity = options.initialState ? stateIdentity(options.initialState) : undefined;
  const listeners = new Set<() => void>(), views = new Map<string, () => void>();
  const attachmentEpochs = new Map<string, number>();
  const reconnectViews = new Set<() => Promise<void>>();
  let reconnecting: Promise<void> | undefined;
  const notify = (change: Partial<ProjectSessionSnapshot<S>>) => {
    if (closed) return;
    if (Object.entries(change).every(([key, value]) => Object.is(snapshot[key as keyof ProjectSessionSnapshot<S>], value))) return;
    snapshot = Object.freeze({ ...snapshot, ...change });
    for (const listener of listeners) try { listener(); } catch { /* Observers cannot roll back host state. */ }
  };
  const accept = (state: S, serial: number, connected = true) => {
    const order = snapshot.state ? compare(state, snapshot.state) : 1;
    // Document/build versions outrank request order. At the same version, a late
    // read must not restore diagnostics or export state from an older request.
    if (order < 0 || order === 0 && serial < acceptedSerial) return;
    acceptedSerial = Math.max(acceptedSerial, serial);
    const nextIdentity = stateIdentity(state);
    if (identity === nextIdentity) { if (connected) notify({ connection: 'connected', error: undefined, errorCode:undefined, retryCommand:undefined }); return; }
    identity = nextIdentity;
    notify({ state, ...(connected ? { connection: 'connected' as const, error: undefined, errorCode:undefined, retryCommand:undefined } : {}) });
  };
  const request: StudioRequest = async <T>(path: string, body?: unknown, requestOptions?: Parameters<StudioRequest>[2]) => {
    if (closed) throw new Error('Project session is closed');
    const serial = ++requestSerial;
    const result = await transport.request<T>(path, body, requestOptions);
    if (isState<S>(result)) accept(result, serial);
    else if (isState<S>((result as { state?: unknown } | null)?.state)) accept((result as { state: S }).state, serial);
    return result;
  };
  const unsubscribeSave = transport.subscribe(() => notify({ save: transport.read() }));
  // Preserve prototype methods and their receiver for injected transports.
  const publicTransport: StudioTransport = {
    request,
    track: work => transport.track ? transport.track(work) : work,
    read: () => transport.read(),
    subscribe: listener => transport.subscribe(listener),
    flush: () => transport.flush(),
    settle: () => transport.settle(),
    acknowledgeFailure: () => transport.acknowledgeFailure(),
    close: () => transport.close(),
  };
  return {
    id: options.id, content: options.content, transport: publicTransport, request,
    getSnapshot: () => snapshot,
    subscribe(listener) { if (closed) return () => {}; listeners.add(listener); return () => { listeners.delete(listener); }; },
    async refresh() {
      try {
        const state = await request<S>('state');
        return snapshot.state ?? state;
      }
      catch (error) { notify({ connection: 'disconnected', ...projectFailure(error) }); throw error; }
    },
    reconnect() {
      if (closed) return Promise.reject(new Error('Project session is closed'));
      return reconnecting ??= (async () => {
        if (reconnectViews.size) await Promise.all([...reconnectViews].map(reconnect => reconnect()));
        else await request<S>('state');
      })().finally(() => { reconnecting = undefined; });
    },
    createClientId() {
      if (firstClient && options.clientId) { firstClient = false; return options.clientId; }
      return randomUuid();
    },
    attachView(view) {
      if (closed) throw new Error('Project session is closed');
      if (views.has(view.clientId)) throw new Error('Studio view is already attached');
      let disposed = false, polling: Promise<void> | undefined, failures = 0, nextAttempt = 0;
      const controller = new AbortController(), completed = new Map<string, string | undefined>();
      const attachmentId = randomUuid();
      const attachmentEpoch = (attachmentEpochs.get(view.clientId) ?? 0) + 1;
      attachmentEpochs.set(view.clientId, attachmentEpoch);
      const attachment = { clientId: view.clientId, attachmentId, attachmentEpoch };
      let attached = false;
      let pendingPlay:StudioControlRequest|undefined;
      let pendingFrame:{id:string;wait:ReturnType<typeof waitForFrameCommit>}|undefined;
      let controlProgress:{id:string;phase:'dispatching'|'waiting-frame'|'waiting-playback'|'acknowledging'}|undefined;
      const acknowledging=new Map<string,Promise<void>>();
      const reportBody=(ack?:{id:string;error?:string})=>({clientId:view.clientId,attachmentId,state:view.read(),
        visibility:typeof document==='undefined'?undefined:document.visibilityState,control:controlProgress,...(ack?{ack}:{})});
      let reporting=Promise.resolve();
      const report=(ack?:{id:string;error?:string})=>{
        // Keep reports ordered and read the latest view only when sending. An
        // immediate completion must not race an older heartbeat snapshot.
        const result=reporting.then(()=>disposed?{command:null}:request<{command:StudioControlRequest|null}>('studio/report',reportBody(ack),{signal:controller.signal}));
        reporting=result.then(()=>{},()=>{});return result;
      };
      // Completion must not wait for the next heartbeat timer. Background tabs
      // may throttle that timer beyond the command's acknowledgement deadline.
      // A failed send keeps the completed ledger; the next report retries the
      // receipt without dispatching the operation again.
      const acknowledge=(id:string,error?:string):Promise<void>=>{
        if(disposed)return Promise.resolve();
        const pending=acknowledging.get(id);if(pending)return pending;
        controlProgress={id,phase:'acknowledging'};
        const result=report({id,error})
          .then(response=>{if(controlProgress?.id===id&&response.command?.id!==id)controlProgress=undefined;})
          .finally(()=>acknowledging.delete(id));
        acknowledging.set(id,result);return result;
      };
      const updateFrame=()=>{
        if(!pendingFrame)return;
        const current=view.read(),source=snapshot.state;
        pendingFrame.wait.update({buildId:current.buildId,generation:current.generation,revision:current.documentRevision,time:current.playback.time,
          playing:current.playback.playing,locked:current.locked,error:current.preview.error,displayed:current.preview.displayed,
          sourceCurrent:source?.sourceCurrent!==false&&source?.buildId===current.buildId&&source?.generation===current.generation&&source?.document.revision===current.documentRevision});
      };
      const host = view.read().generation;
      // A build/state read can take longer than the view lease. Keep command
      // delivery and acknowledgements live while that independent read waits.
      let readingState:Promise<void>|undefined, stateError:string|undefined;
      const refreshState=()=>{
        if(disposed||readingState)return;
        const context=view.read();
        const query=new URLSearchParams({client:view.clientId,attachmentId,host,view:context.generation,shown:context.preview.displayed?.generation??host});
        const serial=++requestSerial;
        readingState=transport.request<S>(`state?${query}`,undefined,{signal:controller.signal})
          .then(state=>{if(disposed)return;stateError=undefined;accept(state,serial,false);updateFrame();})
          .catch(error=>{if(!disposed&&serial>=acceptedSerial){stateError=String(error);notify({error:stateError});}})
          .finally(()=>{readingState=undefined;});
      };
      const poll = (force = false): Promise<void> => {
        if (disposed) return Promise.resolve();
        if (polling) return polling;
        if (!force && Date.now() < nextAttempt) return Promise.resolve();
        polling = (async () => { try {
          if (!attached) {
            await request('studio/attach', attachment, { signal: controller.signal });
            attached = true;
          }
          if (disposed) return;
          refreshState();
          updateFrame();
          const response = await report();
          failures = 0; nextAttempt = 0;
          notify({ connection: 'connected', error: stateError, errorCode:undefined, retryCommand:undefined });
          if (disposed) return;
          if(pendingFrame&&pendingFrame.id!==response.command?.id){pendingFrame.wait.cancel();pendingFrame=undefined;}
          if(pendingPlay){
            const pending=pendingPlay,current=view.read().playback;
            if(response.command?.id!==pending.id||current.starting&&Date.now()>=pending.expiresAt-600){
              pendingPlay=undefined;
              if(view.cancelPlayback)view.cancelPlayback();
              else await view.dispatch({id:pending.id,operation:{type:'playback',operation:{type:'pause'}},expiresAt:pending.expiresAt});
              const message=response.command?.id===pending.id?'播放准备未在本次控制请求内完成，请在 Studio 点击“播放”重试。':'Playback start was cancelled';
              if(response.command?.id===pending.id)view.playbackFailed?.(new Error(message));
              completed.set(pending.id,message);
            }else if(current.starting)return;
            else {pendingPlay=undefined;completed.set(pending.id,current.playing?undefined:current.error||'Playback start was cancelled');}
          }
          if (!response.command) {controlProgress=undefined;return;}
          const command = response.command;
          let error = completed.get(command.id);
          if (pendingFrame?.id===command.id&&!completed.has(command.id))return;
          if (!completed.has(command.id)) {
            try {
              if (Date.now() >= command.expiresAt) throw new Error('Studio command expired');
              const current=view.read();
              if(command.expectedRevision!==undefined&&command.expectedRevision!==current.revision)throw new Error('Studio state changed; inspect before retrying');
              if(command.expectedBuildId!==undefined&&command.expectedBuildId!==current.buildId||command.expectedGeneration!==undefined&&command.expectedGeneration!==current.generation||command.expectedDocumentRevision!==undefined&&command.expectedDocumentRevision!==current.documentRevision)throw new Error('Work changed before Studio command');
              controlProgress={id:command.id,phase:'dispatching'};
              await view.dispatch(command);
              if(disposed)return;
              if(command.operation.type==='playback'&&command.operation.operation.type==='play'){
                const playback=view.read().playback;
                if(playback.starting){pendingPlay=command;controlProgress={id:command.id,phase:'waiting-playback'};return;}
                if(!playback.playing)throw new Error(playback.error||'Playback start was cancelled');
              }
              if(isFrameNavigation(command.operation)){
                const current=view.read();
                const wait=waitForFrameCommit({buildId:current.buildId,generation:current.generation,revision:current.documentRevision,time:current.playback.time},command.expiresAt);
                pendingFrame={id:command.id,wait};
                controlProgress={id:command.id,phase:'waiting-frame'};
                void wait.promise.then(()=>undefined,cause=>String(cause)).then(error=>{
                  completed.set(command.id,error);
                  return acknowledge(command.id,error).catch(cause=>{if(!disposed)notify({connection:'disconnected',...projectFailure(cause)});});
                }).finally(()=>{
                  if(pendingFrame?.wait===wait)pendingFrame=undefined;
                  if(completed.size>128)completed.delete(completed.keys().next().value!);
                });
                updateFrame();
                return;
              }
            } catch (cause) { error = String(cause); }
            completed.set(command.id, error);
            if (completed.size > 128) completed.delete(completed.keys().next().value!);
          }
          if (!disposed) await acknowledge(command.id,error);
        } catch (error) {
          if (!disposed) {
            failures++;
            nextAttempt = Date.now() + Math.min(5000, interval * 2 ** Math.min(failures, 5));
            if (/attachment.*(?:released|changed)|session is not connected/i.test(String(error))) {
              attached = false;
              attachment.attachmentEpoch = (attachmentEpochs.get(view.clientId) ?? attachment.attachmentEpoch) + 1;
              attachmentEpochs.set(view.clientId, attachment.attachmentEpoch);
            }
            notify({ connection: 'disconnected', ...projectFailure(error) });
            throw error;
          }
        } })().finally(() => { polling = undefined; });
        return polling;
      };
      const reconnect = async () => {
        await polling?.catch(() => {});
        if (disposed) return;
        attached = false;
        await poll(true);
      };
      reconnectViews.add(reconnect);
      const wake = () => { if (typeof document === 'undefined' || !document.hidden) void reconnect().catch(() => {}); };
      if (typeof window !== 'undefined') {
        for (const event of ['focus', 'pageshow', 'online']) window.addEventListener(event, wake);
        document.addEventListener('visibilitychange', wake);
      }
      const timer = setInterval(() => { void poll().catch(() => {}); }, interval);
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        if(pendingPlay){view.cancelPlayback?.();pendingPlay=undefined;}
        pendingFrame?.wait.cancel('Studio view was detached');pendingFrame=undefined;
        clearInterval(timer);
        controller.abort();
        reconnectViews.delete(reconnect);
        if (typeof window !== 'undefined') {
          for (const event of ['focus', 'pageshow', 'online']) window.removeEventListener(event, wake);
          document.removeEventListener('visibilitychange', wake);
        }
        views.delete(view.clientId);
        // Release only this viewer. Never close the host or cancel its jobs.
        void transport.request('clients/release', attachment, { keepalive: true }).catch(() => {});
      };
      views.set(view.clientId, dispose);
      void poll().catch(() => {});
      return dispose;
    },
    dispose() {
      if (closed) return;
      for (const dispose of [...views.values()]) dispose();
      unsubscribeSave();
      notify({ connection: 'closed' });
      closed = true;
      listeners.clear();
      transport.close();
    },
  };
}
