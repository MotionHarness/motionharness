import {useCallback,useMemo,useRef,useState} from 'react';
import {
 DEFAULT_SKETCH_STROKE_COLOR,
 DEFAULT_SKETCH_TEXT_COLOR,
 SKETCH_MAX_ITEMS,
 SKETCH_MAX_TEXT_CHARS,
 SKETCH_MAX_TOTAL_POINTS,
 hitTestSketchItem,
 simplifySketchPoints,
 sketchAnchorBounds,
 sketchFontSize,
 sketchPointCount,
 sketchStrokeWidth,
 type ListedTimeMarker,
 type SketchSizePreset,
} from '@motionharness/core/composition-markers';
import type {MarkerAnchor,MarkerSketch,MarkerSketchItem,MarkerSketchPoint} from '@motionharness/sdk';

export type MarkerDrawTool = 'pick' | 'pen' | 'arrow' | 'rect' | 'ellipse' | 'text' | 'eraser';

export type SketchTextDraft = {
 index?: number;
 x: number;
 y: number;
 text: string;
 color: string;
 fontSize: number;
};

const MAX_HISTORY = 80;
const round = (v: number) => Math.round(v * 10) / 10;

export function isDrawTool(tool: MarkerDrawTool): boolean {
 return tool !== 'pick';
}

export function useMarkerSketch({ compositionSize, now }: {
 compositionSize: { width: number; height: number };
 /** The playback time; read when the first mark of a new sketch is put down. */
 now?: () => number;
}) {
 const [tool, setToolState] = useState<MarkerDrawTool>('pick');
 const [strokeColor, setStrokeColor] = useState<string>(DEFAULT_SKETCH_STROKE_COLOR);
 const [textColor, setTextColor] = useState<string>(DEFAULT_SKETCH_TEXT_COLOR);
 const [size, setSizeState] = useState<SketchSizePreset>('md');
 const [items, setItems] = useState<MarkerSketchItem[]>([]);
 const [previewItem, setPreviewItem] = useState<MarkerSketchItem>();
 const [hoveredEraseIndex, setHoveredEraseIndex] = useState<number>();
 const [textEditor, setTextEditor] = useState<SketchTextDraft>();
 const [past, setPast] = useState<MarkerSketchItem[][]>([]);
 const [future, setFuture] = useState<MarkerSketchItem[][]>([]);
 const [editingMarker, setEditingMarker] = useState<ListedTimeMarker>();
 const [limitNotice, setLimitNotice] = useState<string>('');
 /** The moment the sketch was drawn on: the time shown under its first mark. */
 const [startedAt, setStartedAt] = useState<number>();
 const startedAtRef = useRef<number | undefined>(undefined);
 /** Set once the user has let the sketch go, until it is actually cleared. */
 const releasedRef = useRef(false);
 /** A request to leave while drawings are unsaved, waiting for the user's answer. */
 const [exitRequest, setExitRequest] = useState<{ proceed(): void; settle(left: boolean): void }>();
 const exitRef = useRef(exitRequest);
 const nowRef = useRef(now); nowRef.current = now;
 const editingRef = useRef<ListedTimeMarker>(undefined);
 const dirtyRef = useRef(false);

 const itemsRef = useRef(items); itemsRef.current = items;
 const textEditorRef = useRef(textEditor); textEditorRef.current = textEditor;
 const sizeRef = useRef(size); sizeRef.current = size;
 const compRef = useRef(compositionSize); compRef.current = compositionSize;
 const strokeColorRef = useRef(strokeColor); strokeColorRef.current = strokeColor;
 const textColorRef = useRef(textColor); textColorRef.current = textColor;
 const toolRef = useRef(tool); toolRef.current = tool;
 editingRef.current = editingMarker;

 /** A new sketch belongs to the frame it was started on, whatever the playhead does next. */
 const captureStart = () => {
  if (itemsRef.current.length || textEditorRef.current || editingRef.current) return;
  const at = nowRef.current?.();
  // Strokes cleared at another frame must not come back by undo and be saved at this one.
  if (at !== startedAtRef.current) { setPast([]); setFuture([]); }
  startedAtRef.current = at;
  releasedRef.current = false;
  setStartedAt(at);
 };

 const activeGesture = useRef<
  | { kind: 'pen'; points: MarkerSketchPoint[]; color: string; strokeWidth: number }
  | { kind: 'arrow'; from: MarkerSketchPoint; to: MarkerSketchPoint; color: string; strokeWidth: number }
  | { kind: 'rect' | 'ellipse'; from: MarkerSketchPoint; to: MarkerSketchPoint; color: string; strokeWidth: number }
  | { kind: 'eraser'; pushed: boolean }
  | undefined
 >(undefined);

 const activeColor = tool === 'text' ? textColor : strokeColor;

 const pushCommit = useCallback((next: MarkerSketchItem[]) => {
  const prev = itemsRef.current;
  setPast(stack => [...stack.slice(-(MAX_HISTORY - 1)), prev]);
  setFuture([]);
  itemsRef.current = next;
  setItems(next);
 }, []);

 const commitText = useCallback((override?: SketchTextDraft): MarkerSketchItem[] => {
  const draft = override ?? textEditorRef.current;
  if (!draft) return itemsRef.current;
  const trimmed = draft.text.trim().slice(0, SKETCH_MAX_TEXT_CHARS);
  textEditorRef.current = undefined;
  setTextEditor(undefined);
  const current = itemsRef.current;
  if (!trimmed) {
   if (draft.index !== undefined && draft.index >= 0 && draft.index < current.length) {
    const next = current.filter((_, i) => i !== draft.index);
    pushCommit(next);
    return next;
   }
   return current;
  }
  const item: MarkerSketchItem = {
   kind: 'text',
   color: draft.color.toLowerCase(),
   fontSize: draft.fontSize,
   x: round(draft.x),
   y: round(draft.y),
   text: trimmed,
  };
  if (draft.index !== undefined && draft.index >= 0 && draft.index < current.length) {
   const prev = current[draft.index];
   if (JSON.stringify(prev) === JSON.stringify(item)) return current;
   const next = current.map((entry, i) => (i === draft.index ? item : entry));
   pushCommit(next);
   return next;
  }
  if (current.length >= SKETCH_MAX_ITEMS) {
   setLimitNotice('单条标记最多包含 120 处笔迹。');
   return current;
  }
  setLimitNotice('');
  const next = [...current, item];
  pushCommit(next);
  return next;
 }, [pushCommit]);

 const cancelText = useCallback(() => {
  textEditorRef.current = undefined;
  setTextEditor(undefined);
 }, []);

 const setTool = useCallback((next: MarkerDrawTool) => {
  if (textEditorRef.current) commitText();
  activeGesture.current = undefined;
  setPreviewItem(undefined);
  setHoveredEraseIndex(undefined);
  toolRef.current = next;
  setToolState(next);
 }, [commitText]);

 const setActiveColor = useCallback((hex: string) => {
  const normalized = hex.toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(normalized)) return;
  if (toolRef.current === 'text') {
   textColorRef.current = normalized;
   setTextColor(normalized);
   setTextEditor(cur => (cur ? { ...cur, color: normalized } : cur));
  } else {
   strokeColorRef.current = normalized;
   setStrokeColor(normalized);
  }
 }, []);

 const setSize = useCallback((next: SketchSizePreset) => {
  sizeRef.current = next;
  setSizeState(next);
  setTextEditor(cur => (cur ? { ...cur, fontSize: sketchFontSize(next, compRef.current.height) } : cur));
 }, []);

 const undo = useCallback(() => {
  if (textEditorRef.current) { cancelText(); return; }
  setPast(stack => {
   if (!stack.length) return stack;
   const previous = stack[stack.length - 1];
   const current = itemsRef.current;
   setFuture(redoStack => [...redoStack.slice(-(MAX_HISTORY - 1)), current]);
   itemsRef.current = previous;
   setItems(previous);
   return stack.slice(0, -1);
  });
 }, [cancelText]);

 const redo = useCallback(() => {
  if (textEditorRef.current) return;
  setFuture(stack => {
   if (!stack.length) return stack;
   const next = stack[stack.length - 1];
   const current = itemsRef.current;
   setPast(undoStack => [...undoStack.slice(-(MAX_HISTORY - 1)), current]);
   itemsRef.current = next;
   setItems(next);
   return stack.slice(0, -1);
  });
 }, []);

 const clear = useCallback(() => {
  cancelText();
  activeGesture.current = undefined;
  setPreviewItem(undefined);
  setHoveredEraseIndex(undefined);
  setLimitNotice('');
  if (itemsRef.current.length) pushCommit([]);
 }, [cancelText, pushCommit]);

 const reset = useCallback((nextTool: MarkerDrawTool = 'pick') => {
  activeGesture.current = undefined;
  textEditorRef.current = undefined;
  itemsRef.current = [];
  toolRef.current = nextTool;
  setToolState(nextTool);
  setItems([]);
  setPreviewItem(undefined);
  setHoveredEraseIndex(undefined);
  setTextEditor(undefined);
  setPast([]);
  setFuture([]);
  setEditingMarker(undefined);
  setLimitNotice('');
  setStartedAt(undefined);
  startedAtRef.current = undefined;
  releasedRef.current = false;
  // A reset answers a pending question: nothing remains to keep.
  const pending = exitRef.current;
  exitRef.current = undefined;
  setExitRequest(undefined);
  pending?.settle(false);
 }, []);

 const startEditing = useCallback((marker: ListedTimeMarker) => {
  activeGesture.current = undefined;
  textEditorRef.current = undefined;
  const loaded = marker.sketch?.items ? structuredClone([...marker.sketch.items]) : [];
  itemsRef.current = loaded;
  toolRef.current = 'pen';
  setToolState('pen');
  setItems(loaded);
  setPreviewItem(undefined);
  setHoveredEraseIndex(undefined);
  setTextEditor(undefined);
  setPast([]);
  setFuture([]);
  setEditingMarker(marker);
  setLimitNotice('');
  setStartedAt(marker.start);
  startedAtRef.current = marker.start;
  releasedRef.current = false;
 }, []);

 const eraseHitAt = useCallback((point: MarkerSketchPoint, tolerance: number): number | undefined => {
  const current = itemsRef.current;
  for (let i = current.length - 1; i >= 0; i--) {
   if (hitTestSketchItem(current[i], point[0], point[1], tolerance)) return i;
  }
  return undefined;
 }, []);

 const beginPointer = useCallback((point: MarkerSketchPoint, viewportScale: number) => {
  const currentTool = toolRef.current;
  if (currentTool === 'pick') return false;
  if (currentTool !== 'eraser') captureStart();
  if (currentTool === 'text') {
   if (textEditorRef.current) commitText();
   const hit = eraseHitAt(point, Math.max(8, 10 / Math.max(0.1, viewportScale)));
   const existing = hit !== undefined ? itemsRef.current[hit] : undefined;
   if (existing?.kind === 'text') {
    const next: SketchTextDraft = { index: hit, x: existing.x, y: existing.y, text: existing.text, color: existing.color, fontSize: existing.fontSize };
    textEditorRef.current = next;
    setTextEditor(next);
    return true;
   }
   const next: SketchTextDraft = {
    x: round(point[0]),
    y: round(point[1]),
    text: '',
    color: textColorRef.current,
    fontSize: sketchFontSize(sizeRef.current, compRef.current.height),
   };
   textEditorRef.current = next;
   setTextEditor(next);
   return true;
  }
  if (textEditorRef.current) commitText();
  if (currentTool === 'eraser') {
   const tol = Math.max(8, 12 / Math.max(0.1, viewportScale));
   const hit = eraseHitAt(point, tol);
   if (hit !== undefined) {
    const prev = itemsRef.current;
    const next = prev.filter((_, i) => i !== hit);
    setPast(stack => [...stack.slice(-(MAX_HISTORY - 1)), prev]);
    setFuture([]);
    itemsRef.current = next;
    setItems(next);
    setHoveredEraseIndex(undefined);
    activeGesture.current = { kind: 'eraser', pushed: true };
   } else {
    activeGesture.current = { kind: 'eraser', pushed: false };
   }
   return true;
  }
  if (itemsRef.current.length >= SKETCH_MAX_ITEMS) {
   setLimitNotice('单条标记最多包含 120 处笔迹。');
   return false;
  }
  setLimitNotice('');
  const strokeWidth = sketchStrokeWidth(sizeRef.current, compRef.current.height);
  const color = strokeColorRef.current;
  const p: MarkerSketchPoint = [round(point[0]), round(point[1])];
  if (currentTool === 'pen') {
   activeGesture.current = { kind: 'pen', points: [p], color, strokeWidth };
   setPreviewItem({ kind: 'pen', color, strokeWidth, points: [p] });
  } else if (currentTool === 'arrow') {
   activeGesture.current = { kind: 'arrow', from: p, to: p, color, strokeWidth };
   setPreviewItem({ kind: 'arrow', color, strokeWidth, from: p, to: p });
  } else {
   activeGesture.current = { kind: currentTool, from: p, to: p, color, strokeWidth };
   setPreviewItem({ kind: currentTool, color, strokeWidth, x: p[0], y: p[1], width: 1, height: 1 });
  }
  return true;
 }, [commitText, eraseHitAt]);

 const movePointer = useCallback((point: MarkerSketchPoint, viewportScale: number) => {
  const gesture = activeGesture.current;
  if (!gesture) {
   if (toolRef.current === 'eraser') {
    setHoveredEraseIndex(eraseHitAt(point, Math.max(8, 12 / Math.max(0.1, viewportScale))));
   } else {
    setHoveredEraseIndex(undefined);
   }
   return;
  }
  const p: MarkerSketchPoint = [round(point[0]), round(point[1])];
  if (gesture.kind === 'eraser') {
   const tol = Math.max(8, 12 / Math.max(0.1, viewportScale));
   const hit = eraseHitAt(point, tol);
   if (hit !== undefined) {
    const prev = itemsRef.current;
    if (!gesture.pushed) {
     setPast(stack => [...stack.slice(-(MAX_HISTORY - 1)), prev]);
     setFuture([]);
     gesture.pushed = true;
    }
    const next = prev.filter((_, i) => i !== hit);
    itemsRef.current = next;
    setItems(next);
   }
   return;
  }
  if (gesture.kind === 'pen') {
   const last = gesture.points[gesture.points.length - 1];
   if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= Math.max(1.2, 1.5 / Math.max(0.2, viewportScale))) {
    gesture.points.push(p);
    setPreviewItem({ kind: 'pen', color: gesture.color, strokeWidth: gesture.strokeWidth, points: [...gesture.points] });
   }
   return;
  }
  gesture.to = p;
  if (gesture.kind === 'arrow') {
   setPreviewItem({ kind: 'arrow', color: gesture.color, strokeWidth: gesture.strokeWidth, from: gesture.from, to: gesture.to });
  } else {
   const x = Math.min(gesture.from[0], gesture.to[0]);
   const y = Math.min(gesture.from[1], gesture.to[1]);
   const width = Math.max(1, Math.abs(gesture.to[0] - gesture.from[0]));
   const height = Math.max(1, Math.abs(gesture.to[1] - gesture.from[1]));
   setPreviewItem({ kind: gesture.kind, color: gesture.color, strokeWidth: gesture.strokeWidth, x, y, width, height });
  }
 }, [eraseHitAt]);

 const endPointer = useCallback(() => {
  const gesture = activeGesture.current;
  activeGesture.current = undefined;
  setPreviewItem(undefined);
  if (!gesture || gesture.kind === 'eraser') return;
  let item: MarkerSketchItem | undefined;
  if (gesture.kind === 'pen') {
   const remaining = Math.max(2, SKETCH_MAX_TOTAL_POINTS - sketchPointCount({ items: itemsRef.current }));
   const points = simplifySketchPoints(gesture.points, 1.6, Math.min(512, remaining));
   if (points.length) {
    item = { kind: 'pen', color: gesture.color, strokeWidth: gesture.strokeWidth, points };
   }
  } else if (gesture.kind === 'arrow') {
   if (Math.hypot(gesture.to[0] - gesture.from[0], gesture.to[1] - gesture.from[1]) >= 4) {
    item = { kind: 'arrow', color: gesture.color, strokeWidth: gesture.strokeWidth, from: gesture.from, to: gesture.to };
   }
  } else {
   const x = Math.min(gesture.from[0], gesture.to[0]);
   const y = Math.min(gesture.from[1], gesture.to[1]);
   const width = Math.abs(gesture.to[0] - gesture.from[0]);
   const height = Math.abs(gesture.to[1] - gesture.from[1]);
   if (width >= 3 && height >= 3) {
    item = { kind: gesture.kind, color: gesture.color, strokeWidth: gesture.strokeWidth, x: round(x), y: round(y), width: round(width), height: round(height) };
   }
  }
  if (!item) return;
  const next = [...itemsRef.current, item];
  if (sketchPointCount({ items: next }) > SKETCH_MAX_TOTAL_POINTS) {
   setLimitNotice('单条标记的画笔点数已达上限。');
   return;
  }
  pushCommit(next);
 }, [pushCommit]);

 const cancelPointer = useCallback(() => {
  activeGesture.current = undefined;
  setPreviewItem(undefined);
 }, []);

 const editTextAt = useCallback((index: number) => {
  const target = itemsRef.current[index];
  if (!target || target.kind !== 'text') return;
  if (textEditorRef.current) commitText();
  const next: SketchTextDraft = { index, x: target.x, y: target.y, text: target.text, color: target.color, fontSize: target.fontSize };
  textEditorRef.current = next;
  setTextEditor(next);
 }, [commitText]);

 const updateTextValue = useCallback((value: string) => {
  setTextEditor(cur => {
   if (!cur) return cur;
   const next = { ...cur, text: value.slice(0, SKETCH_MAX_TEXT_CHARS) };
   textEditorRef.current = next;
   return next;
  });
 }, []);

 const sketch: MarkerSketch | undefined = useMemo(() => (items.length ? { items } : undefined), [items]);
 const bounds: MarkerAnchor | undefined = useMemo(() => sketchAnchorBounds(sketch, compositionSize), [sketch, compositionSize.width, compositionSize.height]);
 const hasContent = items.length > 0 || Boolean(textEditor?.text.trim());
 const dirty = useMemo(() => {
  if (!editingMarker) return hasContent;
  const saved = editingMarker.sketch?.items ?? [];
  if (JSON.stringify(items) !== JSON.stringify(saved)) return true;
  if (textEditor) {
   const prevText = textEditor.index !== undefined && saved[textEditor.index]?.kind === 'text'
    ? (saved[textEditor.index] as Extract<MarkerSketchItem, { kind: 'text' }>).text
    : '';
   return textEditor.text.trim() !== prevText;
  }
  return false;
 }, [editingMarker, hasContent, items, textEditor]);

 dirtyRef.current = dirty;

 /** Every way out of marking passes here: with unsaved drawings the user is asked first.
 * Resolves true once `proceed` has run, false if the user kept the sketch. While one
 * question is open, later requests are declined rather than replacing what was asked. */
 const requestExit = useCallback((proceed: () => void): Promise<boolean> => {
  if (!dirtyRef.current) { proceed(); return Promise.resolve(true); }
  if (exitRef.current) return Promise.resolve(false);
  return new Promise<boolean>(settle => {
   exitRef.current = { proceed, settle };
   setExitRequest(exitRef.current);
  });
 }, []);
 const resolveExit = useCallback((discard: boolean) => {
  const request = exitRef.current;
  exitRef.current = undefined;
  setExitRequest(undefined);
  if (!request) return;
  if (discard) { releasedRef.current = true; request.proceed(); }
  request.settle(discard);
 }, []);

 /** The frame an unsaved sketch is pinned to, read outside React (e.g. from a session listener). */
 const heldFrame = useCallback(() => (dirtyRef.current && !releasedRef.current ? startedAtRef.current : undefined), []);

 const finalizeItems = useCallback((): MarkerSketchItem[] => {
  if (textEditorRef.current) return commitText();
  return itemsRef.current;
 }, [commitText]);

 return {
  tool,
  setTool,
  activeColor,
  setActiveColor,
  strokeColor,
  textColor,
  size,
  setSize,
  items,
  previewItem,
  hoveredEraseIndex,
  textEditor,
  updateTextValue,
  commitText,
  cancelText,
  editTextAt,
  canUndo: past.length > 0 || Boolean(textEditor),
  canRedo: future.length > 0,
  undo,
  redo,
  clear,
  reset,
  editingMarker,
  startEditing,
  sketch,
  bounds,
  hasContent,
  dirty,
  startedAt,
  exitRequest: Boolean(exitRequest),
  requestExit,
  resolveExit,
  heldFrame,
  limitNotice,
  beginPointer,
  movePointer,
  endPointer,
  cancelPointer,
  finalizeItems,
  setHoveredEraseIndex,
 };
}

export type MarkerSketchController = ReturnType<typeof useMarkerSketch>;

/** Pausing, or a seek onto the frame the sketch was drawn on, leaves an unsaved sketch alone;
 * anything else that moves the playhead would show it over another frame. */
export function sketchHoldsPlayhead(operation:{type:string;time?:number},dirty:boolean,startedAt?:number){
 if(!dirty||operation.type==='pause')return false;
 if(operation.type==='seek'&&startedAt!==undefined&&operation.time===startedAt)return false;
 return true;
}

/** The playhead as the host sees it: Pro's studio session or Standard's playback controller. */
export type SketchPlayhead = { subscribe(listener: () => void): () => void; time(): number; seek(time: number): void };

/** Catches every other way the playhead can move (marker and keyframe jumps, panels, the host):
 * an unsaved sketch pulls it back to its frame and asks, as an explicit seek would. */
export function holdSketchFrame(playhead: SketchPlayhead, sketch: { heldFrame(): number | undefined; requestExit(proceed: () => void): Promise<boolean>; reset(): void }) {
 return playhead.subscribe(() => {
  const held = sketch.heldFrame();
  if (held === undefined) return;
  const time = playhead.time();
  if (Math.abs(time - held) < 1e-9) return;
  playhead.seek(held);
  void sketch.requestExit(() => { sketch.reset(); playhead.seek(time); });
 });
}
