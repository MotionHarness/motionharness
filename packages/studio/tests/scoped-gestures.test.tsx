// @vitest-environment jsdom
import { useRef, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { CanvasStage } from '../src/studio/CanvasStage.js';
import { CompositionTimeline } from '../src/studio/CompositionTimeline.js';
import { ValueGraphEditor } from '../src/components/timeline/ValueGraphEditor.js';
import { StudioScopeProvider } from '../src/studio/scope.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { createTimelineState } from '../src/studio/timeline.js';
import { useStudioShortcuts } from '../src/studio/useStudioShortcuts.js';

vi.mock('../src/studio/canvas-geometry.js', async original => ({ ...await original<object>(), parentInverse: () => ({ a: 1, b: 0, c: 0, d: 1 }), assertLayerGeometry() {} }));
const schema = discoverComposition(defineComposition({ id: 'scoped', width: 700, height: 220, duration: 4, fps: 30,
  component: defineComponent({ id: 'root', parameters: {
    placement: field.transform({ label: 'Position' }),
    x: field.number({ label: 'X', default: 0, animatable: true, defaultAnimation: { keyframes: [{ time: 1, value: 0 }, { time: 2, value: 100 }] } }),
  }, component: () => null }),
}));
function Scoped({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  return <><textarea aria-label="Chat" /><div ref={root} data-mh-studio=""><StudioScopeProvider root={root}><StudioThemeProvider persist={false}>{children}</StudioThemeProvider></StudioScopeProvider></div></>;
}
const pointer = { button: 0, pointerId: 1 };
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1; });
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 700, bottom: 220, width: 700, height: 220, toJSON: () => ({}) };
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect);
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue(rect);
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(() => [rect] as unknown as DOMRectList);
  for (const prototype of [HTMLElement.prototype, SVGElement.prototype]) for (const name of ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture']) {
    Object.defineProperty(prototype, name, { configurable: true, value: vi.fn(() => false) });
  }
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  for (const prototype of [HTMLElement.prototype, SVGElement.prototype]) for (const name of ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture']) delete (prototype as any)[name];
});
function focusChat() { screen.getByRole('textbox', { name: 'Chat' }).focus(); }
function pressEscape() { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); }

it('moves focus into a canvas gesture so Escape cancels instead of committing after chat input', async () => {
  const doc = createCompositionDocument(schema), commit = vi.fn(async () => {});
  render(<Scoped><CanvasStage document={doc} schema={schema} time={0} buildId="a" pause={() => {}} commit={commit} reportError={() => {}}>
    {current => <div data-testid="target" data-mh-layer={doc.rootInstanceId} data-mh-parameter="placement">{String((current.instances[doc.rootInstanceId].values.placement as { x: number }).x)}</div>}
  </CanvasStage></Scoped>);
  focusChat();
  fireEvent.pointerDown(screen.getByTestId('target'), { ...pointer, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(screen.getByTestId('composition-stage'), { ...pointer, clientX: 50, clientY: 30 });
  expect(screen.getByTestId('target').textContent).toBe('40');
  pressEscape();
  fireEvent.pointerUp(screen.getByTestId('composition-stage'), { ...pointer, clientX: 50, clientY: 30 });
  await waitFor(() => expect(screen.getByTestId('target').textContent).toBe('0'));
  expect(commit).not.toHaveBeenCalled();
});

it('cancels a timeline keyframe drag that started while the chat had focus', async () => {
  const doc = createCompositionDocument(schema), move = vi.fn(async () => {}), key = doc.instances[doc.rootInstanceId].tracks.x.keyframes[0].id;
  const ui = render(<Scoped><CompositionTimeline document={doc} schema={schema} time={0} seek={() => {}} move={move}
    view={createTimelineState({ duration: 4, fps: 30, width: 700, pixelsPerSecond: 100 })} /></Scoped>);
  focusChat();
  fireEvent.pointerDown(screen.getByRole('button', { name: `Timeline keyframe ${key}` }), { ...pointer, clientX: 100 });
  const lane = screen.getByTestId(`timeline-${doc.rootInstanceId}`);
  fireEvent.pointerMove(lane, { ...pointer, clientX: 130 });
  expect(ui.container.querySelector('[data-gesture-active="true"]')).not.toBeNull();
  pressEscape(); fireEvent.pointerUp(lane, { ...pointer, clientX: 130 });
  await waitFor(() => expect(ui.container.querySelector('[data-gesture-active="true"]')).toBeNull());
  expect(move).not.toHaveBeenCalled();
});

it('keeps modifier selection keyboard focus in the canvas', () => {
  const doc = createCompositionDocument(schema), select = vi.fn();
  render(<Scoped><CanvasStage document={doc} schema={schema} time={0} buildId="a" pause={() => {}} commit={async () => {}} reportError={() => {}} onSelect={select}>
    {() => <div data-testid="target" data-mh-layer={doc.rootInstanceId} data-mh-parameter="placement" />}
  </CanvasStage></Scoped>);
  focusChat(); fireEvent.pointerDown(screen.getByTestId('target'), { ...pointer, ctrlKey: true });
  expect(select).toHaveBeenCalledWith([doc.rootInstanceId]);
  expect(document.activeElement).toBe(screen.getByTestId('composition-stage'));
});

it('cancels value-graph drags without depending on focus from an earlier Studio click', async () => {
  const doc = createCompositionDocument(schema), commit = vi.fn(async () => {}), preview = vi.fn();
  const ui = render(<Scoped><ValueGraphEditor active document={doc} schema={schema} contextKey="a" time={0}
    view={createTimelineState({ duration: 4, fps: 30, width: 656, pixelsPerSecond: 100 })} locked={false} selectedInstances={[doc.rootInstanceId]} selectedKeys={[]}
    operation={() => {}} seek={() => {}} pause={() => {}} select={() => {}} toggle={() => {}} preview={preview} commit={commit} /></Scoped>);
  focusChat();
  const key = ui.container.querySelector('[data-graph-key]')!, plot = ui.container.querySelector('.studio-graph-plot svg')!;
  fireEvent.pointerDown(key, { ...pointer, clientX: 144, clientY: 198 });
  fireEvent.pointerMove(plot, { ...pointer, clientX: 164, clientY: 178 });
  expect(preview).toHaveBeenLastCalledWith(expect.any(Array));
  pressEscape(); fireEvent.pointerUp(plot, { ...pointer, clientX: 164, clientY: 178 });
  await waitFor(() => expect(preview).toHaveBeenLastCalledWith(undefined));
  expect(commit).not.toHaveBeenCalled();
});

it('does not route chat keyboard input into scoped Studio commands', () => {
  const undo = vi.fn(), remove = vi.fn(), toggle = vi.fn();
  function Shortcuts() { useStudioShortcuts({ locked: false, undo, remove, toggle, step() {} }); return <button>Studio button</button>; }
  render(<Scoped><Shortcuts /></Scoped>); focusChat();
  fireEvent.keyDown(document.activeElement!, { key: 'z', ctrlKey: true });
  fireEvent.keyDown(document.activeElement!, { key: 'Delete' });
  fireEvent.keyDown(document.activeElement!, { key: ' ' });
  expect(undo).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled(); expect(toggle).not.toHaveBeenCalled();
});
