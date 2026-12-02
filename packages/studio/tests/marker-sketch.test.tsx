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
import {useMarkerSketch} from '../src/studio/useMarkerSketch.js';
import {createCanvasMarkerDrag} from '../src/studio/canvas-marker-drag.js';
import {AgentInput} from '../src/components/agent/AgentInput.js';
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

describe('AgentInput two-row sketch panel & discard confirm', () => {
 it('shows two rows in pick mode, expands top row into composer while preserving toolbar, allows empty note save, and confirms discard on Esc', async () => {
  const submitSketch = vi.fn(async () => {});
  const onCancelSketch = vi.fn();
  function Harness() {
   const sketch = useMarkerSketch({ compositionSize: { width: 1280, height: 720 } });
   return <StudioThemeProvider>
    <button type="button" onClick={() => {
     sketch.setTool('pen');
     sketch.beginPointer([10, 10], 1);
     sketch.movePointer([80, 60], 1);
     sketch.endPointer();
    }}>Draw one stroke</button>
    <AgentInput
     locked={false}
     pointing={true}
     onPointingChange={() => {}}
     onCancelPending={() => {}}
     onActivate={() => {}}
     submit={async () => {}}
     timeLabel="00:01"
     upcoming={{ number: 7, color: '#169cff' }}
     sketch={sketch}
     onSubmitSketch={submitSketch}
     onCancelSketch={onCancelSketch}
    />
   </StudioThemeProvider>;
  }
  render(<Harness/>);
  // Pick mode starts in two-row layout with original hint and separated Pick + Draw groups
  expect(screen.getByRole('button', { name: '点选 / 框选' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: '画笔' })).toBeTruthy();
  expect(screen.getByText(/画面可标记/)).toBeTruthy();

  // Drawing a stroke switches top row into composer without hiding the bottom toolbar
  fireEvent.click(screen.getByRole('button', { name: 'Draw one stroke' }));
  expect(screen.getByRole('textbox', { name: 'AI 标记评论' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '画笔' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '橡皮擦' })).toBeTruthy();

  // Pressing Esc with unsaved sketch opens lightweight confirmation dialog instead of dropping silently
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(onCancelSketch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();

  // Saving with empty text is allowed because sketch has items
  await act(async () => {
   fireEvent.click(screen.getByRole('button', { name: '保存为 AI 标记' }));
  });
  expect(submitSketch).toHaveBeenCalledTimes(1);
  expect(submitSketch.mock.calls[0][0].sketch?.items).toHaveLength(1);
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
