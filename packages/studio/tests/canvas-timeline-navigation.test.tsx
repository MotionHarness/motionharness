// @vitest-environment jsdom
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field, type InstanceReference } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { Studio, type StudioHandle } from '../src/studio/CompositionStudio.js';
import { createProjectSession, type ProjectSession, type ProjectState } from '../src/studio/project-session.js';
import { createOperationTransport } from '../src/studio/transport.js';
import { directRuntime } from './fixtures/work-runtime.js';

const projects: ProjectSession[] = [];
beforeEach(() => {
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
afterEach(() => { cleanup(); projects.splice(0).forEach(project => project.dispose()); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (HTMLElement.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView; });

function fixture(standard: boolean, animated = false) {
  const Box = defineComponent({ id: 'box', parameters: animated ? {
    x: field.number({ label: 'X', default: 0, animatable: true,
      defaultAnimation: { keyframes: [{ time: 15, value: 0 }, { time: 20, value: 100 }] } }),
  } : {}, component: () => null });
  const Root = defineComponent({ id: 'root', parameters: {
    boxes: field.componentList({ label: 'Boxes', component: Box, initialItems: Array.from({ length: 80 }, () => ({})) }),
  }, component: () => null, ...(standard ? { controls: { quick: { label: 'Quick', placement: 'standard' as const, parameters: [], component: () => <p>Quick controls</p> } } } : {}) });
  const composition = defineComposition({ id: 'canvas-navigation', component: Root, width: 1200, height: 800, duration: 30, fps: 30 });
  const schema = discoverComposition(composition), document = createCompositionDocument(schema);
  const state: ProjectState = { document, schema, buildId: 'test', generation: '1', styles: [], assets: [], sourceAssets: [], sourceCurrent: true, history: { revision: 0, cursor: null, entries: [] } };
  const project = createProjectSession({ id: 'canvas-navigation', pollInterval: 60000,
    transport: createOperationTransport(async <T,>(path: string) => (path.startsWith('state') ? state : path === 'studio/report' ? { command: null } : {}) as T),
    content: { loadBuild: async () => ({ runtime: directRuntime(composition), activate() {}, dispose() {} }), assetUrl: () => '', downloadProject: async () => new Blob(), exportArtifactUrl: () => '' },
  });
  projects.push(project);
  return { project, document, ids: (document.instances[document.rootInstanceId].values.boxes as InstanceReference[]).map(ref => ref.$instance) };
}

// Repeated Studio transitions across 80 animated layers need headroom during concurrent workspace checks.
it('keeps one timeline viewport and layer list when switching between tracks and curves', async () => {
  const f = fixture(false, true), ref = createRef<StudioHandle>(), before = JSON.stringify(f.document);
  const view = render(<Studio ref={ref} project={f.project} locale="en" />), ui = within(view.container);
  await waitFor(() => expect(ref.current).not.toBeNull());
  const scroller = view.container.querySelector<HTMLElement>('.studio-timeline-scroll')!;
  act(() => {
    ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 15 } });
    ref.current!.dispatch({ type: 'timeline', operation: { type: 'zoom', pixelsPerSecond: 200, anchorPixel: 0 } });
    ref.current!.dispatch({ type: 'timeline', operation: { type: 'scroll', delta: 2300 - ref.current!.getContext().timeline.scroll } });
  });
  scroller.scrollTop = 1500; fireEvent.scroll(scroller);
  const keyButton = ui.getAllByRole('button', { name: /^Timeline keyframe / })[0];
  const instanceId = keyButton.closest<HTMLElement>('[data-timeline-row-id]')!.dataset.timelineRowId!;
  const key = { instanceId, parameter: 'x', keyframeId: f.document.instances[instanceId].tracks.x.keyframes[0].id };
  act(() => ref.current!.dispatch({ type: 'select', keyframes: { keys: [key] } }));
  const original = ref.current!.getContext().timeline;
  fireEvent.doubleClick(keyButton);
  expect(ui.getByLabelText('Motion curve editor')).toBeTruthy();
  expect(ref.current!.getContext().timeline).toMatchObject(original);
  expect(scroller.scrollTop).toBe(1500);
  scroller.scrollTop = 1700; fireEvent.scroll(scroller);
  act(() => {
    ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 25 } });
    ref.current!.dispatch({ type: 'timeline', operation: { type: 'zoom', pixelsPerSecond: 400, anchorPixel: 0 } });
    ref.current!.dispatch({ type: 'timeline', operation: { type: 'scroll', delta: 9400 - ref.current!.getContext().timeline.scroll } });
  });
  const graph = ref.current!.getContext().timeline;
  fireEvent.click(document.querySelector<HTMLButtonElement>('.studio-transport-curves')!);
  expect(ref.current!.getContext().timeline).toMatchObject({ scroll: graph.scroll, pixelsPerSecond: graph.pixelsPerSecond, time: 25 });
  expect(scroller.scrollTop).toBe(1700);
  expect(view.container.querySelectorAll('.studio-timeline')).toHaveLength(1);

  fireEvent.click(document.querySelector<HTMLButtonElement>('.studio-transport-curves')!);
  expect(ref.current!.getContext().timeline).toMatchObject({ scroll: graph.scroll, pixelsPerSecond: graph.pixelsPerSecond });
  fireEvent.doubleClick(ui.getByRole('img', { name: 'Value graph' }));
  expect(ref.current!.getContext().timeline).toMatchObject({ scroll: graph.scroll, pixelsPerSecond: graph.pixelsPerSecond });
  expect(scroller.scrollTop).toBe(1700);
  expect(ref.current!.getContext().selection.keys).toEqual([key]);
  expect(JSON.stringify(f.document)).toBe(before);

  // Explicit navigation still reveals the requested row and current playhead.
  fireEvent.click(document.querySelector<HTMLButtonElement>('.studio-transport-curves')!);
  const painted = document.createElement('div'); painted.dataset.mhOwner = f.ids[0];
  view.container.querySelector('[data-testid="composition-stage"]')!.append(painted);
  fireEvent.contextMenu(painted, { clientX: 40, clientY: 40 });
  fireEvent.click(await ui.findByRole('menuitem', { name: 'Reveal in timeline' }));
  await waitFor(() => expect(ref.current!.getContext().selection.instances).toEqual([f.ids[0]]));
  const navigated = ref.current!.getContext().timeline;
  expect(navigated.time * navigated.pixelsPerSecond - navigated.scroll).toBe(navigated.width / 2);
  expect(scroller.scrollTop).not.toBe(1700);
}, 15000);

it('reveals inspector settings on keyframe clicks, repeated clicks and property headings without moving focus or the timeline', async () => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1; });
  const f = fixture(false, true), ref = createRef<StudioHandle>(), before = JSON.stringify(f.document);
  const view = render(<Studio ref={ref} project={f.project} locale="en" />), ui = within(view.container);
  await waitFor(() => expect(ref.current).not.toBeNull());
  act(() => ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 15 } }));
  const keyButton = ui.getAllByRole('button', { name: /^Timeline keyframe / })[0];
  const id = keyButton.closest<HTMLElement>('[data-timeline-row-id]')!.dataset.timelineRowId!;
  Object.assign(keyButton, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
  const scroller = view.container.querySelector<HTMLElement>('.studio-timeline-scroll')!;
  const original = ref.current!.getContext().timeline;
  const clickKey = () => {
    fireEvent.pointerDown(keyButton, { button: 0, clientX: 600, pointerId: 1 });
    fireEvent.pointerUp(keyButton, { button: 0, clientX: 600, pointerId: 1 });
  };
  fireEvent.click(ui.getByRole('button', { name: /Global/ }));
  clickKey();
  await waitFor(() => expect(ui.getByTestId(`field-${id}-x`)).toBeTruthy());
  await waitFor(() => expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled());
  expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(ui.getByTestId(`field-${id}-x`));
  expect(document.activeElement).toBe(keyButton);
  expect(ref.current!.getContext().timeline).toMatchObject({ scroll: original.scroll, pixelsPerSecond: original.pixelsPerSecond });
  const top = scroller.scrollTop;

  const section = ui.getByTestId(`field-${id}-x`).closest('details')!;
  section.open = false; fireEvent(section, new Event('toggle'));
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
  clickKey();
  await waitFor(() => expect(section.open).toBe(true));
  expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(ui.getByTestId(`field-${id}-x`));
  expect(scroller.scrollTop).toBe(top);

  const row = view.container.querySelector<HTMLElement>(`[data-timeline-row-id="${id}"]`)!;
  fireEvent.click(within(row).getByRole('button', { name: /Expand .* parameter tracks/ }));
  fireEvent.click(ui.getByRole('button', { name: /Global/ }));
  const heading = ui.getByRole('button', { name: 'Select X' });
  heading.focus(); fireEvent.click(heading);
  await waitFor(() => expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(ui.getByTestId(`field-${id}-x`)));
  expect(ref.current!.getContext().selection.instances).toEqual([id]);
  expect(ref.current!.getContext().playback.time).toBe(15);
  expect(document.activeElement).toBe(heading);
  expect(JSON.stringify(f.document)).toBe(before);
}, 15000);

it.each([false, true])('locates an offscreen canvas layer, selects it and reveals its virtual row (curated controls=%s)', async standard => {
  const f = fixture(standard), ref = createRef<StudioHandle>(), before = JSON.stringify(f.document);
  const view = render(<Studio ref={ref} project={f.project} locale="en" />), ui = within(view.container);
  await waitFor(() => expect(ref.current).not.toBeNull());
  const target = f.ids[0], scroller = view.container.querySelector<HTMLElement>('.studio-timeline-scroll')!;
  act(() => {
    ref.current!.dispatch({ type: 'layer-display', instanceId: target, visible: false });
    ref.current!.dispatch({ type: 'playback', operation: { type: 'seek', time: 15 } });
    ref.current!.dispatch({ type: 'timeline', operation: { type: 'zoom', pixelsPerSecond: 100, anchorPixel: 0 } });
  });
  fireEvent.click(ui.getByRole('button', { name: 'Collapse timeline' }));
  const painted = document.createElement('div'); painted.dataset.mhOwner = target;
  view.container.querySelector('[data-testid="composition-stage"]')!.append(painted);
  fireEvent.contextMenu(painted, { clientX: 40, clientY: 40 });
  // The reveal command must replace the current selection itself.
  act(() => ref.current!.dispatch({ type: 'select', instances: [f.ids[1], f.ids[2]] }));
  fireEvent.click(await ui.findByRole('menuitem', { name: 'Reveal in timeline' }));
  await waitFor(() => {
    expect(ref.current!.getContext().selection.instances).toEqual([target]);
    expect(view.container.querySelector(`[data-timeline-row-id="${target}"]`)?.getAttribute('data-selected')).toBe('true');
    expect(scroller.scrollTop).toBeGreaterThan(1000);
  });
  expect(ref.current!.getContext().hiddenTimelineInstances).not.toContain(target);
  expect(ui.getByRole('button', { name: 'Props 属性' }).getAttribute('aria-pressed')).toBe('true');
  expect(ui.getByRole('button', { name: 'Collapse timeline' }).getAttribute('aria-expanded')).toBe('true');
  expect(ref.current!.getContext().playback.time).toBe(15);
  const timeline = ref.current!.getContext().timeline;
  expect(timeline.time * timeline.pixelsPerSecond - timeline.scroll).toBe(timeline.width / 2);
  expect(JSON.stringify(f.document)).toBe(before);

  scroller.scrollTop = 0; fireEvent.scroll(scroller);
  fireEvent.contextMenu(painted, { clientX: 40, clientY: 40 });
  fireEvent.click(await ui.findByRole('menuitem', { name: 'Reveal in timeline' }));
  await waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(1000));
  const positioned = scroller.scrollTop;
  act(() => ref.current!.dispatch({ type: 'select', instances: [f.ids[1]] }));
  expect(scroller.scrollTop).toBe(positioned);
});

it('selects and displays the root layer when it is the explicit canvas navigation target', async () => {
  const f = fixture(false), ref = createRef<StudioHandle>();
  const view = render(<Studio ref={ref} project={f.project} locale="en" />), ui = within(view.container);
  await waitFor(() => expect(ref.current).not.toBeNull());
  const painted = document.createElement('div'); painted.dataset.mhOwner = f.document.rootInstanceId;
  view.container.querySelector('[data-testid="composition-stage"]')!.append(painted);
  fireEvent.contextMenu(painted, { clientX: 40, clientY: 40 });
  fireEvent.click(await ui.findByRole('menuitem', { name: 'Reveal in timeline' }));
  await waitFor(() => {
    expect(ref.current!.getContext().selection.instances).toEqual([f.document.rootInstanceId]);
    expect(view.container.querySelector(`[data-timeline-row-id="${f.document.rootInstanceId}"]`)?.getAttribute('data-selected')).toBe('true');
  });
});
