import { afterEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { createProjectSession, type ProjectState, type ProjectContent, type StudioContext } from '../src/studio/project-session.js';
import { createOperationTransport, createStudioTransport, type StudioRequest } from '../src/studio/transport.js';
import { createStudioSession } from '../src/studio/session.js';
import { createPlaybackController } from '../src/studio/playback.js';
import { directRuntime } from './fixtures/work-runtime.js';

const composition = defineComposition({ id: 'session-test', width: 100, height: 100, duration: 2, fps: 30,
  component: defineComponent({ id: 'root', parameters: { text: field.text({ label: 'Text', default: 'Hello' }) }, component: () => null }) });
const schema = discoverComposition(composition);
function state(revision = 0, generation = '1'): ProjectState {
  return { document: { ...createCompositionDocument(schema), revision }, schema, buildId: `build-${generation}`, generation, styles: [], sourceAssets: [], assets: [], history: { revision: 0, cursor: null, entries: [] }, sourceCurrent: true };
}
const content: ProjectContent = {
  loadBuild: async () => ({ runtime: directRuntime(composition), activate() {}, dispose() {} }),
  assetUrl: asset => `https://content.invalid/${asset.$asset}`,
  downloadProject: async () => new Blob(['project']),
  exportArtifactUrl: id => `https://content.invalid/exports/${id}`,
};
const sessions: ReturnType<typeof createProjectSession>[] = [];
function session(send: StudioRequest, initialState?: ProjectState) {
  const result = createProjectSession({ id: 'project', content, transport: createOperationTransport(send), initialState, pollInterval: 20 });
  sessions.push(result); return result;
}
afterEach(() => { sessions.splice(0).forEach(project => project.dispose()); vi.useRealTimers(); });

it('keeps heartbeats and control delivery live while a state read exceeds the view lease',async()=>{
 vi.useFakeTimers();const initial=state();let release!:(value:ProjectState)=>void;
 const held=new Promise<ProjectState>(resolve=>release=resolve),reports:any[]=[],dispatch=vi.fn();
 let stateReads=0,acknowledged=false;
 const command={id:'during-slow-state',operation:{type:'playback',operation:{type:'pause'}},expiresAt:Date.now()+10000};
 const project=session(async<T>(path:string,body?:unknown)=>{
  if(path.startsWith('state')){stateReads++;return await held as T;}
  if(path==='studio/report'){reports.push(body);if((body as any).ack)acknowledged=true;return {command:acknowledged?null:command} as T;}
  return {} as T;
 },initial);
 const detach=project.attachView({clientId:'slow-state',read:()=>({revision:0,generation:'1',buildId:initial.buildId,documentRevision:0,locked:false,preview:{},playback:{playing:false}}) as StudioContext,dispatch});
 await vi.advanceTimersByTimeAsync(16020);
 expect(stateReads).toBe(1);expect(reports.length).toBeGreaterThan(3);expect(dispatch).toHaveBeenCalledTimes(1);
 expect(reports.some(r=>r.ack?.id===command.id)).toBe(true);expect(project.getSnapshot().connection).toBe('connected');
 detach();release(state(1));await vi.advanceTimersByTimeAsync(1);
 expect(project.getSnapshot().state!.document.revision).toBe(0);
});

it('keeps a failed heartbeat disconnected even when state reads succeed and reconnects without replaying edits', async () => {
  vi.useFakeTimers();
  let reportFails = true;
  const calls: string[] = [];
  const current = state();
  const project = session(async <T>(path: string) => {
    calls.push(path);
    if (path.startsWith('state')) return current as T;
    if (path === 'studio/report' && reportFails) throw new Error('Connection lost');
    return { command: null } as T;
  }, current);
  const playback = createPlaybackController({ duration: 2 }), local = createStudioSession(current.document, schema, current.buildId, playback);
  const stop = project.attachView({ clientId: 'tab', read: () => ({ ...local.read(), generation: '1', locked: false, preview: {} }), dispatch() {} });
  await vi.advanceTimersByTimeAsync(1000);
  expect(project.getSnapshot().connection).toBe('disconnected');
  expect(calls.filter(path => path === 'studio/report').length).toBeLessThan(10);
  reportFails = false;
  await project.reconnect();
  expect(project.getSnapshot().connection).toBe('connected');
  expect(calls.every(path => path.startsWith('state') || path.startsWith('studio/'))).toBe(true);
  stop(); local.dispose(); playback.dispose();
});

it('publishes authoritative snapshots and save state without accepting older responses', async () => {
  let current = state(1);
  const project = session(async <T>() => current as T);
  const observer = vi.fn(); project.subscribe(observer);
  expect(project.getSnapshot()).toMatchObject({ state: null, connection: 'connecting' });
  await project.refresh();
  expect(project.getSnapshot()).toMatchObject({ state: { document: { revision: 1 } }, connection: 'connected' });
  current = state(2);
  await project.request('batch', { expectedRevision: 1 });
  expect(project.getSnapshot()).toMatchObject({ state: { document: { revision: 2 } }, save: { phase: 'saved', savedRevision: 2 } });
  current = state(1); await project.refresh();
  expect(project.getSnapshot().state!.document.revision).toBe(2);
  expect(observer).toHaveBeenCalled();
  project.dispose();
  expect(project.getSnapshot().connection).toBe('closed');
  await expect(project.refresh()).rejects.toThrow(/closed/);
});

it('keeps the last saved state on disconnect, recovers on refresh, and never retries writes', async () => {
  let fail = false;
  const send = vi.fn(async () => { if (fail) throw new Error('Network unavailable'); return state(); });
  const project = session(send as StudioRequest);
  await project.refresh(); const before = project.getSnapshot().state;
  fail = true;
  await expect(project.refresh()).rejects.toThrow(/Network/);
  expect(project.getSnapshot()).toMatchObject({ state: before, connection: 'disconnected', error: expect.stringContaining('Network') });
  await expect(project.request('batch', {})).rejects.toThrow(/Network/);
  expect(send).toHaveBeenCalledTimes(3);
  expect(project.getSnapshot().save.phase).toBe('error');
  fail = false; await project.refresh();
  expect(project.getSnapshot().connection).toBe('connected');
  expect(project.getSnapshot().error).toBeUndefined();
  expect(project.getSnapshot().save.phase).toBe('error');
});

it('keeps snapshot identity stable across unchanged polling but publishes same-version diagnostics', async () => {
  const initial = state();
  let current = initial;
  const project = session(async <T>() => structuredClone(current) as T, initial);
  const observer = vi.fn(); project.subscribe(observer);
  const snapshot = project.getSnapshot();
  for (let i = 0; i < 20; i++) await project.refresh();
  expect(project.getSnapshot()).toBe(snapshot);
  expect(observer).not.toHaveBeenCalled();
  current = { ...initial, error: 'Source failed', sourceCurrent: false };
  await project.refresh();
  expect(observer).toHaveBeenCalledOnce();
  expect(project.getSnapshot().state?.error).toBe('Source failed');
});

it('reports and acknowledges view commands once, then detaches only the viewer', async () => {
  vi.useFakeTimers();
  const initial = state();
  const playback = createPlaybackController({ duration: 2 });
  const view = createStudioSession(initial.document, schema, initial.buildId, playback);
  const command = { id: 'seek', operation: { type: 'playback' as const, operation: { type: 'seek' as const, time: 1 } }, expiresAt: Date.now() + 10000 };
  const calls: Array<{ path: string; body: any }> = [];
  const project = session(async <T>(path: string, body?: unknown) => {
    calls.push({ path, body });
    return (path.startsWith('state') ? initial : path === 'studio/report' ? { command } : {}) as T;
  }, initial);
  const dispatch = vi.fn(request => { view.dispatch(request.operation); });
  let displayed:StudioContext['preview']['displayed'];
  const read = (): StudioContext => ({ ...view.read(), generation: '1', locked: false, preview: {displayed} });
  const detach = project.attachView({ clientId: 'viewer', read, dispatch });
  await vi.advanceTimersByTimeAsync(65);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(calls.some(call => call.body?.ack?.id === 'seek')).toBe(false);
  // Heartbeats continue while the target view is still preparing.
  expect(calls.filter(call=>call.path==='studio/report').length).toBeGreaterThan(1);
  displayed={buildId:initial.buildId,generation:'1',revision:initial.document.revision,time:1,draft:false};
  await vi.advanceTimersByTimeAsync(40);
  expect(calls.some(call => call.body?.ack?.id === 'seek'&&!call.body.ack.error)).toBe(true);
  expect(read().playback.time).toBe(1);
  detach(); detach(); await vi.advanceTimersByTimeAsync(100);
  expect(calls.filter(call => call.path === 'clients/release')).toHaveLength(1);
  expect(calls.some(call => /close|cancel|stop/.test(call.path))).toBe(false);
  const count = calls.length; await vi.advanceTimersByTimeAsync(100); expect(calls).toHaveLength(count);
  await project.refresh(); expect(project.getSnapshot().connection).toBe('connected');
  view.dispose(); playback.dispose();
});

it('acknowledges an already presented seek without waiting for the next heartbeat timer',async()=>{
  vi.useFakeTimers();const initial=state(),reports:any[]=[];
  const playback=createPlaybackController({duration:2}),local=createStudioSession(initial.document,schema,initial.buildId,playback);
  const command={id:'already-presented',operation:{type:'playback' as const,operation:{type:'seek' as const,time:0}},expiresAt:Date.now()+1000};
  const send=async<T>(path:string,body?:unknown)=>{if(path==='studio/report')reports.push(body);return(path.startsWith('state')?initial:path==='studio/report'?{command}:{})as T;};
  const project=createProjectSession({id:'slow-heartbeat',content,transport:createOperationTransport(send),initialState:initial,pollInterval:5000});sessions.push(project);
  const dispatch=vi.fn(request=>{local.dispatch(request.operation);});
  const stop=project.attachView({clientId:'tab',read:()=>({...local.read(),generation:'1',locked:false,preview:{displayed:{buildId:initial.buildId,generation:'1',revision:0,time:0,draft:false}}}),dispatch});
  await vi.advanceTimersByTimeAsync(1);
  expect(reports.some(report=>report.ack?.id===command.id&&!report.ack.error)).toBe(true);
  expect(dispatch).toHaveBeenCalledOnce();
  stop();local.dispose();playback.dispose();
});

it('retries a failed immediate frame acknowledgement without executing the seek again',async()=>{
  vi.useFakeTimers();const initial=state(),reports:any[]=[];let attempts=0;
  const playback=createPlaybackController({duration:2}),local=createStudioSession(initial.document,schema,initial.buildId,playback);
  const command={id:'lost-frame-ack',operation:{type:'playback' as const,operation:{type:'seek' as const,time:0}},expiresAt:Date.now()+10000};
  const project=session(async<T>(path:string,body:any)=>{
    if(path==='studio/report'){reports.push(body);if(body?.ack&&++attempts===1)throw new Error('Receipt network lost');}
    return(path.startsWith('state')?initial:path==='studio/report'?{command}:{})as T;
  },initial);
  const dispatch=vi.fn(request=>{local.dispatch(request.operation);});
  const stop=project.attachView({clientId:'tab',read:()=>({...local.read(),generation:'1',locked:false,preview:{displayed:{buildId:initial.buildId,generation:'1',revision:0,time:0,draft:false}}}),dispatch});
  await vi.advanceTimersByTimeAsync(1);expect(attempts).toBe(1);
  await vi.advanceTimersByTimeAsync(40);expect(attempts).toBeGreaterThanOrEqual(2);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(reports.filter(report=>report.ack).every(report=>report.ack.id===command.id&&!report.ack.error)).toBe(true);
  stop();local.dispose();playback.dispose();
});

it('serializes immediate acknowledgements behind pending reports and reads the latest snapshot at send time',async()=>{
  vi.useFakeTimers();const initial=state(),reports:any[]=[];let inflight=0,peak=0;
  const playback=createPlaybackController({duration:2}),local=createStudioSession(initial.document,schema,initial.buildId,playback);
  let displayed:StudioContext['preview']['displayed'];
  const command={id:'ordered-frame-ack',operation:{type:'playback' as const,operation:{type:'seek' as const,time:1}},expiresAt:Date.now()+10000};
  const project=session(async<T>(path:string,body:any)=>{
    if(path==='studio/report'){
      inflight++;peak=Math.max(peak,inflight);reports.push(body);
      await new Promise(resolve=>setTimeout(resolve,10));inflight--;
    }
    return(path.startsWith('state')?initial:path==='studio/report'?{command}:{})as T;
  },initial);
  const dispatch=vi.fn(request=>{local.dispatch(request.operation);});
  const stop=project.attachView({clientId:'tab',read:()=>({...local.read(),generation:'1',locked:false,preview:{displayed}}),dispatch});
  await vi.advanceTimersByTimeAsync(35);
  displayed={buildId:initial.buildId,generation:'1',revision:0,time:1,draft:false};
  await vi.advanceTimersByTimeAsync(65);
  expect(peak).toBe(1);expect(dispatch).toHaveBeenCalledOnce();
  expect(reports.some(report=>report.ack?.id===command.id&&report.state.preview.displayed?.time===1&&!report.ack.error)).toBe(true);
  stop();local.dispose();playback.dispose();
});

it('does not execute a command received after view detachment', async () => {
  vi.useFakeTimers();
  let reply!: (value: unknown) => void;
  const initial = state();
  const project = session(async <T>(path: string) => {
    if (path.startsWith('state')) return initial as T;
    if (path === 'studio/report') return await new Promise<unknown>(resolve => { reply = resolve; }) as T;
    return {} as T;
  }, initial);
  const playback = createPlaybackController({ duration: 2 });
  const view = createStudioSession(initial.document, schema, initial.buildId, playback);
  const dispatch = vi.fn();
  const detach = project.attachView({ clientId: 'gone', read: () => ({ ...view.read(), generation: '1', locked: false, preview: {} }), dispatch });
  await vi.advanceTimersByTimeAsync(1);
  detach();
  reply({ command: { id: 'late', operation: { type: 'select' }, expiresAt: Date.now() + 1000 } });
  await vi.advanceTimersByTimeAsync(1);
  expect(dispatch).not.toHaveBeenCalled();
  view.dispose(); playback.dispose();
});

it('binds HTTP edit origin to the connection rather than a supplied request body', async () => {
  const bodies: any[] = [];
  const fetcher = (async (_url, init) => { bodies.push(JSON.parse(init!.body as string)); return new Response(JSON.stringify(state())); }) as typeof fetch;
  const studio = createStudioTransport('/api', fetcher);
  const agent = createStudioTransport('/api', fetcher, 'agent');
  await studio.request('batch', { origin: 'agent', expectedRevision: 0 });
  await agent.request('batch', { origin: 'studio', expectedRevision: 0 });
  expect(bodies.map(body => body.origin)).toEqual(['studio', 'agent']);
});

it('preserves class transport methods and their receiver through the public facade', async () => {
  class Transport {
    current = { pending: 0, phase: 'idle' as const };
    closed = false;
    calls: string[] = [];
    async request<T>(path: string): Promise<T> { this.calls.push(path); return state() as T; }
    read() { return this.current; }
    subscribe(_listener: () => void) { this.calls.push('subscribe'); return () => { this.calls.push('unsubscribe'); }; }
    async flush() { this.calls.push('flush'); }
    async settle() { this.calls.push('settle'); }
    acknowledgeFailure() { this.calls.push('acknowledge'); }
    close() { this.closed = true; }
  }
  const transport = new Transport();
  const project = createProjectSession({ id: 'class', content, transport });
  const { read, subscribe, flush, settle, acknowledgeFailure } = project.transport;
  expect(read()).toBe(transport.current);
  const unsubscribe = subscribe(() => {});
  await flush(); await settle(); acknowledgeFailure(); unsubscribe();
  await project.refresh();
  expect(transport.calls).toEqual(['subscribe', 'subscribe', 'flush', 'settle', 'acknowledge', 'unsubscribe', 'state']);
  project.dispose(); expect(transport.closed).toBe(true);
});

it('ignores late reads of same-version status while accepting newer document versions', async () => {
  const responses: Array<(value: ProjectState) => void> = [];
  const project = session(async <T>() => new Promise<ProjectState>(resolve => responses.push(resolve)) as Promise<T>, state());
  const before = project.refresh(), after = project.refresh();
  await Promise.resolve();
  const current = { ...state(), error: 'Current diagnostic', preparing: true };
  responses[1](current); await after;
  responses[0](state()); expect(await before).toBe(current);
  expect(project.getSnapshot().state).toBe(current);
  const early = project.refresh(), later = project.refresh();
  await Promise.resolve();
  responses[3](current); await later;
  responses[2](state(1)); await early;
  expect(project.getSnapshot().state!.document.revision).toBe(1);
});

it('attaches before polling and fences each reconnect with a distinct ordered attachment', async () => {
  vi.useFakeTimers();
  const initial = state(), calls: Array<{ path: string; body: any }> = [];
  const project = session(async <T>(path: string, body?: unknown) => {
    calls.push({ path, body });
    return (path.startsWith('state') ? initial : path === 'studio/report' ? { command: null } : {}) as T;
  }, initial);
  const read = () => ({ revision: 0, generation: '1', buildId: initial.buildId, documentRevision: 0, locked: false, preview: {} }) as StudioContext;
  const view = { clientId: 'same-view', read, dispatch() {} };
  const first = project.attachView(view);
  await vi.advanceTimersByTimeAsync(1);
  expect(calls[0].path).toBe('studio/attach');
  const attached = calls[0].body;
  expect(calls.find(call => call.path === 'studio/report')!.body.attachmentId).toBe(attached.attachmentId);
  first();
  const second = project.attachView(view);
  await vi.advanceTimersByTimeAsync(1);
  const attachments = calls.filter(call => call.path === 'studio/attach').map(call => call.body);
  expect(attachments.map(value => value.attachmentEpoch)).toEqual([1, 2]);
  expect(attachments[1].attachmentId).not.toBe(attached.attachmentId);
  expect(calls.find(call => call.path === 'clients/release')!.body).toEqual(attached);
  second();
});

it('does not send state or command reports until attachment succeeds', async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  let rejectAttach = true;
  const project = session(async <T>(path: string) => {
    calls.push(path);
    if (path === 'studio/attach' && rejectAttach) throw new Error('Connection unavailable');
    return (path.startsWith('state') ? state() : { command: null }) as T;
  }, state());
  const detach = project.attachView({ clientId: 'retry', read: () => ({ generation: '1', preview: {} }) as StudioContext, dispatch() {} });
  await vi.advanceTimersByTimeAsync(1);
  expect(calls).toEqual(['studio/attach']);
  rejectAttach = false;
  await project.reconnect();
  expect(calls.slice(0, 3)).toEqual(['studio/attach', 'studio/attach', expect.stringMatching(/^state\?/)]);
  expect(calls).toContain('studio/report');
  detach();
});

it('keeps source polling live and fails a seek whose source changes before presentation',async()=>{
  vi.useFakeTimers();const initial=state();let remote=initial;
  const playback=createPlaybackController({duration:2}),view=createStudioSession(initial.document,schema,initial.buildId,playback);
  const command={id:'waiting-seek',operation:{type:'playback' as const,operation:{type:'seek' as const,time:1}},expiresAt:Date.now()+10000};
  const reports:any[]=[];
  const project=session(async <T>(path:string,body?:unknown)=>{
    if(path==='studio/report')reports.push(body);
    return (path.startsWith('state')?remote:path==='studio/report'?{command}:{}) as T;
  },initial);
  const dispatch=vi.fn(request=>{view.dispatch(request.operation);});
  const detach=project.attachView({clientId:'waiting',read:()=>({...view.read(),generation:'1',locked:false,preview:{}}),dispatch});
  await vi.advanceTimersByTimeAsync(40);expect(reports.some(report=>report.ack)).toBe(false);
  remote=state(0,'2');await vi.advanceTimersByTimeAsync(60);
  expect(project.getSnapshot().state?.generation).toBe('2');expect(dispatch).toHaveBeenCalledOnce();
  expect(reports.find(report=>report.ack)?.ack.error).toMatch(/not available|changed/);
  detach();view.dispose();playback.dispose();
});

it('keeps reporting a preparing play and acknowledges its actual failure or successful retry once',async()=>{
 vi.useFakeTimers();const initial=state(),calls:any[]=[];
 let command={id:'play-1',operation:{type:'playback' as const,operation:{type:'play' as const}},expiresAt:Date.now()+10000};
 const project=session(async <T>(path:string,body?:unknown)=>{calls.push({path,body});return (path.startsWith('state')?initial:path==='studio/report'?{command}:{}) as T;},initial);
 const playback=createPlaybackController({duration:2}),local=createStudioSession(initial.document,schema,initial.buildId,playback);
 const dispatch=vi.fn(request=>{local.dispatch(request.operation);});
 const stop=project.attachView({clientId:'tab',read:()=>({...local.read(),generation:'1',locked:false,preview:{}}),dispatch});
 await vi.advanceTimersByTimeAsync(120);
 expect(dispatch).toHaveBeenCalledTimes(1);expect(calls.filter(call=>call.path==='studio/report').length).toBeGreaterThan(2);
 expect(calls.some(call=>call.body?.ack)).toBe(false);
 playback.failed(new Error('resume timeout; click Play'));
 await vi.advanceTimersByTimeAsync(40);
 expect(calls.some(call=>call.body?.ack?.id==='play-1'&&/resume timeout/.test(call.body.ack.error))).toBe(true);
 // Startup succeeds before the margin but its acknowledgement arrives after it.
 command={...command,id:'play-2',expiresAt:Date.now()+650};await vi.advanceTimersByTimeAsync(40);
 expect(playback.read().view.error).toMatch(/resume timeout/);
 playback.started();await vi.advanceTimersByTimeAsync(40);
 expect(calls.some(call=>call.body?.ack?.id==='play-2'&&!call.body.ack.error)).toBe(true);
 expect(dispatch).toHaveBeenCalledTimes(2);stop();local.dispose();playback.dispose();
});

it('cancels an expired preparing play and retains its failure without reporting a late success',async()=>{
 vi.useFakeTimers();const initial=state(),calls:any[]=[];
 const command={id:'expiring-play',operation:{type:'playback' as const,operation:{type:'play' as const}},expiresAt:Date.now()+1000};
 const project=session(async <T>(path:string,body?:unknown)=>{calls.push({path,body});return (path.startsWith('state')?initial:path==='studio/report'?{command}:{}) as T;},initial);
 const playback=createPlaybackController({duration:2}),local=createStudioSession(initial.document,schema,initial.buildId,playback);
 const dispatch=vi.fn(request=>{local.dispatch(request.operation);});
 const stop=project.attachView({clientId:'tab',read:()=>({...local.read(),generation:'1',locked:false,preview:{}}),dispatch,playbackFailed:error=>playback.failed(error)});
 await vi.advanceTimersByTimeAsync(700);
 expect(playback.read().view).toMatchObject({playing:false,lastFailure:{operation:'play'}});
 expect(playback.read().view.error).toMatch(/控制请求/);expect(playback.read().view.starting).toBeUndefined();
 expect(calls.some(call=>call.body?.ack?.id===command.id&&/控制请求/.test(call.body.ack.error))).toBe(true);
 expect(dispatch).toHaveBeenCalledTimes(2);stop();local.dispose();playback.dispose();
});

it.each(['detach','supersede'])('cancels a preparing play on %s without acknowledging success',async kind=>{
 vi.useFakeTimers();const initial=state(),calls:any[]=[];
 let command:any={id:'pending-play',operation:{type:'playback',operation:{type:'play'}},expiresAt:Date.now()+10000};
 const project=session(async <T>(path:string,body?:unknown)=>{calls.push({path,body});return (path.startsWith('state')?initial:path==='studio/report'?{command}:{}) as T;},initial);
 const playback=createPlaybackController({duration:2}),local=createStudioSession(initial.document,schema,initial.buildId,playback);
 const cancelPlayback=vi.fn(()=>{playback.dispatch({type:'pause'});});
 const stop=project.attachView({clientId:'tab',read:()=>({...local.read(),generation:'1',locked:false,preview:{}}),dispatch:request=>{local.dispatch(request.operation as any);},cancelPlayback});
 await vi.advanceTimersByTimeAsync(60);expect(playback.read().view.starting).toBe(true);
 if(kind==='detach')stop();else {command=null;await vi.advanceTimersByTimeAsync(40);}
 expect(cancelPlayback).toHaveBeenCalledTimes(1);expect(playback.read().view).toMatchObject({playing:false});expect(playback.read().view.starting).toBeUndefined();
 expect(calls.some(call=>call.body?.ack?.id==='pending-play'&&!call.body.ack.error)).toBe(false);
 stop();local.dispose();playback.dispose();
});

it.each(['revision','buildId','documentRevision'] as const)('rejects a control when %s changes after the reported snapshot',async field=>{
 vi.useFakeTimers();const initial=state(),reports:any[]=[];
 const playback=createPlaybackController({duration:2}),local=createStudioSession(initial.document,schema,initial.buildId,playback);
 let context={...local.read(),generation:'1',locked:false,preview:{}};
 const key={revision:'expectedRevision',buildId:'expectedBuildId',documentRevision:'expectedDocumentRevision'}[field];
 const command={id:'stale-control',operation:{type:'playback',operation:{type:'pause'}},expiresAt:Date.now()+5000,[key]:context[field]};
 const project=session(async <T>(path:string,body?:unknown)=>{
  if(path==='studio/report'){reports.push(body);context={...context,[field]:field==='buildId'?'new-build':Number(context[field])+1};return {command} as T;}
  return (path.startsWith('state')?initial:{}) as T;
 },initial);
 const dispatch=vi.fn(),stop=project.attachView({clientId:'tab',read:()=>context,dispatch});
 await vi.advanceTimersByTimeAsync(40);
 expect(dispatch).not.toHaveBeenCalled();expect(reports.some(report=>/changed/i.test(report.ack?.error??''))).toBe(true);
 stop();local.dispose();playback.dispose();
});
