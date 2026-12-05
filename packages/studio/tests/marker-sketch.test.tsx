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
    { kind: 'line', color: '#ff9500', strokeWidth: 4, from: [10, 120], to: [150, 120] },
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
  expect(hitTestSketchItem(sketch.items[1], 80, 120, 6)).toBe(true);
  expect(hitTestSketchItem(sketch.items[1], 80, 160, 6)).toBe(false);
  expect(hitTestSketchItem(sketch.items[3], 120, 52, 6)).toBe(true);

  const moved = translateSketch(sketch, 15, -10);
  expect(moved.items[0].kind === 'pen' && moved.items[0].points[0]).toEqual([35, 20]);
  expect(moved.items[1].kind === 'line' && moved.items[1].to).toEqual([165, 110]);
  expect(moved.items[2].kind === 'arrow' && moved.items[2].to).toEqual([175, 100]);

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

  // Line tool supports Shift angle snapping and does not re-render host during live pointer moves
  let hostRenders = 0;
  const { result: perfHook } = renderHook(() => {
   hostRenders++;
   return useMarkerSketch({ compositionSize: { width: 1280, height: 720 } });
  });
  act(() => { perfHook.current.setTool('line'); });
  const rendersBeforeDrag = hostRenders;
  act(() => {
   perfHook.current.beginPointer([100, 100], 1);
   perfHook.current.movePointer([240, 112], 1, true);
   perfHook.current.movePointer([260, 108], 1, true);
  });
  // Live preview updates through external store -> 0 host re-renders while dragging!
  expect(hostRenders).toBe(rendersBeforeDrag);
  expect(perfHook.current.getLiveSnapshot().previewItem).toMatchObject({ kind: 'line', from: [100, 100], to: [260.2, 100] });
  act(() => { perfHook.current.endPointer(); });
  expect(perfHook.current.items).toHaveLength(1);
  expect(perfHook.current.items[0]).toMatchObject({ kind: 'line', from: [100, 100], to: [260.2, 100] });
  // Typing notes after initial non-empty transition triggers 0 host re-renders
  act(() => { perfHook.current.setNotes('a'); });
  const rendersWhileTyping = hostRenders;
  act(() => {
   perfHook.current.setNotes('ab');
   perfHook.current.setNotes('abc');
   perfHook.current.setNotes('abcd');
   perfHook.current.setNotes('abcde');
  });
  expect(hostRenders).toBe(rendersWhileTyping);
  expect(perfHook.current.notes).toBe('abcde');

  // Shift ray clamping at canvas edge preserves exact 45-degree angle
  const { result: edgeHook } = renderHook(() => useMarkerSketch({ compositionSize: { width: 240, height: 240 } }));
  act(() => { edgeHook.current.setTool('line'); });
  act(() => {
   edgeHook.current.beginPointer([230, 50], 1);
   edgeHook.current.movePointer([240, 70], 1, true);
   edgeHook.current.endPointer([240, 70], 1, true);
  });
  expect(edgeHook.current.items[0]).toMatchObject({ kind: 'line', from: [230, 50], to: [240, 60] });

  // Undo during an active in-progress stroke cancels it and returns true so pointerup is a no-op
  act(() => { edgeHook.current.beginPointer([20, 20], 1); edgeHook.current.movePointer([120, 20], 1); });
  act(() => { expect(edgeHook.current.undo()).toBe(true); });
  act(() => { edgeHook.current.endPointer([120, 20], 1, false); });
  expect(edgeHook.current.items).toHaveLength(1);

  // Undo during an active eraser drag cancels eraser hits instead of deleting wrong indices after undo
  act(() => {
   edgeHook.current.beginPointer([10, 100], 1);
   edgeHook.current.movePointer([100, 100], 1);
   edgeHook.current.endPointer([100, 100], 1, false);
  });
  expect(edgeHook.current.items).toHaveLength(2);
  act(() => { edgeHook.current.setTool('eraser'); });
  act(() => { edgeHook.current.beginPointer([50, 100], 1); });
  act(() => { expect(edgeHook.current.undo()).toBe(true); });
  act(() => { edgeHook.current.endPointer([50, 100], 1, false); });
  expect(edgeHook.current.items).toHaveLength(2);
 });

 it('undoes and redoes notes and strokes in exact chronological order (1 text -> 2 line -> 3 text)', () => {
  const { result } = renderHook(() => useMarkerSketch({ compositionSize: { width: 1280, height: 720 } }));
  act(() => { result.current.setNotes('改亮一点', { discrete: true }); });
  act(() => {
   result.current.setTool('line');
   result.current.beginPointer([10, 20], 1);
   result.current.movePointer([120, 20], 1);
   result.current.endPointer();
  });
  act(() => { result.current.setNotes('改亮一点，加阴影', { discrete: true }); });
  expect(result.current.notes).toBe('改亮一点，加阴影');
  expect(result.current.items).toHaveLength(1);

  // Undo 3 (second text edit) -> line and first text remain
  act(() => { expect(result.current.undo()).toBe(true); });
  expect(result.current.notes).toBe('改亮一点');
  expect(result.current.items).toHaveLength(1);

  // Undo 2 (line stroke) -> first text still remains
  act(() => { expect(result.current.undo()).toBe(true); });
  expect(result.current.notes).toBe('改亮一点');
  expect(result.current.items).toHaveLength(0);

  // Undo 1 (first text edit) -> draft is now empty
  act(() => { expect(result.current.undo()).toBe(true); });
  expect(result.current.notes).toBe('');
  expect(result.current.items).toHaveLength(0);
  expect(result.current.dirty).toBe(false);

  // Further undo returns false so caller can fall through to global undo
  act(() => { expect(result.current.undo()).toBe(false); });

  // Redo restores 1 -> 2 -> 3 in exact forward chronological order
  act(() => { expect(result.current.redo()).toBe(true); });
  expect(result.current.notes).toBe('改亮一点');
  expect(result.current.items).toHaveLength(0);
  act(() => { expect(result.current.redo()).toBe(true); });
  expect(result.current.notes).toBe('改亮一点');
  expect(result.current.items).toHaveLength(1);
  act(() => { expect(result.current.redo()).toBe(true); });
  expect(result.current.notes).toBe('改亮一点，加阴影');
  expect(result.current.items).toHaveLength(1);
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

describe('AgentInput unified base bar & floating upper tray', () => {
 function Harness({ submitSketch, onCancelSketch, initiallyPointing = true }: {
  submitSketch: (note: AgentNote) => Promise<void>; onCancelSketch: () => void; initiallyPointing?: boolean;
 }) {
  const [pointing, setPointing] = useState(initiallyPointing);
  const [pending, setPending] = useState<{ time: number; number: number; color: string }>();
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
    pending={pending}
    onPointingChange={setPointing}
    onCancelPending={() => setPending(undefined)}
    onActivate={() => setPending({ time: 1, number: 7, color: '#169cff' })}
    submit={async () => {}}
    timeLabel="00:01"
    upcoming={{ number: 7, color: '#169cff' }}
    types={{}}
    onTypeChange={() => {}}
    sketch={sketch}
    sketchTime={sketch.startedAt === undefined ? undefined : `00:0${sketch.startedAt.toFixed(2)}`}
    onSubmitSketch={submitSketch}
    onCancelSketch={() => { onCancelSketch(); sketch.reset('pick'); setPointing(false); }}
   />
  </StudioThemeProvider>;
 }

 it('keeps the same pick button and textarea DOM nodes across Rest, To Agent Open, and Marking, toggles on/off, and switches directly from To Agent Open', () => {
  const animate = vi.fn(() => ({ cancel() {}, onfinish: null, oncancel: null }) as unknown as Animation);
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  try {
   render(<Harness submitSketch={async () => {}} onCancelSketch={() => {}} initiallyPointing={false}/>);
   const pickBtn = document.querySelector('.studio-agent-point')!;
   const textarea = document.querySelector('.studio-agent-text')!;
   expect(animate).not.toHaveBeenCalled();

   // Open To Agent by focusing input -> single glass box expands upward with Range/Keep visible
   fireEvent.focus(textarea);
   expect(document.querySelector('.studio-agent-expand')?.hasAttribute('data-open')).toBe(true);
   expect(document.querySelector('.studio-agent-point')).toBe(pickBtn);
   expect(document.querySelector('.studio-agent-text')).toBe(textarea);
   const rangeCheckbox = screen.getByRole('checkbox', { name: '范围' });
   const keepCheckbox = screen.getByRole('checkbox', { name: '保留' });

   // Clicking "点选标记" while To Agent is open switches directly into marking without remounting Range/Keep
   fireEvent.mouseDown(pickBtn);
   fireEvent.click(pickBtn);
   expect(pickBtn.getAttribute('aria-pressed')).toBe('true');
   expect(document.querySelector('.studio-agent-pair')?.hasAttribute('data-sketch-panel')).toBe(true);
   expect(document.querySelector('.studio-agent-point')).toBe(pickBtn);
   expect(document.querySelector('.studio-agent-text')).toBe(textarea);
   expect(screen.getByRole('checkbox', { name: '范围' })).toBe(rangeCheckbox);
   expect(screen.getByRole('checkbox', { name: '保留' })).toBe(keepCheckbox);

   // Clicking "点选标记" a second time toggles marking OFF cleanly
   fireEvent.mouseDown(pickBtn);
   fireEvent.click(pickBtn);
   expect(pickBtn.getAttribute('aria-pressed')).toBe('false');
   expect(document.querySelector('.studio-agent-pair')?.hasAttribute('data-sketch-panel')).toBe(false);
   expect(document.querySelector('.studio-agent-point')).toBe(pickBtn);
   expect(document.querySelector('.studio-agent-text')).toBe(textarea);
   expect(animate).not.toHaveBeenCalled();
  } finally { delete (HTMLElement.prototype as {animate?: unknown}).animate; }
 });

 it('surfaces progressive-disclosure drawing controls alongside tag colour, Range and Keep in the upper tray and saves at the drawn moment', async () => {
  const submitSketch = vi.fn(async (_note: AgentNote) => {});
  const onCancelSketch = vi.fn();
  render(<Harness submitSketch={submitSketch} onCancelSketch={onCancelSketch}/>);
  const bar = document.querySelector('.studio-agent-pair')!;
  expect(bar.getAttribute('data-mode')).toBe('marking');
  expect(document.querySelector('.studio-agent-point')?.getAttribute('aria-pressed')).toBe('true');
  // No standalone undo/redo buttons on the toolbar (unified Cmd/Ctrl+Z owns history).
  expect(screen.queryByRole('button', { name: '撤销笔迹' })).toBeNull();
  expect(screen.queryByRole('button', { name: '重做笔迹' })).toBeNull();
  // Colour and size collapse to single triggers, dimmed while pick tool is active.
  expect((screen.getByRole('button', { name: '画笔颜色' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '粗细：中' }) as HTMLButtonElement).disabled).toBe(true);
  // Range and Keep are directly visible in the upper tray.
  expect(screen.getByText('范围')).toBeTruthy();
  expect(screen.getByText('保留')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Draw one stroke' }));
  expect(document.querySelector('.studio-agent-pair')).toBe(bar);
  expect(bar.getAttribute('data-mode')).toBe('composing');
  expect(screen.getByRole('textbox', { name: 'AI 标记评论' })).toBeTruthy();
  const drawnTime = screen.getByText('00:03.25');
  expect(drawnTime.getAttribute('title')).toBe('笔迹画在这一刻，保存时标记也落在这里');
  expect((screen.getByRole('button', { name: '画笔颜色' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: '粗细：中' }) as HTMLButtonElement).disabled).toBe(false);

  // Even if the tool is forced back to pick, the note stays right in the base row.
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

 it('asks in the upper tray before discarding; Esc keeps drawing, Discard leaves', () => {
  const onCancelSketch = vi.fn();
  render(<Harness submitSketch={async () => {}} onCancelSketch={onCancelSketch}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Draw one stroke' }));

  fireEvent.keyDown(window, { key: 'Escape' });
  const strip = screen.getByRole('alertdialog');
  expect(strip.textContent).toContain('还有 1 处笔迹未保存');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '继续编辑' }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onCancelSketch).not.toHaveBeenCalled();

  // A second Esc answers "keep editing".
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'AI 标记评论' })).toBeTruthy();

  // Clicking the fixed pick button again with unsaved strokes asks in the tray; Discard leaves.
  fireEvent.click(document.querySelector('.studio-agent-point')!);
  fireEvent.click(screen.getByRole('button', { name: '放弃' }));
  expect(onCancelSketch).toHaveBeenCalledTimes(1);
  expect(document.querySelector('.studio-agent-pair')!.hasAttribute('data-sketch-panel')).toBe(false);
 });

 it('carries words typed into To Agent seamlessly into the sketch note without losing them', () => {
  render(<Harness submitSketch={async () => {}} onCancelSketch={() => {}} initiallyPointing={false}/>);
  const textarea = screen.getByRole('textbox', { name: '写给 Agent 的修改要求' }) as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: '改成蓝色' } });
  fireEvent.mouseDown(document.querySelector('.studio-agent-point')!);
  fireEvent.click(document.querySelector('.studio-agent-point')!);
  expect((screen.getByRole('textbox', { name: 'AI 标记评论' }) as HTMLTextAreaElement).value).toBe('改成蓝色');
  fireEvent.click(screen.getByRole('button', { name: 'Draw one stroke' }));
  expect((screen.getByRole('textbox', { name: 'AI 标记评论' }) as HTMLTextAreaElement).value).toBe('改成蓝色');
 });
});

describe('chronological undo/redo routing', () => {
 it('routes Cmd+Z inside sketch notes chronologically and falls through to global undo once empty (ignoring repeat)', () => {
  const globalUndo = vi.fn();
  let remainingDraftSteps = 2;
  const draftUndo = vi.fn(() => {
   if (remainingDraftSteps > 0) { remainingDraftSteps--; return true; }
   return false;
  });
  function ShortcutsHarness() {
   useStudioShortcuts({
    locked: false,
    toggle: () => {},
    step: () => {},
    undo: globalUndo,
    draftUndo,
    hasMarkerDraft: () => remainingDraftSteps > 0,
   });
   return <div data-sketch-panel="">
    <textarea aria-label="SketchNote" data-sketch-notes=""/>
    <textarea aria-label="PlainNote"/>
    <button type="button">Toolbar</button>
   </div>;
  }
  render(<ShortcutsHarness/>);
  // Plain text inputs outside sketch keep native browser undo
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'PlainNote' }), { key: 'z', metaKey: true });
  expect(draftUndo).not.toHaveBeenCalled();
  expect(globalUndo).not.toHaveBeenCalled();

  // Inside sketch notes textarea: Cmd+Z runs chronological draftUndo first
  const sketchBox = screen.getByRole('textbox', { name: 'SketchNote' });
  fireEvent.keyDown(sketchBox, { key: 'z', metaKey: true });
  fireEvent.keyDown(sketchBox, { key: 'z', metaKey: true });
  expect(draftUndo).toHaveBeenCalledTimes(2);
  expect(globalUndo).not.toHaveBeenCalled();

  // Key-repeat at empty boundary does NOT overshoot into global undo
  fireEvent.keyDown(sketchBox, { key: 'z', metaKey: true, repeat: true });
  expect(globalUndo).not.toHaveBeenCalled();

  // Fresh non-repeat Cmd+Z once draft is completely empty falls through to global undo
  fireEvent.keyDown(sketchBox, { key: 'z', metaKey: true, repeat: false });
  expect(globalUndo).toHaveBeenCalledTimes(1);
 });

 it('replays Redo in true LIFO order across the draft/project boundary', () => {
  const events: string[] = [];
  let draftSteps = 1;
  let draftRedos = 0;
  function CrossBoundaryHarness() {
   useStudioShortcuts({
    locked: false,
    toggle: () => {},
    step: () => {},
    undo: () => { events.push('project-undo'); },
    redo: () => { events.push('project-redo'); },
    draftUndo: () => {
     if (draftSteps > 0) { draftSteps--; draftRedos++; events.push('draft-undo'); return true; }
     return false;
    },
    draftRedo: () => {
     if (draftRedos > 0) { draftRedos--; draftSteps++; events.push('draft-redo'); return true; }
     return false;
    },
    hasMarkerDraft: () => draftSteps > 0,
   });
   return <div data-sketch-panel=""><button type="button">Stage</button></div>;
  }
  render(<CrossBoundaryHarness/>);
  const stage = screen.getByRole('button', { name: 'Stage' });
  fireEvent.keyDown(stage, { key: 'z', metaKey: true });
  fireEvent.keyDown(stage, { key: 'z', metaKey: true });
  fireEvent.keyDown(stage, { key: 'z', metaKey: true, shiftKey: true });
  fireEvent.keyDown(stage, { key: 'z', metaKey: true, shiftKey: true });
  expect(events).toEqual(['draft-undo', 'project-undo', 'project-redo', 'draft-redo']);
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

 it('preserves non-zero sketch start time, preserves existing range on edit, and makes base row inert during discard confirm', async () => {
  const submitSketch = vi.fn(async (_note: AgentNote) => {});
  function RangeHarness() {
   const [pointing, setPointing] = useState(false);
   const sketch = useMarkerSketch({ compositionSize: { width: 1280, height: 720 }, now: () => 3.25 });
   return <StudioThemeProvider>
    <button type="button" onClick={() => {
     sketch.setTool('pen');
     sketch.beginPointer([10, 10], 1);
     sketch.movePointer([80, 60], 1);
     sketch.endPointer();
    }}>Draw at 3.25</button>
    <button type="button" onClick={() => {
     sketch.startEditing({
      id: 'm-range', timeSpace: 'project', start: 3.25, end: 5.25, label: 'AI 标记', notes: 'keep range',
      stale: false, occurrences: [{ start: 3.25, end: 5.25 }],
      sketch: { items: [{ kind: 'line', color: '#ff3b30', strokeWidth: 4, from: [10, 10], to: [90, 60] }] },
     });
     setPointing(true);
    }}>Edit range marker</button>
    <AgentInput
     locked={false}
     pointing={pointing}
     onPointingChange={setPointing}
     onCancelPending={() => {}}
     onActivate={() => {}}
     submit={async () => {}}
     timeLabel="00:03.25"
     currentTime={3.25}
     upcoming={{ number: 2, color: '#169cff' }}
     types={{}}
     onTypeChange={() => {}}
     sketch={sketch}
     sketchTime={sketch.startedAt === undefined ? undefined : `00:0${sketch.startedAt.toFixed(2)}`}
     onSubmitSketch={submitSketch}
     onCancelSketch={() => { sketch.reset('pick'); setPointing(false); }}
    />
   </StudioThemeProvider>;
  }

  render(<RangeHarness/>);
  // Enter marking from rest at 3.25s, draw, and verify submitted start is NOT 0.
  fireEvent.click(document.querySelector('.studio-agent-point')!);
  fireEvent.click(screen.getByRole('button', { name: 'Draw at 3.25' }));
  // Verify discard confirm sets base row inert and blocks Enter submit.
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(document.querySelector('.studio-agent-base')?.hasAttribute('inert')).toBe(true);
  fireEvent.keyDown(window, { key: 'Enter' });
  expect(submitSketch).not.toHaveBeenCalled();
  // Cancel discard confirm and save -> start should not be overwritten to 0.
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  await act(async () => {
   fireEvent.click(screen.getByRole('button', { name: '保存为 AI 标记' }));
  });
  expect(submitSketch).toHaveBeenCalledTimes(1);
  expect(submitSketch.mock.calls[0]![0].start).toBeUndefined();
  expect(submitSketch.mock.calls[0]![0].duration).toBe(0);

  // Edit an existing 3.25-5.25s range marker and save -> range (duration=2) preserved, start NOT 0.
  fireEvent.click(screen.getByRole('button', { name: 'Edit range marker' }));
  await act(async () => {
   fireEvent.click(screen.getByRole('button', { name: '保存为 AI 标记' }));
  });
  expect(submitSketch).toHaveBeenCalledTimes(2);
  expect(submitSketch.mock.calls[1]![0].start).toBeUndefined();
  expect(submitSketch.mock.calls[1]![0].duration).toBe(2);
 });
});
