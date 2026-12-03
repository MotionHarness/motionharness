// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,renderHook,screen} from '@testing-library/react';
import {
 DEFAULT_SKETCH_STROKE_COLOR,
 DEFAULT_SKETCH_TEXT_COLOR,
 hitTestSketchItem,
 simplifySketchPoints,
 sketchAnchorBounds,
 translateSketch,
} from '@motionharness/core/composition-markers';
import type {MarkerSketch} from '@motionharness/sdk';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {holdSketchFrame,sketchHoldsPlayhead,useMarkerSketch} from '../src/studio/useMarkerSketch.js';
import {createCanvasMarkerDrag} from '../src/studio/canvas-marker-drag.js';
import {AgentInput,type AgentNote} from '../src/components/agent/AgentInput.js';
import {useState} from 'react';
import {useStudioShortcuts} from '../src/studio/useStudioShortcuts.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('marker sketch geometry & drag', () => {
 it('simplifies strokes, computes bounds, hit-tests eraser, and translates sketch during drag', () => {
  const dense = Array.from({ length: 40 }, (_, i) => [i * 5, 100 + (i % 2) * 0.2] as const);
  const simplified = simplifySketchPoints(dense, 1.6);
  expect(simplified.length).toBeLessThan(dense.length);
  expect(simplified[0]).toEqual([0, 100]);

  const sketch: MarkerSketch = {
   items: [
    { kind: 'pen', color: '#ff3b30', strokeWidth: 4, points: [[20, 30], [80, 90]] },
    { kind: 'arrow', color: '#34c759', strokeWidth: 4, from: [80, 90], to: [160, 110] },
    { kind: 'text', color: '#f8fafc', fontSize: 28, x: 100, y: 40, text: '移到这里' },
   ],
  };
  const bounds = sketchAnchorBounds(sketch, { width: 640, height: 360 });
  expect(bounds).toBeDefined();
  expect(bounds!.x).toBeLessThanOrEqual(20);
  expect(bounds!.width).toBeGreaterThan(120);

  expect(hitTestSketchItem(sketch.items[0], 50, 60, 6)).toBe(true);
  expect(hitTestSketchItem(sketch.items[0], 300, 300, 6)).toBe(false);
  expect(hitTestSketchItem(sketch.items[2], 120, 52, 6)).toBe(true);

  const moved = translateSketch(sketch, 15, -10);
  expect(moved.items[0].kind === 'pen' && moved.items[0].points[0]).toEqual([35, 20]);
  expect(moved.items[1].kind === 'arrow' && moved.items[1].to).toEqual([175, 100]);

  const drag = createCanvasMarkerDrag(
   { settings: { width: 640, height: 360, fps: 30, duration: 5 } },
   [{
    id: 'm1', timeSpace: 'project', start: 1, label: 'AI 标记', stale: false, occurrences: [{ start: 1, end: 1 }],
    anchor: bounds!, sketch,
   }],
   [{ id: 'm1' }],
   'm1',
  );
  const updates = drag.move(10, 20);
  expect(updates[0].anchor!.x).toBeCloseTo(bounds!.x + 10, 1);
  expect(updates[0].sketch?.items[0].kind === 'pen' && updates[0].sketch.items[0].points[0]).toEqual([30, 50]);
 });
});

describe('useMarkerSketch state & local undo/redo', () => {
 it('defaults to pick, keeps separate light text color, supports per-stroke colors, eraser, and undo/redo', () => {
  const { result } = renderHook(() => useMarkerSketch({ compositionSize: { width: 1280, height: 720 } }));
  expect(result.current.tool).toBe('pick');
  expect(result.current.strokeColor).toBe(DEFAULT_SKETCH_STROKE_COLOR);
  expect(result.current.textColor).toBe(DEFAULT_SKETCH_TEXT_COLOR);

  act(() => { result.current.setTool('pen'); });
  expect(result.current.activeColor).toBe(DEFAULT_SKETCH_STROKE_COLOR);
  act(() => {
   result.current.beginPointer([10, 10], 1);
   result.current.movePointer([50, 50], 1);
   result.current.endPointer();
  });
  expect(result.current.items).toHaveLength(1);
  expect(result.current.canUndo).toBe(true);

  // Switch to custom color and draw a rectangle
  act(() => {
   result.current.setTool('rect');
   result.current.setActiveColor('#12ab34');
  });
  act(() => {
   result.current.beginPointer([100, 100], 1);
   result.current.movePointer([200, 180], 1);
   result.current.endPointer();
  });
  expect(result.current.items).toHaveLength(2);
  expect(result.current.items[1]).toMatchObject({ kind: 'rect', color: '#12ab34' });

  // Text tool defaults to light color independent of stroke color
  act(() => { result.current.setTool('text'); });
  expect(result.current.activeColor).toBe(DEFAULT_SKETCH_TEXT_COLOR);
  act(() => { result.current.beginPointer([300, 200], 1); });
  act(() => { result.current.updateTextValue('改大一点'); });
  act(() => { result.current.commitText(); });
  expect(result.current.items).toHaveLength(3);
  expect(result.current.items[2]).toMatchObject({ kind: 'text', color: DEFAULT_SKETCH_TEXT_COLOR, text: '改大一点' });

  // Undo & redo local stack
  act(() => { result.current.undo(); });
  expect(result.current.items).toHaveLength(2);
  expect(result.current.canRedo).toBe(true);
  act(() => { result.current.redo(); });
  expect(result.current.items).toHaveLength(3);

  // Eraser removes hit stroke as a single undoable step
  act(() => { result.current.setTool('eraser'); });
  act(() => {
   result.current.beginPointer([30, 30], 1);
   result.current.endPointer();
  });
  expect(result.current.items).toHaveLength(2);
  act(() => { result.current.undo(); });
  expect(result.current.items).toHaveLength(3);

  // Clear is undoable too
  act(() => { result.current.clear(); });
  expect(result.current.items).toHaveLength(0);
  act(() => { result.current.undo(); });
  expect(result.current.items).toHaveLength(3);
 });
});

describe('sketch exit gate & drawn time', () => {
 it('asks before leaving with unsaved drawings, and keeps the time of the first mark', () => {
  let now = 2;
  const { result } = renderHook(() => useMarkerSketch({ compositionSize: { width: 1280, height: 720 }, now: () => now }));
  const proceed = vi.fn();
  // Nothing drawn: leaving goes straight through.
  act(() => { result.current.requestExit(proceed); });
  expect(proceed).toHaveBeenCalledTimes(1);
  expect(result.current.exitRequest).toBe(false);

  act(() => { result.current.setTool('pen'); });
  act(() => { result.current.beginPointer([10, 10], 1); result.current.movePointer([60, 60], 1); result.current.endPointer(); });
  expect(result.current.startedAt).toBe(2);
  // The playhead moves; later marks belong to the sketch's original moment.
  now = 5;
  act(() => { result.current.beginPointer([100, 10], 1); result.current.movePointer([160, 60], 1); result.current.endPointer(); });
  expect(result.current.startedAt).toBe(2);

  act(() => { result.current.requestExit(proceed); });
  expect(result.current.exitRequest).toBe(true);
  expect(proceed).toHaveBeenCalledTimes(1);
  act(() => { result.current.resolveExit(false); });
  expect(result.current.exitRequest).toBe(false);
  expect(result.current.items).toHaveLength(2);
  expect(proceed).toHaveBeenCalledTimes(1);
  act(() => { result.current.requestExit(proceed); });
  act(() => { result.current.resolveExit(true); });
  expect(proceed).toHaveBeenCalledTimes(2);

  // Starting over after everything is gone takes the new moment.
  act(() => { result.current.reset('pen'); });
  expect(result.current.startedAt).toBeUndefined();
  act(() => { result.current.beginPointer([10, 10], 1); result.current.movePointer([60, 60], 1); result.current.endPointer(); });
  expect(result.current.startedAt).toBe(5);
 });
});

describe('sketch holds the playhead', () => {
 it('asks before play, step or a seek away from the drawn frame; pausing and the drawn frame pass', () => {
  expect(sketchHoldsPlayhead({type:'play'},false,1)).toBe(false);
  expect(sketchHoldsPlayhead({type:'play'},true,1)).toBe(true);
  expect(sketchHoldsPlayhead({type:'step'},true,1)).toBe(true);
  expect(sketchHoldsPlayhead({type:'seek',time:2},true,1)).toBe(true);
  expect(sketchHoldsPlayhead({type:'seek',time:1},true,1)).toBe(false);
  expect(sketchHoldsPlayhead({type:'pause'},true,1)).toBe(false);
 });
});

describe('AgentInput two-row marking bar', () => {
 function Harness({ submitSketch, onCancelSketch, initiallyPointing = true }: {
  submitSketch: (note: AgentNote) => Promise<void>; onCancelSketch: () => void; initiallyPointing?: boolean;
 }) {
  const [pointing, setPointing] = useState(initiallyPointing);
  const sketch = useMarkerSketch({ compositionSize: { width: 1280, height: 720 }, now: () => 3.25 });
  return <StudioThemeProvider>
   <button type="button" onClick={() => {
    sketch.setTool('pen');
    sketch.beginPointer([10, 10], 1);
    sketch.movePointer([80, 60], 1);
    sketch.endPointer();
   }}>Draw one stroke</button>
   <button type="button" onClick={() => sketch.setTool('pick')}>Force pick</button>
   <AgentInput
    locked={false}
    pointing={pointing}
    onPointingChange={setPointing}
    onCancelPending={() => {}}
    onActivate={() => {}}
    submit={async () => {}}
    timeLabel="00:01"
    upcoming={{ number: 7, color: '#169cff' }}
    sketch={sketch}
    sketchTime={sketch.startedAt === undefined ? undefined : `00:0${sketch.startedAt.toFixed(2)}`}
    onSubmitSketch={submitSketch}
    onCancelSketch={() => { onCancelSketch(); sketch.reset('pick'); setPointing(false); }}
   />
  </StudioThemeProvider>;
 }

 it('carries the pick key from the bar into the toolbar instead of fading it', () => {
  const animate = vi.fn(() => ({ cancel() {}, onfinish: null, oncancel: null }) as unknown as Animation);
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
   const at = this.classList.contains('studio-agent-point') ? 100 : this.classList.contains('studio-sketch-pick-btn') ? 40 : 0;
   return { left: at, top: at, width: 30, height: 30, right: at + 30, bottom: at + 30, x: at, y: at, toJSON() {} } as DOMRect;
  });
  try {
   render(<Harness submitSketch={async () => {}} onCancelSketch={() => {}} initiallyPointing={false}/>);
   fireEvent.click(document.querySelector('.studio-agent-point')!);
   const key = document.querySelector('.studio-sketch-pick-btn')!;
   const call = animate.mock.calls.find((_args, index) => animate.mock.contexts[index] === key) as unknown as [Keyframe[], KeyframeAnimationOptions];
   expect(call?.[0][0].transform).toBe('translate(60px,60px)');
   expect(call?.[1].duration).toBe(340);
  } finally { delete (HTMLElement.prototype as {animate?: unknown}).animate; }
 });

 it('keeps one toolbar row, swaps the top row in place, and saves at the drawn moment', async () => {
  const submitSketch = vi.fn(async (_note: AgentNote) => {});
  const onCancelSketch = vi.fn();
  render(<Harness submitSketch={submitSketch} onCancelSketch={onCancelSketch}/>);
  const bar = document.querySelector('.studio-agent-pair')!;
  expect(bar.getAttribute('data-mode')).toBe('marking');
  expect(screen.getByRole('button', { name: '点选 / 框选' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText(/画面可标记/)).toBeTruthy();
  // Colour and size stay in place, dimmed, where picking has no use for them.
  expect((screen.getByRole('radio', { name: '画笔颜色：红' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '粗' }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: 'Draw one stroke' }));
  expect(document.querySelector('.studio-agent-pair')).toBe(bar);
  expect(bar.getAttribute('data-mode')).toBe('composing');
  expect(screen.getByRole('textbox', { name: 'AI 标记评论' })).toBeTruthy();
  expect(screen.getByText('画于 00:03.25')).toBeTruthy();
  expect((screen.getByRole('radio', { name: '画笔颜色：红' }) as HTMLButtonElement).disabled).toBe(false);

  // One marker is one kind: picking waits while the drawing is unsaved, and the note stays
  // even if the tool is forced back to picking.
  const pick = screen.getByRole('button', { name: '点选 / 框选' }) as HTMLButtonElement;
  expect(pick.disabled).toBe(true);
  expect(pick.title).toBe('先保存或放弃当前笔迹');
  fireEvent.click(screen.getByRole('button', { name: 'Force pick' }));
  expect(screen.getByRole('textbox', { name: 'AI 标记评论' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '画笔' }));

  await act(async () => {
   fireEvent.click(screen.getByRole('button', { name: '保存为 AI 标记' }));
  });
  expect(submitSketch).toHaveBeenCalledTimes(1);
  expect(submitSketch.mock.calls[0]![0].sketch?.items).toHaveLength(1);
  expect(onCancelSketch).not.toHaveBeenCalled();
 });

 it('asks in the bar before discarding; Esc keeps drawing, Discard leaves', () => {
  const onCancelSketch = vi.fn();
  render(<Harness submitSketch={async () => {}} onCancelSketch={onCancelSketch}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Draw one stroke' }));

  fireEvent.keyDown(window, { key: 'Escape' });
  const strip = screen.getByRole('alertdialog');
  expect(strip.textContent).toContain('还有 1 处笔迹未保存');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '继续编辑' }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('.studio-sketch-bottom')!.hasAttribute('inert')).toBe(true);
  expect(onCancelSketch).not.toHaveBeenCalled();

  // A second Esc answers "keep editing".
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'AI 标记评论' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '退出标记' }));
  fireEvent.click(screen.getByRole('button', { name: '放弃' }));
  expect(onCancelSketch).toHaveBeenCalledTimes(1);
  expect(document.querySelector('.studio-agent-pair')!.hasAttribute('data-sketch-panel')).toBe(false);
 });

 it('carries words typed into the bar into the sketch note', () => {
  render(<Harness submitSketch={async () => {}} onCancelSketch={() => {}} initiallyPointing={false}/>);
  fireEvent.change(screen.getByRole('textbox', { name: '写给 Agent 的修改要求' }), { target: { value: '改成蓝色' } });
  fireEvent.click(screen.getByRole('button', { name: /点选标记/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Draw one stroke' }));
  expect((screen.getByRole('textbox', { name: 'AI 标记评论' }) as HTMLTextAreaElement).value).toBe('改成蓝色');
 });
});

describe('3-tier undo/redo priority', () => {
 it('routes Cmd+Z to draftUndo inside marker draft without leaking to global undo, and leaves text inputs native', () => {
  const globalUndo = vi.fn(), draftUndo = vi.fn();
  function ShortcutsHarness({ draftActive }: { draftActive: boolean }) {
   useStudioShortcuts({
    locked: false,
    toggle: () => {},
    step: () => {},
    undo: globalUndo,
    draftUndo,
    hasMarkerDraft: () => draftActive,
   });
   return <div><textarea aria-label="Note"/><button type="button">Toolbar</button></div>;
  }
  const { rerender } = render(<ShortcutsHarness draftActive={true}/>);
  // Tier 1: Inside textarea, native undo wins (neither draftUndo nor globalUndo fires)
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Note' }), { key: 'z', metaKey: true });
  expect(draftUndo).not.toHaveBeenCalled();
  expect(globalUndo).not.toHaveBeenCalled();

  // Tier 2: Focus on toolbar button during marker draft -> draftUndo fires, NEVER globalUndo
  fireEvent.keyDown(screen.getByRole('button', { name: 'Toolbar' }), { key: 'z', metaKey: true });
  expect(draftUndo).toHaveBeenCalledTimes(1);
  expect(globalUndo).not.toHaveBeenCalled();

  // Tier 3: Outside marker draft -> globalUndo fires
  rerender(<ShortcutsHarness draftActive={false}/>);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Toolbar' }), { key: 'z', metaKey: true });
  expect(globalUndo).toHaveBeenCalledTimes(1);
 });
});

describe('one question at a time, answered before anything goes on', () => {
 const draw = (sketch: ReturnType<typeof useMarkerSketch>, x = 10) => { sketch.beginPointer([x, 10], 1); sketch.movePointer([x + 50, 60], 1); sketch.endPointer(); };

 it('resolves with the answer, keeps the first request and settles it on reset', async () => {
  const { result } = renderHook(() => useMarkerSketch({ compositionSize: { width: 1280, height: 720 }, now: () => 1 }));
  await expect(result.current.requestExit(() => {})).resolves.toBe(true);
  act(() => { result.current.setTool('pen'); });
  act(() => { draw(result.current); });
  const first = vi.fn(), second = vi.fn();
  let kept!: Promise<boolean>, declined!: Promise<boolean>;
  act(() => { kept = result.current.requestExit(first); declined = result.current.requestExit(second); });
  await expect(declined).resolves.toBe(false);
  act(() => { result.current.resolveExit(false); });
  await expect(kept).resolves.toBe(false);
  expect(first).not.toHaveBeenCalled();
  let left!: Promise<boolean>;
  act(() => { left = result.current.requestExit(first); });
  act(() => { result.current.resolveExit(true); });
  await expect(left).resolves.toBe(true);
  expect(first).toHaveBeenCalledOnce(); expect(second).not.toHaveBeenCalled();
  let pending!: Promise<boolean>;
  act(() => { result.current.reset('pen'); draw(result.current); });
  act(() => { pending = result.current.requestExit(first); });
  act(() => { result.current.reset('pen'); });
  await expect(pending).resolves.toBe(false);
 });

 it('never brings strokes from another frame back by undo', () => {
  let now = 1;
  const { result } = renderHook(() => useMarkerSketch({ compositionSize: { width: 1280, height: 720 }, now: () => now }));
  act(() => { result.current.setTool('pen'); });
  act(() => { draw(result.current); });
  act(() => { result.current.clear(); });
  now = 4;
  act(() => { draw(result.current, 200); });
  expect(result.current.startedAt).toBe(4);
  act(() => { result.current.undo(); });
  act(() => { result.current.undo(); });
  expect(result.current.items).toHaveLength(0);
  expect(result.current.canUndo).toBe(false);
 });

 it('pulls any other move of the playhead back to the drawn frame and asks first', async () => {
  const { result } = renderHook(() => useMarkerSketch({ compositionSize: { width: 1280, height: 720 }, now: () => time }));
  let time = 2;
  const listeners = new Set<() => void>(), seeks: number[] = [];
  const playhead = { subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); }, time: () => time,
   seek: (next: number) => { seeks.push(next); time = next; listeners.forEach(listener => listener()); } };
  const move = (next: number) => { time = next; listeners.forEach(listener => listener()); };
  const reset = vi.fn(() => result.current.reset('pen'));
  const stop = holdSketchFrame(playhead, { heldFrame: () => result.current.heldFrame(), requestExit: proceed => result.current.requestExit(proceed), reset });
  move(3); expect(seeks).toEqual([]);
  move(2);
  act(() => { result.current.setTool('pen'); });
  act(() => { draw(result.current); });
  act(() => { move(7); });
  expect(time).toBe(2); expect(result.current.exitRequest).toBe(true);
  act(() => { move(9); });
  expect(time).toBe(2);
  act(() => { result.current.resolveExit(true); });
  expect(reset).toHaveBeenCalledOnce(); expect(time).toBe(7);
  stop();
 });
});
