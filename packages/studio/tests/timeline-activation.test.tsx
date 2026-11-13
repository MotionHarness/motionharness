// @vitest-environment jsdom
import { Activity, StrictMode, useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { WorkspaceShell } from '../src/components/workspace/WorkspaceShell.js';
import { ValueGraphEditor } from '../src/components/timeline/ValueGraphEditor.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { CompositionTimeline } from '../src/studio/CompositionTimeline.js';
import { TimelineSessionView } from '../src/studio/TimelineSessionView.js';
import { createPlaybackController } from '../src/studio/playback.js';
import { createStudioSession } from '../src/studio/session.js';
import { timelineTimeToPixel, type TimelineOperation } from '../src/studio/timeline.js';

const schema = discoverComposition(defineComposition({
  id: 'timeline-activation', width: 1200, height: 800, duration: 10, fps: 30,
  component: defineComponent({
    id: 'root', parameters: { x: field.number({ label: 'X', default: 0, animatable: true,
      defaultAnimation: { keyframes: [{ time: 1, value: 0 }, { time: 8, value: 100 }] } }) },
    component: () => null,
  }),
}));
let rulerWidth = 400;
let resizeRuler = () => {};
beforeEach(() => {
  rulerWidth = 400;
  resizeRuler = () => {};
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('studio-graph-plot')) return rulerWidth + 44;
    return this.hasAttribute('data-timeline-position') ? rulerWidth : 1200;
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 444, bottom: 220, width: 444, height: 220, toJSON: () => ({}),
  });
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe(element: HTMLElement) {
      this.callback();
      if (element.hasAttribute('data-timeline-position') || element.classList.contains('studio-graph-plot')) resizeRuler = this.callback;
    }
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps timeline rendering independent of unrelated selection changes',()=>{
 const document=createCompositionDocument(schema),playback=createPlaybackController({duration:10});
 const session=createStudioSession(document,schema,'test',playback),draw=vi.fn(()=>null);
 const view=render(<TimelineSessionView session={session} followPlayback>{draw}</TimelineSessionView>);
 expect(draw).toHaveBeenCalledTimes(1);
 act(()=>session.dispatch({type:'select',instances:[document.rootInstanceId]}));
 expect(draw).toHaveBeenCalledTimes(1);
 act(()=>playback.dispatch({type:'play'}));expect(draw).toHaveBeenCalledTimes(2);
 view.unmount();session.dispose();playback.dispose();
});

it('clamps a remembered viewport to the current size and duration, and lets explicit navigation replace it', () => {
  const document = createCompositionDocument(schema), playback = createPlaybackController({ duration: 10, time: 9 });
  const session = createStudioSession(document, schema, 'test', playback);
  const operation = (op: Exclude<TimelineOperation, {type:'configure'}>) => session.dispatch({type:'timeline',operation:op});
  let width = 400;
  function Surface() { useLayoutEffect(() => { operation({type:'resize',width}); }, []); return null; }
  function View({shown,positionKey = 0}:{shown:boolean;positionKey?:number}) {
    return <StrictMode><Activity mode={shown?'visible':'hidden'}><TimelineSessionView session={session} centerPlayheadOnShow rememberPosition positionKey={positionKey}>{()=><Surface/>}</TimelineSessionView></Activity></StrictMode>;
  }
  const ui = render(<View shown/>);
  act(() => { operation({type:'zoom',pixelsPerSecond:1000,anchorPixel:0}); operation({type:'scroll',delta:8800-session.read().timeline.scroll}); });
  ui.rerender(<View shown={false}/>);
  width = 800;
  const shorter = {...document, settings:{...document.settings,duration:5}};
  act(() => { session.sync(shorter,schema,'test'); playback.dispatch({type:'seek',time:2}); operation({type:'fit'}); });
  ui.rerender(<View shown/>);
  expect(session.read().timeline).toMatchObject({width:800,pixelsPerSecond:1000,scroll:4200,time:2,duration:5});
  ui.rerender(<View shown={false}/>);
  ui.rerender(<View shown positionKey={1}/>);
  expect(session.read().timeline.scroll).toBe(1600);
  ui.unmount(); session.dispose(); playback.dispose();
});

it.each(['tracks', 'curves'] as const)('centers %s on the current playhead when reopened, preserving zoom and free scrolling', mode => {
  const document = createCompositionDocument(schema), before = JSON.stringify(document);
  const playback = createPlaybackController({ duration: 10, time: 6 });
  const session = createStudioSession(document, schema, 'test', playback);
  session.dispatch({ type: 'timeline', operation: { type: 'zoom', pixelsPerSecond: 1000, anchorPixel: 0 } });
  const operation = (op: TimelineOperation) => {
    if (op.type !== 'configure') session.dispatch({ type: 'timeline', operation: op });
  };
  const mounted = render(<StrictMode><StudioThemeProvider><WorkspaceShell
    title="Test" saveStatus="Saved" actions={null} canvas={() => null}
    inspector={null} settings={null} history={null} transport={null} locked={false} onThemeChange={() => {}}
    quickControls={<p>Standard controls</p>} initialLayout={{ timelineCollapsed: true }}
    timeline={<TimelineSessionView session={session} centerPlayheadOnShow>{view => mode === 'tracks'
      ? <CompositionTimeline document={document} schema={schema} time={view.time} view={view} operation={operation} seek={() => {}} move={async () => {}} />
      : <ValueGraphEditor active document={document} schema={schema} time={view.time} view={view} operation={operation}
          contextKey="test" locked={false} selectedInstances={[]} selectedKeys={[]} seek={() => {}} pause={() => {}}
          select={() => {}} toggle={() => {}} preview={() => {}} commit={async () => {}} />
    }</TimelineSessionView>}
  /></StudioThemeProvider></StrictMode>);
  expect(session.read().timeline.scroll).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: '展开时间线' }));
  expect(session.read().timeline.width).toBe(400);
  expect(timelineTimeToPixel(session.read().timeline, 6)).toBe(200);
  expect(session.read().timeline.pixelsPerSecond).toBe(1000);

  act(() => session.dispatch({ type: 'timeline', operation: { type: 'scroll', delta: -300 } }));
  const scrolled = session.read().timeline.scroll;
  act(() => playback.dispatch({ type: 'seek', time: 6.1 }));
  expect(session.read().timeline.scroll).toBe(scrolled);
  if (mode === 'tracks') {
    act(() => { rulerWidth = 300; resizeRuler(); });
    expect(session.read().timeline.scroll).toBe(scrolled + 50);
    rulerWidth = 400;
  }

  fireEvent.click(screen.getByRole('button', { name: '收起时间线' }));
  act(() => { playback.dispatch({ type: 'seek', time: 4 }); playback.dispatch({ type: 'play' }); });
  fireEvent.click(screen.getByRole('button', { name: '展开时间线' }));
  expect(timelineTimeToPixel(session.read().timeline, 4)).toBe(200);
  expect(session.read().playback).toMatchObject({ time: 4, playing: true });
  expect(session.read().timeline.pixelsPerSecond).toBe(1000);

  act(() => playback.dispatch({ type: 'pause' }));
  for (const time of [0, 10]) {
    fireEvent.click(screen.getByRole('button', { name: '收起时间线' }));
    act(() => playback.dispatch({ type: 'seek', time }));
    fireEvent.click(screen.getByRole('button', { name: '展开时间线' }));
    expect(session.read().timeline.scroll).toBe(time === 0 ? 0 : 9600);
  }
  fireEvent.click(screen.getByRole('button', { name: '收起时间线' }));
  act(() => playback.dispatch({ type: 'seek', time: 5 }));
  fireEvent.click(screen.getByRole('button', { name: '展开时间线' }));
  expect(timelineTimeToPixel(session.read().timeline, 5)).toBe(200);
  expect(JSON.stringify(document)).toBe(before);
  mounted.unmount(); session.dispose(); playback.dispose();
});

it.each(['tracks', 'curves'] as const)('pages %s during playback, including skipped screens and looping, without following paused seeks', mode => {
  const document = createCompositionDocument(schema), before = JSON.stringify(document);
  const playback = createPlaybackController({ duration: 10 });
  const session = createStudioSession(document, schema, 'test', playback);
  session.dispatch({ type: 'select', keyframes: { keys: [{ instanceId: document.rootInstanceId, parameter: 'x', keyframeId: document.instances[document.rootInstanceId].tracks.x.keyframes[0].id }] } });
  session.dispatch({ type: 'timeline', operation: { type: 'zoom', pixelsPerSecond: 1000, anchorPixel: 0 } });
  const operation = (op: TimelineOperation) => { if (op.type !== 'configure') session.dispatch({ type: 'timeline', operation: op }); };
  const mounted = render(<StrictMode><StudioThemeProvider><WorkspaceShell
    title="Test" saveStatus="Saved" actions={null} canvas={() => null}
    inspector={null} settings={null} history={null} transport={null} locked={false} onThemeChange={() => {}}
    timeline={<TimelineSessionView session={session} centerPlayheadOnShow followPlayback>{view => mode === 'tracks'
      ? <CompositionTimeline document={document} schema={schema} time={view.time} view={view} playing={playback.read().view.playing}
          selectedKeys={session.read().selection.keys.map(key => key.keyframeId)} operation={operation} seek={() => {}} move={async () => {}} />
      : <ValueGraphEditor active document={document} schema={schema} time={view.time} view={view} operation={operation}
          contextKey="test" locked={false} selectedInstances={[]} selectedKeys={[]} seek={() => {}} pause={() => {}}
          select={() => {}} toggle={() => {}} preview={() => {}} commit={async () => {}} />
    }</TimelineSessionView>}
  /></StudioThemeProvider></StrictMode>);
  const scroll = () => session.read().timeline.scroll;
  const advance = (seconds: number) => act(() => playback.dispatch({ type: 'advance', seconds }));
  act(() => playback.dispatch({ type: 'play' }));
  advance(.3); expect(scroll()).toBe(0);
  advance(.1); expect(scroll()).toBe(400);
  advance(1.1); expect(scroll()).toBe(1200);
  advance(8.4); expect(scroll()).toBe(9600);
  advance(.2); expect(scroll()).toBe(0);
  expect(session.read().timeline.pixelsPerSecond).toBe(1000);

  act(() => {
    playback.dispatch({ type: 'pause' });
    session.dispatch({ type: 'select', instances: [] });
    operation({ type: 'scroll', delta: 2000 });
    playback.dispatch({ type: 'seek', time: 6.5 });
  });
  expect(scroll()).toBe(2000);
  act(() => playback.dispatch({ type: 'play' }));
  expect(scroll()).toBe(6400);
  fireEvent.click(screen.getByRole('button', { name: '收起时间线' }));
  advance(1.1); expect(scroll()).toBe(6400);
  fireEvent.click(screen.getByRole('button', { name: '展开时间线' }));
  expect(timelineTimeToPixel(session.read().timeline, session.read().playback.time)).toBeCloseTo(200);
  expect(session.read().playback.playing).toBe(true);
  expect(JSON.stringify(document)).toBe(before);
  mounted.unmount(); session.dispose(); playback.dispose();
});
