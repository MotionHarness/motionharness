// @vitest-environment jsdom
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineAudioComponent, defineComponent, defineComposition, discoverComposition, field, type InstanceReference } from '@motionharness/sdk';
import { applyCompositionBatch } from '@motionharness/core/composition-commands';
import { createCompositionDocument } from '@motionharness/core/composition';
import { Studio, type StudioHandle } from '../src/studio/CompositionStudio.js';
import { createProjectSession, type ProjectSession, type ProjectState } from '../src/studio/project-session.js';
import { createOperationTransport } from '../src/studio/transport.js';
import { directRuntime } from './fixtures/work-runtime.js';

const referenceAudio = 'UklGRoQAAABXQVZFZm10IBAAAAABAAEAgLsAAAB3AQACABAAZGF0YWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const projects: ProjectSession[] = [];
beforeEach(() => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1; });
  for (const proto of [HTMLElement.prototype, SVGElement.prototype]) for (const name of ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture']) Object.defineProperty(proto, name, { configurable: true, value: vi.fn(() => false) });
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({x:0,y:0,left:0,top:0,right:1200,bottom:800,width:1200,height:800,toJSON:()=>({})});
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve(), load: async () => [], check: () => true, add() {}, delete() {} } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('studio-timeline-scroll') ? 180 : 800;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(10000);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.classList.contains('studio-timeline-rows') ? 32 - (this.closest('.studio-timeline-scroll')?.scrollTop ?? 0) : 0;
    return { x: 0, y: top, left: 0, top, right: 1200, bottom: top + 800, width: 1200, height: 800, toJSON: () => ({}) };
  });
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
    const style = computedStyle(element);
    if (element.classList.contains('studio-timeline-scroll')) Object.defineProperty(style, 'overflowY', { value: 'auto' });
    return style;
  });
});
afterEach(() => { cleanup(); projects.splice(0).forEach(project => project.dispose()); vi.restoreAllMocks(); vi.unstubAllGlobals(); for(const proto of [HTMLElement.prototype,SVGElement.prototype]) for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture']) delete (proto as any)[name]; delete (HTMLElement.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView; });

function fixture(standard: boolean, animated = false, count = 4, withAudio = false) {
  const Box = defineComponent({ id: 'box', parameters: animated ? {
    x: field.number({ label: 'Horizontal position', default: 0, animatable: true,
      defaultAnimation: { keyframes: [{ time: 15, value: 0 }, { time: 20, value: 100 }] } }),
    opacity: field.number({label:'Opacity',default:1,animatable:true,defaultAnimation:{keyframes:[{time:15,value:1},{time:20,value:.5}]}}),
  } : {}, component: () => null });
  const Sound = defineAudioComponent({ id: 'reference-audio', asset: { $asset: '62cb62f908dda3d5e75781db340f89ccac66add9c9c20aa877ae1ef04297ac2b', kind: 'audio', name: 'reference.wav' } });
  const Root = defineComponent({ id: 'root', parameters: {
    ...(withAudio ? { sound: field.component({ label: 'Reference audio', component: Sound }) } : {}),
    boxes: field.componentList({ label: 'Boxes', component: Box, initialItems: Array.from({ length: count }, () => ({})) }),
  }, component: () => null, ...(standard ? { controls: { quick: { label: 'Quick', placement: 'standard' as const, parameters: [], component: () => <p>Quick controls</p> } } } : {}) });
  const composition = defineComposition({ id: 'canvas-navigation', component: Root, width: 1200, height: 800, duration: 30, fps: 30 });
  const schema = discoverComposition(composition), document = createCompositionDocument(schema);
  let state: ProjectState = { document, schema, buildId: 'test', generation: '1', styles: [], assets: [], sourceAssets: [], sourceCurrent: true, history: { revision: 0, cursor: null, entries: [] } };
  const calls: {path: string; body?: any}[] = [];
  const project = createProjectSession({ id: 'canvas-navigation', pollInterval: 60000,
    transport: createOperationTransport(async <T,>(path: string, body?: unknown) => { calls.push({path, body}); if(path==='batch'){state={...state,document:applyCompositionBatch(state.document,schema,body as Parameters<typeof applyCompositionBatch>[2])};return state as T;} return (path.startsWith('state') ? state : path === 'studio/report' ? { command: null } : {}) as T; }),
    content: { loadBuild: async () => ({ runtime: directRuntime(composition), activate() {}, dispose() {} }), assetUrl: () => 'data:audio/wav;base64,' + referenceAudio, downloadProject: async () => new Blob(), exportArtifactUrl: () => '' },
  });
  projects.push(project);
  return { project, document, calls, ids: (document.instances[document.rootInstanceId].values.boxes as InstanceReference[]).map(ref => ref.$instance) };
}

function timelineOf(container: HTMLElement) { return container.querySelector<HTMLElement>('.studio-timeline-mode > fieldset .studio-timeline')!; }
function toggleCurve(container: HTMLElement) { fireEvent.click(container.querySelector<HTMLButtonElement>('.studio-transport-curves')!); }
function searchTimeline(timeline: HTMLElement, query: string) {
  const ui = within(timeline);
  fireEvent.click(ui.getByRole('button', { name: 'Search layers' }));
  const input = within(document.body).getByRole('textbox', { name: 'Search layers or properties' });
  fireEvent.change(input, { target: { value: query } });
  fireEvent.keyDown(input, { key: 'Enter' });
}
function rowsOf(container: HTMLElement) { return [...container.querySelectorAll<HTMLElement>('[data-timeline-row-id]')].map(row => row.dataset.timelineRowId); }

it('keeps one timeline and active search/filter controls while switching the right-hand display', async () => {
  const f = fixture(false, true), ref = createRef<StudioHandle>(), before = JSON.stringify(f.document);
  const view = render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(() => expect(ref.current).not.toBeNull());
  const timeline = timelineOf(view.container);
  searchTimeline(timeline, f.ids[0]);
  expect(rowsOf(timeline).filter(id => f.ids.includes(id!))).toEqual([f.ids[0]]);
  expect(timeline.querySelector('[data-telemetry-id="layers.filter.open"]')).not.toBeNull();
  toggleCurve(view.container);
  const graphLayers = timelineOf(view.container);
  expect(graphLayers).not.toBeNull();
  expect(graphLayers.querySelector('[data-telemetry-id="layers.search.open"]')).not.toBeNull();
  expect(graphLayers.querySelector('[data-telemetry-id="layers.filter.open"]')).not.toBeNull();
  expect(rowsOf(graphLayers).filter(id => f.ids.includes(id!))).toHaveLength(1);
  expect(graphLayers).toBe(timeline);
  expect(view.container.querySelectorAll('.studio-timeline')).toHaveLength(1);
  toggleCurve(view.container);
  expect(rowsOf(timeline).filter(id => f.ids.includes(id!))).toEqual([f.ids[0]]);
  expect(timeline.querySelector('[data-telemetry-id="layers.search.open"]')?.getAttribute('data-active')).toBe('true');
  expect(JSON.stringify(f.document)).toBe(before);
});

it('keeps the same ordered picture tracks and independent audio section across curve mode', async () => {
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(Buffer.from(referenceAudio, 'base64'))));
  const f = fixture(false, true, 4, true);
  const view = render(<Studio project={f.project} locale="en"/>);
  await waitFor(() => expect(timelineOf(view.container)?.querySelector('[data-pro-audio]')).toBeTruthy());
  const timeline = timelineOf(view.container);
  const picture = timeline.querySelector('.studio-timeline-surfaces')!;
  const audio = timeline.querySelector('[data-pro-audio]')!;
  const pictureRows = [...picture.querySelectorAll('[data-timeline-instance]')].map(row => row.getAttribute('data-timeline-instance'));
  const group = audio.querySelector<HTMLButtonElement>('[data-audio-owner] > button')!;
  expect(group.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(group);
  expect(group.getAttribute('aria-expanded')).toBe('true');
  toggleCurve(view.container);
  expect(timeline.hasAttribute('data-curve-mode')).toBe(true);
  expect(timeline.querySelector('[data-pro-audio]')).toBe(audio);
  expect(picture.nextElementSibling).toBe(audio);
  expect([...picture.querySelectorAll('[data-timeline-instance]')].map(row => row.getAttribute('data-timeline-instance'))).toEqual(pictureRows);
  expect(group.getAttribute('aria-expanded')).toBe('true');
  toggleCurve(view.container);
  expect(timeline.querySelector('[data-pro-audio]')).toBe(audio);
  expect(group.getAttribute('aria-expanded')).toBe('true');
});

it('keeps temporary search results and their curve controls in the shared list', async () => {
  const f = fixture(false, true), ref = createRef<StudioHandle>(), before = JSON.stringify(f.document);
  const view = render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(() => expect(ref.current).not.toBeNull());
  act(() => {
    ref.current!.dispatch({ type: 'layer-display', instanceId: f.ids[0], visible: false });
    ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 15 } });
  });
  const timeline = timelineOf(view.container);
  searchTimeline(timeline, f.ids[0]);
  expect(timeline.querySelector(`[data-timeline-row-id="${f.ids[0]}"]`)?.getAttribute('data-temporary-layer')).toBe('true');
  act(() => ref.current!.dispatch({ type: 'select', instances: [f.ids[0]] }));
  toggleCurve(view.container);
  const graphLayers = timelineOf(view.container);
  expect(graphLayers.querySelector(`[data-timeline-row-id="${f.ids[0]}"] .studio-graph-checkbox`)).not.toBeNull();
  const keyId = f.document.instances[f.ids[0]].tracks.x.keyframes[0].id;
  expect(view.container.querySelector(`.studio-graph-plot [data-graph-key="${keyId}"]`)).not.toBeNull();
  expect(ref.current!.getContext().hiddenTimelineInstances).toContain(f.ids[0]);
  expect(JSON.stringify(f.document)).toBe(before);
});

it('preserves explicitly unchecked curves when reopening with the same selection', async () => {
  const f = fixture(false, true), ref = createRef<StudioHandle>();
  const view = render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(() => expect(ref.current).not.toBeNull());
  act(() => ref.current!.dispatch({ type: 'select', instances: [f.ids[0]] }));
  toggleCurve(view.container);
  const checkbox = () => view.container.querySelector<HTMLInputElement>(`[data-timeline-row-id="${f.ids[0]}"] .studio-graph-checkbox`)!;
  expect(checkbox().checked).toBe(true);
  fireEvent.click(checkbox());
  expect(checkbox().checked).toBe(false);
  toggleCurve(view.container);
  toggleCurve(view.container);
  expect(checkbox().checked).toBe(false);
  expect(ref.current!.getContext().selection.instances).toEqual([f.ids[0]]);
});

it('matches layer and property color lines to the plotted curves and follows visibility', async () => {
  const f=fixture(false,true),ref=createRef<StudioHandle>(),before=JSON.stringify(f.document);
  const view=render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(()=>expect(ref.current).not.toBeNull());
  const timeline=timelineOf(view.container),id=f.ids[0];
  const row=()=>timeline.querySelector<HTMLElement>(`[data-timeline-row-id="${id}"]`)!;
  const lines=(element:Element)=>[...element.querySelectorAll<HTMLElement>('.studio-timeline-curve-legend>[data-curve-id]')];
  expect(lines(timeline)).toHaveLength(0);
  act(()=>ref.current!.dispatch({type:'select',instances:[id]}));toggleCurve(view.container);
  expect(lines(row())).toHaveLength(2);
  expect(lines(timeline.querySelector(`[data-timeline-row-id="${f.ids[1]}"]`)!)).toHaveLength(0);
  for(const [parameter,label] of [['x','Horizontal position'],['opacity','Opacity']]) {
    const keyframeId=f.document.instances[id].tracks[parameter].keyframes[0].id;
    const key=view.container.querySelector<SVGRectElement>(`.studio-graph-plot [data-graph-key="${keyframeId}"]`)!;
    expect(lines(row()).find(line=>line.title===label)!.style.backgroundColor).toBe(key.closest('g')!.style.color);
  }
  fireEvent.click(within(row()).getByRole('button',{name:/Expand .* parameter tracks/}));
  const propertyRows=[...timeline.querySelectorAll<HTMLElement>(`[data-property-row][data-timeline-instance="${id}"]`)];
  expect(propertyRows).toHaveLength(2);
  for(const property of propertyRows) {
    expect(lines(property)).toHaveLength(1);
    expect(lines(property)[0].title).toBe(property.querySelector('b')!.textContent);
    expect(lines(property)[0].style.backgroundColor).toBe(lines(row()).find(line=>line.dataset.curveId===lines(property)[0].dataset.curveId)!.style.backgroundColor);
  }
  const horizontal=propertyRows.find(property=>property.querySelector('b')!.textContent==='Horizontal position')!;
  fireEvent.click(within(horizontal).getByRole('checkbox',{name:'Show curve: Horizontal position'}));
  expect(lines(horizontal)).toHaveLength(0);expect(lines(row()).map(line=>line.title)).toEqual(['Opacity']);
  expect(view.container.querySelector(`[data-graph-key="${f.document.instances[id].tracks.x.keyframes[0].id}"]`)).toBeNull();
  toggleCurve(view.container);expect(lines(timeline)).toHaveLength(0);toggleCurve(view.container);
  expect(lines(row()).map(line=>line.title)).toEqual(['Opacity']);
  expect(JSON.stringify(f.document)).toBe(before);expect(f.calls.some(call=>call.path==='batch')).toBe(false);
});

it('reveals a graph key in a collapsed, virtualized track without moving the graph viewport',async()=>{
  const f=fixture(false,true,40),ref=createRef<StudioHandle>(),before=JSON.stringify(f.document),id=f.ids[0];
  const view=render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(()=>expect(ref.current).not.toBeNull());
  act(()=>ref.current!.dispatch({type:'select',instances:[id]}));toggleCurve(view.container);
  const timeline=timelineOf(view.container),scroller=timeline.closest<HTMLElement>('.studio-timeline-scroll')!;
  const row=()=>timeline.querySelector<HTMLElement>(`[data-timeline-row-id="${id}"]`);
  const property=()=>timeline.querySelector<HTMLElement>(`[data-property-row][data-timeline-instance="${id}"] b`);
  await waitFor(()=>expect(row()).toBeNull());
  const graph=view.container.querySelector('.studio-graph-editor')!,svg=graph.querySelector('svg')!;
  const keyId=f.document.instances[id].tracks.x.keyframes[0].id;
  const key=()=>graph.querySelector<SVGRectElement>(`[data-graph-key="${keyId}"]`)!;
  const position=ref.current!.getContext().timeline,axis=[...graph.querySelectorAll('.studio-graph-axis')].map(node=>node.textContent);
  const clickKey=()=>{
    const point=key(),clientX=Number(point.getAttribute('x'))+4,clientY=Number(point.getAttribute('y'))+4;
    fireEvent.pointerDown(point,{button:0,clientX,clientY});fireEvent.pointerUp(svg,{button:0,clientX,clientY});
  };
  clickKey();
  await waitFor(()=>expect(property()?.textContent).toBe('Horizontal position'));
  expect(scroller.scrollTop).toBeGreaterThan(0);
  expect(row()!.querySelector('.studio-timeline-expand')?.getAttribute('aria-expanded')).toBe('true');
  expect(ref.current!.getContext().selection.keys[0].keyframeId).toBe(keyId);
  expect(ref.current!.getContext().timeline.scroll).toBe(position.scroll);
  expect(ref.current!.getContext().timeline.pixelsPerSecond).toBe(position.pixelsPerSecond);
  expect([...graph.querySelectorAll('.studio-graph-axis')].map(node=>node.textContent)).toEqual(axis);
  fireEvent.click(row()!.querySelector('.studio-timeline-expand')!);
  expect(property()).toBeNull();
  scroller.scrollTop=0;fireEvent.scroll(scroller);clickKey();
  await waitFor(()=>expect(property()?.textContent).toBe('Horizontal position'));
  expect(scroller.scrollTop).toBeGreaterThan(0);
  searchTimeline(timeline,`${id} Horizontal position`);
  fireEvent.click(row()!.querySelector('.studio-timeline-expand')!);
  expect(property()).toBeNull();
  fireEvent.keyDown(key(),{key:'Enter'});
  await waitFor(()=>expect(property()?.textContent).toBe('Horizontal position'));
  expect(JSON.stringify(f.document)).toBe(before);expect(f.calls.some(call=>call.path==='batch')).toBe(false);
});

it('routes value-axis wheel gestures without also zooming the shared project timeline',async()=>{
 const f=fixture(false,true),ref=createRef<StudioHandle>();
 const view=render(<Studio ref={ref} project={f.project} locale="en"/>);
 await waitFor(()=>expect(ref.current).not.toBeNull());
 act(()=>ref.current!.dispatch({type:'select',instances:[f.ids[0]]}));toggleCurve(view.container);
 const plot=view.container.querySelector('.studio-graph-plot')!,graph=view.container.querySelector('.studio-graph-editor')!;
 const before=ref.current!.getContext().timeline.pixelsPerSecond;
 fireEvent.wheel(plot,{altKey:true,deltaY:-120,clientY:400});
 expect(graph.getAttribute('data-value-axis')).toBe('manual');expect(ref.current!.getContext().timeline.pixelsPerSecond).toBe(before);
 fireEvent.wheel(plot,{ctrlKey:true,deltaY:-120,clientX:600});
 expect(ref.current!.getContext().timeline.pixelsPerSecond).toBeGreaterThan(before);
 const range=[...graph.querySelectorAll('.studio-graph-axis')].map(node=>node.textContent);
 toggleCurve(view.container);toggleCurve(view.container);
 expect([...view.container.querySelectorAll('.studio-graph-axis')].map(node=>node.textContent)).toEqual(range);
 expect(f.calls.some(call=>call.path==='batch')).toBe(false);
});

it('opens the selected track when its reference explicitly names the parameter channel', async () => {
  const f=fixture(false,true),ref=createRef<StudioHandle>();
  const view=render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(()=>expect(ref.current).not.toBeNull());
  const id=f.ids[1],keyframeId=f.document.instances[id].tracks.opacity.keyframes[0].id;
  act(()=>ref.current!.dispatch({type:'select',keyframes:{keys:[{instanceId:id,channel:'parameter',parameter:'opacity',keyframeId}]}}));
  toggleCurve(view.container);
  await waitFor(()=>expect(view.container.querySelector(`.studio-graph-plot [data-graph-key="${keyframeId}"]`)).not.toBeNull());
  expect(ref.current!.getContext().selection.keys).toEqual([{instanceId:id,channel:'parameter',parameter:'opacity',keyframeId}]);
});

it('preserves property search expansion across mode switches', async () => {
  const f = fixture(false, true), ref = createRef<StudioHandle>();
  const view = render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(() => expect(ref.current).not.toBeNull());
  const timeline = timelineOf(view.container);
  searchTimeline(timeline, 'Horizontal position');
  expect(timeline.querySelectorAll('[data-property-row]')).toHaveLength(4);
  toggleCurve(view.container);
  const graphLayers = timelineOf(view.container);
  expect(graphLayers.querySelectorAll('[data-property-row]')).toHaveLength(4);
  for(const id of f.ids) expect(view.container.querySelector(`[data-graph-key="${f.document.instances[id].tracks.opacity.keyframes[0].id}"]`)).toBeNull();
  toggleCurve(view.container);
  expect(timeline.querySelectorAll('[data-property-row]')).toHaveLength(4);
});

it('uses the timeline frame snap setting for curve dragging and keeps it when switching back', async () => {
  const f = fixture(false, true), ref = createRef<StudioHandle>();
  const view = render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(() => expect(ref.current).not.toBeNull());
  const timeline = timelineOf(view.container);
  fireEvent.click(within(timeline).getByRole('button', {name:'Timeline layer help'}));
  const snap = document.querySelector<HTMLInputElement>('[data-telemetry-id="timeline.snap-frames"]')!;
  fireEvent.click(snap);
  expect(snap.checked).toBe(true);
  fireEvent.keyDown(snap, {key:'Escape'});
  act(() => {
    ref.current!.dispatch({type:'select',instances:[f.ids[0]]});
    ref.current!.dispatch({type:'playback',operation:{type:'seek',time:15}});
  });
  toggleCurve(view.container);
  act(() => {
    ref.current!.dispatch({type:'timeline',operation:{type:'zoom',pixelsPerSecond:600,anchorPixel:0}});
    ref.current!.dispatch({type:'timeline',operation:{type:'scroll',delta:8500-ref.current!.getContext().timeline.scroll}});
  });
  const id = f.document.instances[f.ids[0]].tracks.x.keyframes[0].id;
  const key = view.container.querySelector<SVGRectElement>(`.studio-graph-plot [data-graph-key="${id}"]`)!;
  expect(key).not.toBeNull();
  const svg = view.container.querySelector<SVGSVGElement>('.studio-graph-plot svg')!;
  const x = Number(key.getAttribute('x')) + 4, y = Number(key.getAttribute('y')) + 4;
  fireEvent.pointerDown(key, {button:0,clientX:x,clientY:y});
  fireEvent.pointerUp(svg, {button:0,clientX:x+11,clientY:y});
  await waitFor(() => expect(f.calls.some(call => call.path === 'batch')).toBe(true));
  const operation = f.calls.find(call => call.path === 'batch')!.body.operations.find((op:any) => op.type === 'keyframes/selection' && op.operation === 'move');
  expect(15 + operation.delta).toBeCloseTo(15 + 1/30);
  expect((15 + operation.delta) * 30).toBeCloseTo(451);
  toggleCurve(view.container);
  expect(snap.checked).toBe(true);
});

it('applies the same layer-state filter to rows, curves and navigation in both modes', async () => {
  const f=fixture(false,true),ref=createRef<StudioHandle>();
  const view=render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(()=>expect(ref.current).not.toBeNull());
  const timeline=timelineOf(view.container);
  act(()=>ref.current!.dispatch({type:'select',instances:[f.ids[1]]}));
  fireEvent.click(within(timeline).getByRole('button',{name:'Filter layers'}));
  const state=within(document.body).getByRole('combobox',{name:'Layer state'});
  fireEvent.keyDown(state,{key:'ArrowDown'});
  fireEvent.click(await within(document.body).findByRole('option',{name:'Selected'}));
  fireEvent.keyDown(state,{key:'Escape'});
  expect(rowsOf(timeline).filter(id=>f.ids.includes(id!))).toEqual([f.ids[1]]);
  const selection=ref.current!.getContext().selection;
  toggleCurve(view.container);
  expect(rowsOf(timeline).filter(id=>f.ids.includes(id!))).toEqual([f.ids[1]]);
  for(const id of [f.ids[0],f.ids[2],f.ids[3]]) expect(view.container.querySelector(`[data-graph-key="${f.document.instances[id].tracks.x.keyframes[0].id}"]`)).toBeNull();
  expect(ref.current!.getContext().selection).toEqual(selection);
  expect((within(timeline).getByRole('button',{name:'Next keyframe'}) as HTMLButtonElement).disabled).toBe(false);
  toggleCurve(view.container);
  expect(timeline.querySelector('[data-telemetry-id="layers.filter.open"]')?.getAttribute('data-active')).toBe('true');
  expect(ref.current!.getContext().selection).toEqual(selection);
});

it('retains manual property disclosure and selected key references in both directions', async () => {
  const f=fixture(false,true),ref=createRef<StudioHandle>();
  const view=render(<Studio ref={ref} project={f.project} locale="en"/>);
  await waitFor(()=>expect(ref.current).not.toBeNull());
  const timeline=timelineOf(view.container),row=timeline.querySelector<HTMLElement>(`[data-timeline-row-id="${f.ids[0]}"]`)!;
  fireEvent.click(within(row).getByRole('button',{name:/Expand .* parameter tracks/}));
  const reference={instanceId:f.ids[0],parameter:'x',keyframeId:f.document.instances[f.ids[0]].tracks.x.keyframes[0].id};
  act(()=>ref.current!.dispatch({type:'select',keyframes:{keys:[reference]}}));
  toggleCurve(view.container);
  expect(timeline.querySelectorAll('[data-property-row]')).toHaveLength(2);
  expect(ref.current!.getContext().selection.keys).toEqual([reference]);
  fireEvent.click(within(row).getByRole('button',{name:/Collapse .* parameter tracks/}));
  toggleCurve(view.container);
  expect(timeline.querySelectorAll('[data-property-row]')).toHaveLength(0);
  expect(ref.current!.getContext().selection.keys).toEqual([reference]);
});
