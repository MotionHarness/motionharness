// @vitest-environment jsdom
import { StrictMode, createRef, useState } from 'react';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { applyCompositionBatch } from '@motionharness/core/composition-commands';
import { editCompositionMarkers } from '@motionharness/core/composition-markers';
import { Studio, type StudioHandle } from '../src/studio/CompositionStudio.js';
import { createProjectSession, type ProjectState, type ProjectSession, type StudioContext, type ProjectContent, type PreparedComposition, type ProjectView } from '../src/studio/project-session.js';
import { createOperationTransport, type StudioTransport, type StudioRequestOptions } from '../src/studio/transport.js';
import * as playbackModule from '../src/studio/playback.js';
import { directRuntime } from './fixtures/work-runtime.js';

const projects: ProjectSession[] = [];
function fixture(name = 'embedded', standard = false) {
  const Child=defineComponent({id:`${name}-child`,parameters:{},component:()=>null});
  const component = defineComponent({ id: name, parameters: { caption: field.text({ label: 'Caption', default: name }), ...(standard?{child:field.component({label:'Child',component:Child})}:{}) }, component: ({ caption }) => <div>{caption}</div>,
    ...(standard ? {controls: {quick: {label: 'Quick template controls', placement: 'standard' as const, parameters: ['caption'], component: () => <p>All template adjustments</p>}}} : {}),
  });
  const composition = defineComposition({ id: name, component, width: 320, height: 180, duration: 2, fps: 30 });
  const schema = discoverComposition(composition);
  let current: ProjectState = { document: createCompositionDocument(schema), schema, buildId: name, generation: '1', styles: [], sourceAssets: [], assets: [], history: { revision: 0, cursor: null, entries: [] }, sourceCurrent: true };
  const calls: Array<{ path: string; body: any }> = [];
  let intercept: ((path: string, body?: unknown) => Promise<unknown> | undefined) | undefined;
  const disposeBuild = vi.fn(), activateBuild = vi.fn();
  const loadBuild = vi.fn(async () => ({ runtime: directRuntime(composition), activate: activateBuild, dispose: disposeBuild }));
  const project = createProjectSession({ id: name, pollInterval: 50, content: {
    loadBuild, assetUrl: reference => `https://assets.invalid/${reference.$asset}`,
    downloadProject: async () => new Blob(['archive']), exportArtifactUrl: id => `https://exports.invalid/${id}`,
  }, transport: createOperationTransport(async <T,>(path: string, body?: unknown) => {
    calls.push({ path, body });
    const intercepted = intercept?.(path, body);
    if (intercepted !== undefined) return await intercepted as T;
    if (path.startsWith('state')) return current as T;
    if (path === 'studio/report') return { command: null } as T;
    if (path === 'agent-sync') return { enabled: false, agents: [] } as T;
    if (path === 'studio/preferences') {
      current = {...current,uiPreferences:{theme:'light',...current.uiPreferences,...body as object}};
      return current.uiPreferences as T;
    }
    if (path === 'markers') {
      current = { ...current, document: editCompositionMarkers(current.document, schema, body as Parameters<typeof editCompositionMarkers>[2]) };
      return current as T;
    }
    if (path === 'batch') {
      current = { ...current, document: applyCompositionBatch(current.document, schema, body as Parameters<typeof applyCompositionBatch>[2]) };
      return current as T;
    }
    return {} as T;
  }) });
  projects.push(project);
  return { project, composition, calls, disposeBuild, activateBuild, loadBuild, read: () => current, set: (next: ProjectState) => { current = next; }, intercept: (next: typeof intercept) => { intercept = next; } };
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve(), load: async () => [], check: () => true, add() {}, delete() {} } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(async () => {
  cleanup(); await Promise.resolve();
  projects.splice(0).forEach(project => project.dispose());
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

it('retries the failed playback from the Pro monitor and retains diagnostics until playback succeeds',async()=>{
 const create=playbackModule.createPlaybackController;
 let playback!:ReturnType<typeof create>;
 vi.spyOn(playbackModule,'createPlaybackController').mockImplementation((...args)=>playback=create(...args));
 const f=fixture('playback-retry'),ref=createRef<StudioHandle>();
 const view=render(<Studio ref={ref} project={f.project} locale="en"/>),ui=within(view.container);
 await waitFor(()=>expect(ref.current).not.toBeNull());
 act(()=>playback.failed(new Error('Audio device unavailable')));
 expect(ui.getByRole('alert').textContent).toContain('Audio device unavailable');
 fireEvent.click(ui.getByRole('button',{name:'Retry preview'}));
 await waitFor(()=>expect(playback.read().view.playing).toBe(true));
 expect(playback.read().view.error).toBe('Audio device unavailable');
 act(()=>playback.started());
 expect(ui.queryByRole('alert')).toBeNull();
});

it('shows initial build failures in the shared recovery surface and retries without an active scene',async()=>{
 const f=fixture('startup-retry'),ref=createRef<StudioHandle>();
 f.loadBuild.mockRejectedValueOnce(new Error('Initial build failed\nStartup diagnostic'));
 const view=render(<Studio ref={ref} project={f.project} locale="en"/>),ui=within(view.container);
 await waitFor(()=>expect(ui.getByRole('alert').textContent).toContain('Initial build'));
 expect(view.container.querySelector('.studio-project-startup [data-monitor-state="error"]')).toBeTruthy();
 expect(view.container.querySelector('.studio-preview-loading')).toBeNull();
 expect(view.container.querySelector('details pre')?.textContent).toContain('Startup diagnostic');
 fireEvent.click(ui.getByRole('button',{name:'Retry'}));
 await waitFor(()=>expect(ref.current).not.toBeNull());
 expect(ui.queryByRole('alert')).toBeNull();expect(f.loadBuild).toHaveBeenCalledTimes(2);
});

it('mounts curated Pro controls independently of selection and keeps them out of the property inspector',async()=>{
 const f=fixture('quick-controls-routing',true),ref=createRef<StudioHandle>();
 const view=render(<Studio ref={ref} project={f.project} locale="en"/>);
 await waitFor(()=>expect(ref.current).not.toBeNull());
 const ui=within(view.container);
 expect(ui.queryByText('All template adjustments')).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'Controls 自定义控件'}));
 expect(ui.getByText('All template adjustments')).toBeTruthy();
 act(()=>ref.current!.dispatch({type:'select',instances:[Object.keys(f.read().document.instances).find(id=>id!==f.read().document.rootInstanceId)!]}));
 expect(ui.getByText('All template adjustments')).toBeTruthy();
 fireEvent.click(ui.getByRole('button',{name:'Props 属性'}));
 expect(ui.queryByText('All template adjustments')).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'Global 全局调整'}));
 expect(ui.queryByText('All template adjustments')).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'Controls 自定义控件'}));
 expect(ui.getByText('All template adjustments')).toBeTruthy();
});

it('mounts without page metadata, reports context, delegates project actions and scopes keyboard controls', async () => {
  const f = fixture(); const ref = createRef<StudioHandle>(); const context = vi.fn<(context: StudioContext) => void>(); const action = vi.fn();
  const view = render(<><aside><button data-testid="chat-button">Chat action</button><textarea aria-label="Chat input" /></aside><section style={{ width: 900, height: 600 }}><Studio ref={ref} project={f.project} locale="en" onContextChange={context} onProjectAction={action} /></section></>);
  await waitFor(() => expect(ref.current).not.toBeNull());
  expect(document.querySelector('meta[name="mh-api"]')).toBeNull();
  const root = view.container.querySelector<HTMLElement>('[data-mh-studio]')!;
  expect(root.querySelector('[data-studio-shell]')).not.toBeNull();
  expect(root.querySelector('[data-studio-portal]')).not.toBeNull();
  expect(context).toHaveBeenCalled();
  act(() => ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 0.75 } }));
  expect(ref.current!.getContext().playback.time).toBe(0.75);
  expect(() => ref.current!.dispatch({ type: 'select', instances: [] }, { expectedBuildId: 'outdated' })).toThrow(/changed/);
  fireEvent.keyDown(within(view.container).getByTestId('chat-button'), { key: 'Delete', code: 'Delete' });
  fireEvent.keyDown(within(view.container).getByLabelText('Chat input'), { key: 'z', code: 'KeyZ', ctrlKey: true });
  expect(f.calls.some(call => ['undo', 'batch'].includes(call.path))).toBe(false);
  expect(root.textContent).toContain('embedded');
  view.unmount(); await waitFor(() => expect(f.disposeBuild).toHaveBeenCalled());
  expect(ref.current).toBeNull();
  expect(f.calls.some(call => call.path === 'clients/release')).toBe(true);
  expect(f.calls.some(call => /close|cancel|stop/.test(call.path))).toBe(false);
  await expect(f.project.refresh()).resolves.toBeTruthy();
  expect(document.querySelector('[data-studio-portal]')).toBeNull();
});

it.each([false, true])('deletes a timeline selection before and during marker hover (curated controls=%s)', async standard => {
  const f = fixture('marker-deletion', standard), ref = createRef<StudioHandle>();
  const initial = f.read();
  f.set({ ...initial, document: editCompositionMarkers(initial.document, initial.schema, {
    operation: 'upsert', expectedRevision: initial.document.revision,
    markers: [{ id: 'first', start: 0.25, label: 'First' }, { id: 'second', start: 0.5, label: 'Second' }, { id: 'third', start: 1, label: 'Third' }, { id: 'fourth', start: 1.5, label: 'Fourth' }],
  }) });
  const view = render(<Studio ref={ref} project={f.project} locale="en" />);
  await waitFor(() => expect(ref.current).not.toBeNull());
  const timeline = view.container.querySelector<HTMLElement>('.studio-timeline')!;
  act(() => ref.current!.dispatch({ type: 'select', markers: [{ id: 'first' }, { id: 'second' }] }));
  timeline.focus();
  fireEvent.keyDown(document.activeElement!, { key: 'Delete' });
  await waitFor(() => expect(f.read().document.timeMarkers?.first).toBeUndefined());
  act(() => ref.current!.dispatch({ type: 'select', markers: [{ id: 'third' }, { id: 'fourth' }] }));
  timeline.focus();
  fireEvent.pointerEnter(view.container.querySelector('.studio-time-marker[data-time-marker-id="third"]')!);
  // Hovering opens the marker's own card; no information popover takes over.
  expect(view.container.querySelector('[aria-label="AI marker information"]')).toBeNull();
  expect(document.activeElement).toBe(timeline);
  fireEvent.keyDown(document.activeElement!, { key: 'Backspace' });
  await waitFor(() => expect(f.read().document.timeMarkers).toBeUndefined());
  expect(f.calls.filter(call => call.path === 'markers').map(call => call.body.ids)).toEqual([['first', 'second'], ['third', 'fourth']]);
});

it('restores marker selection after a drag publishes the saved project document', async () => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent {pointerId = 1;});
  const f = fixture('marker-drag-publication'), ref = createRef<StudioHandle>(), initial = f.read();
  f.set({...initial, document:editCompositionMarkers(initial.document,initial.schema,{
    operation:'upsert',expectedRevision:0,markers:[{id:'cut',start:.25,label:'Cut'}],
  })});
  const view = render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(()=>expect(ref.current).not.toBeNull());
  const flag = view.container.querySelector('.studio-time-marker[data-time-marker-id="cut"]')!;
  fireEvent.pointerDown(flag,{button:0,clientX:50});
  await act(async()=>new Promise(resolve=>setTimeout(resolve,220)));
  fireEvent.pointerUp(window,{clientX:70});
  await waitFor(()=>expect(f.calls.filter(call=>call.path==='markers')).toHaveLength(1));
  const at=f.read().document.timeMarkers!.cut.start;
  expect(at).toBeGreaterThan(.25);
  await waitFor(()=>expect(ref.current!.getContext().selection.markers).toEqual([{id:'cut',occurrenceTime:at}]));
  expect(view.container.querySelector('.studio-time-marker[data-dragging]')).toBeNull();
});

it('uses prop-controlled locale and theme without mutating sibling Studio or browser preferences', async () => {
  const a = fixture('first'), b = fixture('second'); const refA = createRef<StudioHandle>(), refB = createRef<StudioHandle>();
  localStorage.setItem('mh.studio.theme', 'dark'); const lang = document.documentElement.lang;
  const view = render(<><Studio ref={refA} project={a.project} locale="en" theme="light" /><Studio ref={refB} project={b.project} locale="zh-CN" theme="dark" /></>);
  await waitFor(() => { expect(refA.current).not.toBeNull(); expect(refB.current).not.toBeNull(); });
  const roots = view.container.querySelectorAll('[data-mh-studio]');
  expect(roots[0].querySelector('[data-studio-shell]')?.getAttribute('data-studio-theme')).toBe('light');
  expect(roots[0].querySelector('[data-studio-portal]')?.getAttribute('data-studio-theme')).toBe('light');
  expect(roots[1].querySelector('[data-studio-portal]')?.getAttribute('data-studio-theme')).toBe('dark');
  expect(localStorage.getItem('mh.studio.theme')).toBe('dark');
  expect(document.documentElement.lang).toBe(lang);
  act(() => refA.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 1 } }));
  expect(refB.current!.getContext().playback.time).toBe(0);
});

it('ignores the legacy global marker default and retains only an individually enabled request',async()=>{
 const f=fixture('per-request-policy');f.set({...f.read(),uiPreferences:{theme:'dark',markerDefaultOnResolve:'keep'}});
 const view=render(<Studio project={f.project} locale="zh-CN"/>);
 await waitFor(()=>expect(view.container.querySelector('[data-telemetry-id="dock.notes"]')).toBeTruthy());
 const compose=view.getByRole('textbox',{name:'写给 Agent 的修改要求'});
 fireEvent.focus(compose);fireEvent.change(compose,{target:{value:'Keep this request'}});
 let keep=await view.findByRole('checkbox',{name:'保留'});expect(keep.getAttribute('aria-checked')).toBe('false');fireEvent.click(keep);fireEvent.keyDown(compose,{key:'Enter'});
 await waitFor(()=>expect(Object.values(f.read().document.timeMarkers??{})).toHaveLength(1));
 expect(Object.values(f.read().document.timeMarkers!)[0].onResolve).toBe('keep');
 fireEvent.focus(compose);fireEvent.change(compose,{target:{value:'Resolve this next request'}});
 keep=await view.findByRole('checkbox',{name:'保留'});await waitFor(()=>expect(keep.getAttribute('aria-checked')).toBe('false'));fireEvent.keyDown(compose,{key:'Enter'});
 await waitFor(()=>expect(Object.values(f.read().document.timeMarkers??{})).toHaveLength(2));
 expect(Object.values(f.read().document.timeMarkers!).find(marker=>marker.notes==='Resolve this next request')?.onResolve).toBe('delete');
 expect(f.calls.filter(call=>call.path==='studio/preferences')).toHaveLength(0);
 expect(view.container.querySelector('[data-studio-shell]')?.getAttribute('data-studio-theme')).toBe('dark');
 fireEvent.click(view.container.querySelector('[data-telemetry-id="dock.notes"]')!);fireEvent.click(await view.findByRole('button',{name:'AI 标记设置'}));
 expect(view.queryByRole('combobox',{name:'新建标记默认处理方式'})).toBeNull();
});

it('switches project connections, releases old viewing resources and can remount the same connection', async () => {
  const a = fixture('a'), b = fixture('b'); const ref = createRef<StudioHandle>();
  const view = render(<Studio ref={ref} project={a.project} />);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('a'));
  view.rerender(<Studio ref={ref} project={b.project} />);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('b'));
  expect(a.disposeBuild).toHaveBeenCalled();
  expect(a.project.getSnapshot().connection).toBe('connected');
  view.unmount();
  const again = render(<Studio ref={ref} project={a.project} />);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('a'));
  again.unmount();
});

it('survives React StrictMode reconnects without closing the injected project session', async () => {
  const f = fixture('strict'); const ref = createRef<StudioHandle>();
  const view = render(<StrictMode><Studio ref={ref} project={f.project} /></StrictMode>);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('strict'));
  act(() => ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 0.5 } }));
  expect(ref.current!.getContext().playback.time).toBe(0.5);
  view.unmount();
  await expect(f.project.refresh()).resolves.toBeTruthy();
});

it('does not feed unchanged contexts back through a parent that stores them in state', async () => {
  const f = fixture('context-feedback'), ref = createRef<StudioHandle>(), contexts = vi.fn();
  function Workbench() {
    const [context, setContext] = useState<StudioContext>();
    return <><output>{context?.buildId}</output><Studio ref={ref} project={f.project} onContextChange={next => { contexts(next); setContext(next); }} /></>;
  }
  render(<Workbench />);
  await waitFor(() => expect(ref.current?.getContext().preview.displayed?.buildId).toBe('context-feedback'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
  const count = contexts.mock.calls.length;
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
  expect(contexts).toHaveBeenCalledTimes(count);
  act(() => { ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 0.5 } }); });
  await waitFor(() => expect(contexts.mock.lastCall?.[0].playback.time).toBe(0.5));
});

it('retries a transient build preparation failure even when the saved snapshot is unchanged', async () => {
  const f = fixture('retry-update'), ref = createRef<StudioHandle>();
  const view = render(<Studio ref={ref} project={f.project} />);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('retry-update'));
  vi.useFakeTimers();
  f.loadBuild.mockRejectedValueOnce(new Error('Temporary stylesheet outage'));
  f.set({ ...f.read(), generation: '2', buildId: 'updated' });
  await act(async () => { await f.project.refresh(); });
  expect(view.container.textContent).toContain('Temporary stylesheet outage');
  expect(ref.current!.getContext().buildId).toBe('retry-update');
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(ref.current?.getContext().buildId).toBe('updated');
  expect(f.loadBuild).toHaveBeenCalledTimes(3);
  expect(view.container.textContent).not.toContain('Temporary stylesheet outage');
  expect(f.calls.filter(call => ['batch', 'edit'].includes(call.path))).toHaveLength(0);
});

it('bounds failed update retries, allows an explicit retry and stops work after unmount', async () => {
  const f = fixture('retry-limit'), ref = createRef<StudioHandle>();
  const view = render(<Studio ref={ref} project={f.project} />);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('retry-limit'));
  vi.useFakeTimers();
  f.loadBuild.mockRejectedValue(new Error('Build unavailable'));
  f.set({ ...f.read(), generation: '2', buildId: 'retry-result' });
  await act(async () => { await f.project.refresh(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(f.loadBuild).toHaveBeenCalledTimes(5);
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(f.loadBuild).toHaveBeenCalledTimes(5);
  f.loadBuild.mockResolvedValue({ runtime: directRuntime(f.composition), activate: f.activateBuild, dispose: f.disposeBuild });
  await act(async () => { fireEvent.click(view.container.querySelector('[data-telemetry-id="monitor.retry"]')!); });
  expect(ref.current?.getContext().buildId).toBe('retry-result');
  expect(f.loadBuild).toHaveBeenCalledTimes(6);
  f.loadBuild.mockRejectedValue(new Error('Build unavailable again'));
  f.set({ ...f.read(), generation: '3', buildId: 'detached' });
  await act(async () => { await f.project.refresh(); });
  expect(f.loadBuild).toHaveBeenCalledTimes(7);
  view.unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(f.loadBuild).toHaveBeenCalledTimes(7);
});

it('starts fresh publication after StrictMode reconnects while a newer snapshot is preparing', async () => {
  const f = fixture('strict-newer'), ref = createRef<StudioHandle>();
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  f.loadBuild.mockImplementationOnce(async () => { await gate; return { runtime: directRuntime(f.composition), activate: f.activateBuild, dispose: f.disposeBuild }; });
  render(<StrictMode><Studio ref={ref} project={f.project} /></StrictMode>);
  await waitFor(() => expect(f.loadBuild).toHaveBeenCalledOnce());
  f.set({ ...f.read(), generation: '2', buildId: 'latest' });
  await act(async () => { await f.project.refresh(); finish(); });
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('latest'));
});

it('does not republish late mutation diagnostics or locks rejected by the project cache', async () => {
  const f = fixture('late-receipt'), ref = createRef<StudioHandle>();
  f.set({ ...f.read(), undoHistory: { undo: 1, redo: 0 } });
  let finish!: (state: ProjectState) => void;
  f.intercept(path => path === 'undo' ? new Promise<ProjectState>(resolve => { finish = resolve; }) : undefined);
  const view = render(<Studio ref={ref} project={f.project} />);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('late-receipt'));
  fireEvent.click(view.container.querySelector('[data-telemetry-id="toolbar.undo"]')!);
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  const stale = { ...f.read(), document: { ...f.read().document, revision: 1 }, error: 'Stale diagnostic', historyOperation: { kind: 'restore' } };
  f.set({ ...stale, error: undefined, historyOperation: undefined });
  await act(async () => { await f.project.refresh(); });
  expect(ref.current!.getContext()).toMatchObject({ documentRevision: 1, locked: false });
  await act(async () => { finish(stale); });
  expect(f.project.getSnapshot().state!.historyOperation).toBeUndefined();
  expect(ref.current!.getContext()).toMatchObject({ documentRevision: 1, locked: false });
  expect(view.container.textContent).not.toContain('Stale diagnostic');
  await act(async () => { await f.project.refresh(); });
  expect(ref.current!.getContext().locked).toBe(false);
});

it('still displays a newer mutation receipt before a custom adapter updates its cache', async () => {
  const f = fixture('newer-receipt'), ref = createRef<StudioHandle>();
  f.set({ ...f.read(), undoHistory: { undo: 1, redo: 0 } });
  const receipt = { ...f.read(), document: { ...f.read().document, revision: 1 } };
  const project: ProjectSession = { ...f.project, transport: { ...f.project.transport,
    request: async <T,>(path: string, body?: unknown, options?: StudioRequestOptions) => path === 'undo' ? receipt as T : f.project.transport.request<T>(path, body, options),
  } };
  const view = render(<Studio ref={ref} project={project} />);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('newer-receipt'));
  fireEvent.click(view.container.querySelector('[data-telemetry-id="toolbar.undo"]')!);
  await waitFor(() => expect(ref.current?.getContext().documentRevision).toBe(1));
  expect(f.project.getSnapshot().state!.document.revision).toBe(0);
});

it('retains the receiver of class project, transport and content adapters', async () => {
  const f = fixture('class-adapter'), ref = createRef<StudioHandle>();
  class Content implements ProjectContent {
    constructor(readonly target: ProjectContent) {}
    loadBuild(state: ProjectState, options: Parameters<ProjectContent['loadBuild']>[1]): Promise<PreparedComposition> { return this.target.loadBuild(state, options); }
    assetUrl(reference: Parameters<ProjectContent['assetUrl']>[0]) { return this.target.assetUrl(reference); }
    downloadProject() { return this.target.downloadProject(); }
    exportArtifactUrl(id: string) { return this.target.exportArtifactUrl(id); }
  }
  class Transport implements StudioTransport {
    constructor(readonly target: StudioTransport) {}
    request<T>(path: string, body?: unknown, options?: StudioRequestOptions): Promise<T> { return this.target.request<T>(path, body, options); }
    read() { return this.target.read(); }
    subscribe(listener: () => void) { return this.target.subscribe(listener); }
    flush() { return this.target.flush(); }
    settle() { return this.target.settle(); }
    acknowledgeFailure() { this.target.acknowledgeFailure(); }
    close() { this.target.close(); }
  }
  class Project implements ProjectSession {
    readonly content: Content;
    readonly transport: Transport;
    readonly id: string;
    constructor(readonly target: ProjectSession) { this.id = target.id; this.content = new Content(target.content); this.transport = new Transport(target.transport); }
    request<T>(path: string, body?: unknown, options?: StudioRequestOptions): Promise<T> { return this.target.request<T>(path, body, options); }
    getSnapshot() { return this.target.getSnapshot(); }
    subscribe(listener: () => void) { return this.target.subscribe(listener); }
    refresh() { return this.target.refresh(); }
    reconnect() { return this.target.reconnect(); }
    createClientId() { return this.target.createClientId(); }
    attachView(value: ProjectView) { return this.target.attachView(value); }
    dispose() { this.target.dispose(); }
  }
  const project = new Project(f.project);
  render(<Studio ref={ref} project={project} />);
  await waitFor(() => expect(ref.current?.getContext().buildId).toBe('class-adapter'));
  act(() => { ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 0.5 } }); });
  expect(ref.current!.getContext().playback.time).toBe(0.5);
  await expect(ref.current!.prepareProjectAction()).resolves.toBeUndefined();
  const hash = 'a'.repeat(64);
  const fetchAsset = vi.fn(async () => { throw new Error('Asset fixture unavailable'); });
  vi.stubGlobal('fetch', fetchAsset);
  f.set({ ...f.read(), generation: '2', buildId: 'class-asset', sourceAssets: [{ $asset: hash, kind: 'image', name: 'fixture.png' }] });
  await act(async () => { await project.refresh(); });
  await waitFor(() => expect(fetchAsset).toHaveBeenCalledWith(`https://assets.invalid/${hash}`, expect.objectContaining({ signal: expect.any(AbortSignal) })));
});

it('keeps Studio mounted through a narrow canvas measurement and fits when layout recovers',async()=>{
 const resize=new Set<()=>void>();
 vi.stubGlobal('ResizeObserver',class{constructor(private callback:()=>void){resize.add(callback);}observe(){}unobserve(){}disconnect(){resize.delete(this.callback);}});
 let canvasWidth=20;
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockImplementation(function(this:HTMLElement){return this.classList.contains('studio-canvas-mount')?canvasWidth:1200;});
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(600);
 const f=fixture('responsive-markers',true),ref=createRef<StudioHandle>();
 const ui=render(<Studio ref={ref} project={f.project} locale="en"/>);
 await waitFor(()=>expect(ref.current).not.toBeNull());
 act(()=>{for(const callback of [...resize])callback();});
 expect(ui.getByRole('button',{name:/^Pick marker/})).toBeTruthy();
 canvasWidth=800;act(()=>{for(const callback of [...resize])callback();});
 expect(ref.current!.getContext().viewport.scale).toBeGreaterThan(1);
 expect(ui.getByRole('button',{name:/^Pick marker/})).toBeTruthy();
});

it('classifies offline startup failures as connection loss and invokes projectRecovery.reopen on retry',async()=>{
 const f=fixture('startup-offline'),ref=createRef<StudioHandle>();
 f.loadBuild.mockRejectedValueOnce(new TypeError('Failed to fetch'));
 const reopen=vi.fn(async()=>{});
 const view=render(<Studio ref={ref} project={f.project} projectRecovery={{pending:false,reopen}} locale="en"/>),ui=within(view.container);
 await waitFor(()=>expect(ui.getByRole('alert').textContent).toContain('Studio could not connect to the local project'));
 expect(view.container.querySelector('.studio-project-startup .studio-startup-card')).toBeTruthy();
 expect(ui.getAllByRole('listitem')).toHaveLength(2);
 fireEvent.click(ui.getByRole('button',{name:'Check again'}));
 await waitFor(()=>expect(reopen).toHaveBeenCalledTimes(1));
 await waitFor(()=>expect(ref.current).not.toBeNull());
 expect(ui.queryByRole('alert')).toBeNull();
});
