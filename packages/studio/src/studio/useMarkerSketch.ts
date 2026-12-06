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

export type MarkerDrawTool = 'pick' | 'pen' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'text' | 'eraser';

export type SketchTextDraft = {
 index?: number;
 x: number;
 y: number;
 text: string;
 color: string;
 fontSize: number;
};

/** High-frequency interactive overlay state kept outside React root state so dragging
 * never re-renders CompositionStudio or StandardWorkspace. */
export type MarkerSketchLiveState = {
 previewItem?: MarkerSketchItem;
 hoveredEraseIndex?: number;
 erasingIndices?: ReadonlySet<number>;
};

/** Notes text + caret state kept in an external store so typing never re-renders the Studio root. */
export type MarkerSketchNotesSnapshot = {
 value: string;
 /** Monotonically incremented on undo/redo so the textarea restores the saved caret range. */
 historyNonce: number;
 selection?: readonly [number, number];
};

type ChronologicalSnapshot = {
 items: MarkerSketchItem[];
 notes: string;
 selection?: readonly [number, number];
};

const MAX_HISTORY = 80;
const NOTES_BURST_MS = 450;
const EMPTY_LIVE: MarkerSketchLiveState = {};
const round = (v: number) => Math.round(v * 10) / 10;

export function isDrawTool(tool: MarkerDrawTool): boolean {
 return tool !== 'pick';
}

/** Snap a segment endpoint to 0/45/90-degree increments and clamp along the exact snapped ray
 * so edges of the canvas never bend the angle. */
function snapSegmentPoint(from: MarkerSketchPoint, to: MarkerSketchPoint, bounds: { width: number; height: number }): MarkerSketchPoint {
 const dx = to[0] - from[0];
 const dy = to[1] - from[1];
 const len = Math.hypot(dx, dy);
 if (len < 1e-3) return to;
 const step = Math.PI / 4;
 const angle = Math.round(Math.atan2(dy, dx) / step) * step;
 const ux = Math.cos(angle);
 const uy = Math.sin(angle);
 let maxLen = len;
 if (ux > 1e-6) maxLen = Math.min(maxLen, (bounds.width - from[0]) / ux);
 else if (ux < -1e-6) maxLen = Math.min(maxLen, -from[0] / ux);
 if (uy > 1e-6) maxLen = Math.min(maxLen, (bounds.height - from[1]) / uy);
 else if (uy < -1e-6) maxLen = Math.min(maxLen, -from[1] / uy);
 const clampedLen = Math.max(0, maxLen);
 return [
  round(Math.max(0, Math.min(bounds.width, from[0] + ux * clampedLen))),
  round(Math.max(0, Math.min(bounds.height, from[1] + uy * clampedLen))),
 ];
}

/** Snap a box endpoint to a square/circle when Shift is held. */
function snapBoxPoint(from: MarkerSketchPoint, to: MarkerSketchPoint, bounds: { width: number; height: number }): MarkerSketchPoint {
 const dx = to[0] - from[0];
 const dy = to[1] - from[1];
 const side = Math.max(Math.abs(dx), Math.abs(dy));
 const sx = dx < 0 ? -1 : 1;
 const sy = dy < 0 ? -1 : 1;
 const maxW = sx > 0 ? bounds.width - from[0] : from[0];
 const maxH = sy > 0 ? bounds.height - from[1] : from[1];
 const clamped = Math.max(1, Math.min(side, maxW, maxH));
 return [round(from[0] + sx * clamped), round(from[1] + sy * clamped)];
}

export function useMarkerSketch({ compositionSize, now }: {
 compositionSize: { width: number; height: number };
 /** The playback time; read when the first mark of a new sketch is put down. */
 now?: () => number;
}) {
 const [tool, setToolState] = useState<MarkerDrawTool>('pick');
 /** Remembers the last non-pick, non-pen tool so the compact toolbar can surface it directly. */
 const [secondaryTool, setSecondaryTool] = useState<Exclude<MarkerDrawTool, 'pick' | 'pen'>>('line');
 const [strokeColor, setStrokeColor] = useState<string>(DEFAULT_SKETCH_STROKE_COLOR);
 const [textColor, setTextColor] = useState<string>(DEFAULT_SKETCH_TEXT_COLOR);
 const [size, setSizeState] = useState<SketchSizePreset>('md');
 const [items, setItems] = useState<MarkerSketchItem[]>([]);
 // Coarse boolean flags for root layout/dirty gating — avoids re-rendering Studio root on every keystroke.
 const [hasNotesText, setHasNotesText] = useState<boolean>(false);
 const [notesModified, setNotesModified] = useState<boolean>(false);
 const [textEditor, setTextEditor] = useState<SketchTextDraft>();
 const [editingMarker, setEditingMarker] = useState<ListedTimeMarker>();
 const [limitNotice, setLimitNotice] = useState<string>('');
 const limitNoticeRef = useRef(limitNotice); limitNoticeRef.current = limitNotice;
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

 // Baseline references for O(1) dirty checking in common cases.
 const baselineItemsRef = useRef<MarkerSketchItem[]>([]);
 const baselineNotesRef = useRef<string>('');

 // Chronological unified undo/redo stack for the active draft ({ items, notes, selection }).
 const pastRef = useRef<ChronologicalSnapshot[]>([]);
 const futureRef = useRef<ChronologicalSnapshot[]>([]);
 const lastNoteBurstAtRef = useRef<number>(0);
 const noteBurstOpenRef = useRef<boolean>(false);

 // External store for high-frequency live drawing/eraser preview (0 root re-renders).
 const liveRef = useRef<MarkerSketchLiveState>(EMPTY_LIVE);
 const liveListenersRef = useRef(new Set<() => void>());
 const emitLive = useCallback((next: MarkerSketchLiveState) => {
  const prev = liveRef.current;
  if (
   prev.previewItem === next.previewItem
   && prev.hoveredEraseIndex === next.hoveredEraseIndex
   && prev.erasingIndices === next.erasingIndices
  ) return;
  liveRef.current = next;
  for (const listener of liveListenersRef.current) listener();
 }, []);
 const subscribeLive = useCallback((listener: () => void) => {
  liveListenersRef.current.add(listener);
  return () => { liveListenersRef.current.delete(listener); };
 }, []);
 const getLiveSnapshot = useCallback(() => liveRef.current, []);

 // External store for note text & caret position (0 root re-renders while typing).
 const notesSnapRef = useRef<MarkerSketchNotesSnapshot>({ value: '', historyNonce: 0 });
 const notesListenersRef = useRef(new Set<() => void>());
 const hasNotesTextRef = useRef(false);
 const notesModifiedRef = useRef(false);
 const emitNotes = useCallback((value: string, selection?: readonly [number, number], bumpHistory = false) => {
  const prev = notesSnapRef.current;
  const nextHistoryNonce = bumpHistory ? prev.historyNonce + 1 : prev.historyNonce;
  if (prev.value === value && prev.historyNonce === nextHistoryNonce && prev.selection === selection) return;
  notesSnapRef.current = { value, historyNonce: nextHistoryNonce, selection };
  for (const listener of notesListenersRef.current) listener();
  const nextHas = Boolean(value.trim());
  if (nextHas !== hasNotesTextRef.current) {
   hasNotesTextRef.current = nextHas;
   setHasNotesText(nextHas);
  }
  const nextMod = value !== baselineNotesRef.current;
  if (nextMod !== notesModifiedRef.current) {
   notesModifiedRef.current = nextMod;
   setNotesModified(nextMod);
  }
 }, []);
 const subscribeNotes = useCallback((listener: () => void) => {
  notesListenersRef.current.add(listener);
  return () => { notesListenersRef.current.delete(listener); };
 }, []);
 const getNotesSnapshot = useCallback(() => notesSnapRef.current, []);

 const itemsRef = useRef(items); itemsRef.current = items;
 const textEditorRef = useRef(textEditor); textEditorRef.current = textEditor;
 const sizeRef = useRef(size); sizeRef.current = size;
 const compRef = useRef(compositionSize); compRef.current = compositionSize;
 const strokeColorRef = useRef(strokeColor); strokeColorRef.current = strokeColor;
 const textColorRef = useRef(textColor); textColorRef.current = textColor;
 const toolRef = useRef(tool); toolRef.current = tool;
 editingRef.current = editingMarker;

 const sealNotesBurst = useCallback(() => {
  noteBurstOpenRef.current = false;
  lastNoteBurstAtRef.current = 0;
 }, []);

 const pushSnapshot = useCallback((snapshot: ChronologicalSnapshot) => {
  const stack = pastRef.current;
  pastRef.current = stack.length >= MAX_HISTORY
   ? [...stack.slice(-(MAX_HISTORY - 1)), snapshot]
   : [...stack, snapshot];
  futureRef.current = [];
 }, []);

 /** A new sketch belongs to the frame it was started on, whatever the playhead does next. */
 const captureStart = () => {
  if (itemsRef.current.length || notesSnapRef.current.value.trim() || textEditorRef.current || editingRef.current) return;
  const at = nowRef.current?.();
  // Strokes cleared at another frame must not come back by undo and be saved at this one.
  if (at !== startedAtRef.current) {
   pastRef.current = [];
   futureRef.current = [];
   sealNotesBurst();
   startedAtRef.current = at;
   setStartedAt(at);
  }
  releasedRef.current = false;
 };

 const activeGesture = useRef<
  | { kind: 'pen'; points: MarkerSketchPoint[]; color: string; strokeWidth: number }
  | { kind: 'line' | 'arrow'; from: MarkerSketchPoint; to: MarkerSketchPoint; color: string; strokeWidth: number }
  | { kind: 'rect' | 'ellipse'; from: MarkerSketchPoint; to: MarkerSketchPoint; color: string; strokeWidth: number }
  | { kind: 'eraser'; hits: Set<number> }
  | undefined
 >(undefined);

 const activeColor = tool === 'text' ? textColor : strokeColor;

 const pushItemsCommit = useCallback((next: MarkerSketchItem[]) => {
  sealNotesBurst();
  pushSnapshot({
   items: itemsRef.current,
   notes: notesSnapRef.current.value,
   selection: notesSnapRef.current.selection,
  });
  itemsRef.current = next;
  setItems(next);
 }, [pushSnapshot, sealNotesBurst]);

 /** Record a note text change on the same chronological stack as strokes.
  * Consecutive typing bursts within NOTES_BURST_MS coalesce into one undo step,
  * while pauses, pastes/cuts/IME commits, or interleaved strokes split cleanly. */
 const setNotes = useCallback((next: string, options?: { discrete?: boolean; composing?: boolean; selection?: readonly [number, number]; prevSelection?: readonly [number, number] }) => {
  const prev = notesSnapRef.current.value;
  if (next === prev) return;
  if (!editingRef.current && next.trim()) captureStart();
  const ts = Date.now();
  const delta = Math.abs(next.length - prev.length);
  const splitBurst = options?.composing
   ? !noteBurstOpenRef.current
   : Boolean(options?.discrete)
    || !noteBurstOpenRef.current
    || ts - lastNoteBurstAtRef.current > NOTES_BURST_MS
    || delta > 4
    || (next.endsWith('\n') && !prev.endsWith('\n'));
  if (splitBurst) {
   pushSnapshot({
    items: itemsRef.current,
    notes: prev,
    selection: options?.prevSelection ?? notesSnapRef.current.selection ?? [prev.length, prev.length],
   });
  } else {
   futureRef.current = [];
  }
  noteBurstOpenRef.current = options?.composing ? true : !options?.discrete;
  lastNoteBurstAtRef.current = ts;
  emitNotes(next, options?.selection ?? [next.length, next.length], false);
 }, [emitNotes, pushSnapshot]);

 /** Seed notes carried from the idle To Agent bar into a new sketch draft in chronological order. */
 const carryNotes = useCallback((carried: string) => {
  if (editingRef.current || !carried || notesSnapRef.current.value) return;
  const stack = pastRef.current;
  if (stack.length === 1 && stack[0].items.length === 0 && stack[0].notes === '' && itemsRef.current.length > 0) {
   // User typed in To Agent first, then drew the first stroke: keep true 1 -> 2 chronological order.
   pastRef.current = [
    { items: [], notes: '', selection: [0, 0] },
    { items: [], notes: carried, selection: [carried.length, carried.length] },
   ];
  } else {
   pushSnapshot({ items: itemsRef.current, notes: '', selection: [0, 0] });
  }
  noteBurstOpenRef.current = false;
  emitNotes(carried, [carried.length, carried.length], false);
 }, [emitNotes, pushSnapshot]);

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
    pushItemsCommit(next);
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
   pushItemsCommit(next);
   return next;
  }
  if (current.length >= SKETCH_MAX_ITEMS) {
   setLimitNotice('单条标记最多包含 120 处笔迹。');
   return current;
  }
  if (limitNoticeRef.current) setLimitNotice('');
  const next = [...current, item];
  pushItemsCommit(next);
  return next;
 }, [pushItemsCommit]);

 const cancelText = useCallback(() => {
  textEditorRef.current = undefined;
  setTextEditor(undefined);
 }, []);

 const setTool = useCallback((next: MarkerDrawTool) => {
  if (textEditorRef.current) commitText();
  activeGesture.current = undefined;
  emitLive(EMPTY_LIVE);
  toolRef.current = next;
  setToolState(next);
  if (next !== 'pick' && next !== 'pen') setSecondaryTool(next);
 }, [commitText, emitLive]);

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

 /** Chronological undo across in-progress gestures, strokes, and notes.
  * Returns true if a local draft step or active gesture was undone. */
 const undo = useCallback((): boolean => {
  // Always cancel any in-progress stroke or eraser drag first so undo never leaks to
  // project history mid-stroke or leaves stale eraser indices applied on pointerup.
  if (activeGesture.current) {
   activeGesture.current = undefined;
   emitLive(EMPTY_LIVE);
   return true;
  }
  if (textEditorRef.current) { cancelText(); return true; }
  const stack = pastRef.current;
  if (!stack.length) return false;
  sealNotesBurst();
  const previous = stack[stack.length - 1];
  pastRef.current = stack.slice(0, -1);
  futureRef.current = [
   ...futureRef.current.slice(-(MAX_HISTORY - 1)),
   {
    items: itemsRef.current,
    notes: notesSnapRef.current.value,
    selection: notesSnapRef.current.selection,
   },
  ];
  if (itemsRef.current !== previous.items) {
   itemsRef.current = previous.items;
   setItems(previous.items);
  }
  emitNotes(previous.notes, previous.selection ?? [previous.notes.length, previous.notes.length], true);
  return true;
 }, [cancelText, emitLive, emitNotes, sealNotesBurst]);

 /** Chronological redo across strokes and notes. Returns true if a local draft step was redone. */
 const redo = useCallback((): boolean => {
  if (activeGesture.current) {
   activeGesture.current = undefined;
   emitLive(EMPTY_LIVE);
  }
  if (textEditorRef.current) return false;
  const stack = futureRef.current;
  if (!stack.length) return false;
  sealNotesBurst();
  const next = stack[stack.length - 1];
  futureRef.current = stack.slice(0, -1);
  pastRef.current = [
   ...pastRef.current.slice(-(MAX_HISTORY - 1)),
   {
    items: itemsRef.current,
    notes: notesSnapRef.current.value,
    selection: notesSnapRef.current.selection,
   },
  ];
  if (itemsRef.current !== next.items) {
   itemsRef.current = next.items;
   setItems(next.items);
  }
  emitNotes(next.notes, next.selection ?? [next.notes.length, next.notes.length], true);
  return true;
 }, [emitLive, emitNotes, sealNotesBurst]);

 const clear = useCallback(() => {
  cancelText();
  activeGesture.current = undefined;
  emitLive(EMPTY_LIVE);
  if (limitNoticeRef.current) setLimitNotice('');
  if (itemsRef.current.length) pushItemsCommit([]);
 }, [cancelText, emitLive, pushItemsCommit]);

 const reset = useCallback((nextTool: MarkerDrawTool = 'pick') => {
  activeGesture.current = undefined;
  textEditorRef.current = undefined;
  itemsRef.current = [];
  baselineItemsRef.current = [];
  baselineNotesRef.current = '';
  pastRef.current = [];
  futureRef.current = [];
  sealNotesBurst();
  emitLive(EMPTY_LIVE);
  emitNotes('', [0, 0], true);
  toolRef.current = nextTool;
  setToolState(nextTool);
  setItems([]);
  setTextEditor(undefined);
  setEditingMarker(undefined);
  if (limitNoticeRef.current) setLimitNotice('');
  setStartedAt(undefined);
  startedAtRef.current = undefined;
  releasedRef.current = false;
  // A reset answers a pending question: nothing remains to keep.
  const pending = exitRef.current;
  exitRef.current = undefined;
  setExitRequest(undefined);
  pending?.settle(false);
 }, [emitLive, emitNotes, sealNotesBurst]);

 const startEditing = useCallback((marker: ListedTimeMarker) => {
  activeGesture.current = undefined;
  textEditorRef.current = undefined;
  const loaded = marker.sketch?.items ? structuredClone([...marker.sketch.items]) : [];
  const loadedNotes = marker.notes ?? '';
  baselineItemsRef.current = loaded;
  baselineNotesRef.current = loadedNotes;
  itemsRef.current = loaded;
  pastRef.current = [];
  futureRef.current = [];
  sealNotesBurst();
  emitLive(EMPTY_LIVE);
  emitNotes(loadedNotes, [loadedNotes.length, loadedNotes.length], true);
  toolRef.current = 'pen';
  setToolState('pen');
  setItems(loaded);
  setTextEditor(undefined);
  setEditingMarker(marker);
  if (limitNoticeRef.current) setLimitNotice('');
  setStartedAt(marker.start);
  startedAtRef.current = marker.start;
  releasedRef.current = false;
 }, [emitLive, emitNotes, sealNotesBurst]);

 const eraseHitAt = useCallback((point: MarkerSketchPoint, tolerance: number, skip?: ReadonlySet<number>): number | undefined => {
  const current = itemsRef.current;
  for (let i = current.length - 1; i >= 0; i--) {
   if (skip?.has(i)) continue;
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
   const hits = new Set<number>();
   if (hit !== undefined) hits.add(hit);
   activeGesture.current = { kind: 'eraser', hits };
   emitLive(hits.size ? { erasingIndices: new Set(hits) } : EMPTY_LIVE);
   return true;
  }
  if (itemsRef.current.length >= SKETCH_MAX_ITEMS) {
   setLimitNotice('单条标记最多包含 120 处笔迹。');
   return false;
  }
  if (limitNoticeRef.current) setLimitNotice('');
  const strokeWidth = sketchStrokeWidth(sizeRef.current, compRef.current.height);
  const color = strokeColorRef.current;
  const p: MarkerSketchPoint = [round(point[0]), round(point[1])];
  if (currentTool === 'pen') {
   activeGesture.current = { kind: 'pen', points: [p], color, strokeWidth };
   emitLive({ previewItem: { kind: 'pen', color, strokeWidth, points: [p] } });
  } else if (currentTool === 'line' || currentTool === 'arrow') {
   activeGesture.current = { kind: currentTool, from: p, to: p, color, strokeWidth };
   emitLive({ previewItem: { kind: currentTool, color, strokeWidth, from: p, to: p } });
  } else {
   activeGesture.current = { kind: currentTool, from: p, to: p, color, strokeWidth };
   emitLive({ previewItem: { kind: currentTool, color, strokeWidth, x: p[0], y: p[1], width: 1, height: 1 } });
  }
  return true;
 }, [commitText, emitLive, eraseHitAt]);

 const movePointer = useCallback((point: MarkerSketchPoint, viewportScale: number, constrain = false) => {
  const gesture = activeGesture.current;
  if (!gesture) {
   if (toolRef.current === 'eraser') {
    const hovered = eraseHitAt(point, Math.max(8, 12 / Math.max(0.1, viewportScale)));
    emitLive(hovered !== undefined ? { hoveredEraseIndex: hovered } : EMPTY_LIVE);
   } else if (liveRef.current.hoveredEraseIndex !== undefined) {
    emitLive(EMPTY_LIVE);
   }
   return;
  }
  const p: MarkerSketchPoint = [round(point[0]), round(point[1])];
  if (gesture.kind === 'eraser') {
   const tol = Math.max(8, 12 / Math.max(0.1, viewportScale));
   const hit = eraseHitAt(point, tol, gesture.hits);
   if (hit !== undefined) {
    gesture.hits.add(hit);
    emitLive({ erasingIndices: new Set(gesture.hits) });
   }
   return;
  }
  if (gesture.kind === 'pen') {
   const last = gesture.points[gesture.points.length - 1];
   if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= Math.max(1.2, 1.5 / Math.max(0.2, viewportScale))) {
    gesture.points.push(p);
    emitLive({ previewItem: { kind: 'pen', color: gesture.color, strokeWidth: gesture.strokeWidth, points: [...gesture.points] } });
   }
   return;
  }
  if (gesture.kind === 'line' || gesture.kind === 'arrow') {
   gesture.to = constrain ? snapSegmentPoint(gesture.from, p, compRef.current) : p;
   emitLive({ previewItem: { kind: gesture.kind, color: gesture.color, strokeWidth: gesture.strokeWidth, from: gesture.from, to: gesture.to } });
   return;
  }
  gesture.to = constrain ? snapBoxPoint(gesture.from, p, compRef.current) : p;
  const x = Math.min(gesture.from[0], gesture.to[0]);
  const y = Math.min(gesture.from[1], gesture.to[1]);
  const width = Math.max(1, Math.abs(gesture.to[0] - gesture.from[0]));
  const height = Math.max(1, Math.abs(gesture.to[1] - gesture.from[1]));
  emitLive({ previewItem: { kind: gesture.kind, color: gesture.color, strokeWidth: gesture.strokeWidth, x, y, width, height } });
 }, [emitLive, eraseHitAt]);

 const endPointer = useCallback((finalPoint?: MarkerSketchPoint, viewportScale = 1, constrain?: boolean) => {
  const gesture = activeGesture.current;
  if (!gesture) return;
  // Re-evaluate final snapped geometry if the user pressed/released Shift right before pointerup.
  if (finalPoint && constrain !== undefined && gesture.kind !== 'eraser' && gesture.kind !== 'pen') {
   movePointer(finalPoint, viewportScale, constrain);
  }
  activeGesture.current = undefined;
  emitLive(EMPTY_LIVE);
  if (gesture.kind === 'eraser') {
   if (gesture.hits.size > 0) {
    const next = itemsRef.current.filter((_, i) => !gesture.hits.has(i));
    pushItemsCommit(next);
   }
   return;
  }
  let item: MarkerSketchItem | undefined;
  if (gesture.kind === 'pen') {
   const remaining = Math.max(2, SKETCH_MAX_TOTAL_POINTS - sketchPointCount({ items: itemsRef.current }));
   const points = simplifySketchPoints(gesture.points, 1.6, Math.min(512, remaining));
   if (points.length) {
    item = { kind: 'pen', color: gesture.color, strokeWidth: gesture.strokeWidth, points };
   }
  } else if (gesture.kind === 'line' || gesture.kind === 'arrow') {
   if (Math.hypot(gesture.to[0] - gesture.from[0], gesture.to[1] - gesture.from[1]) >= 4) {
    item = { kind: gesture.kind, color: gesture.color, strokeWidth: gesture.strokeWidth, from: gesture.from, to: gesture.to };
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
  pushItemsCommit(next);
 }, [emitLive, movePointer, pushItemsCommit]);

 const cancelPointer = useCallback(() => {
  activeGesture.current = undefined;
  emitLive(EMPTY_LIVE);
 }, [emitLive]);

 const clearHover = useCallback(() => {
  if (liveRef.current.hoveredEraseIndex !== undefined) {
   emitLive({ ...liveRef.current, hoveredEraseIndex: undefined });
  }
 }, [emitLive]);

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
 const hasContent = items.length > 0 || Boolean(textEditor?.text.trim()) || hasNotesText;
 const dirty = useMemo(() => {
  if (!editingMarker) return hasContent;
  if (notesModified) return true;
  if (items !== baselineItemsRef.current && JSON.stringify(items) !== JSON.stringify(baselineItemsRef.current)) return true;
  if (textEditor) {
   const saved = baselineItemsRef.current;
   const prevText = textEditor.index !== undefined && saved[textEditor.index]?.kind === 'text'
    ? (saved[textEditor.index] as Extract<MarkerSketchItem, { kind: 'text' }>).text
    : '';
   return textEditor.text.trim() !== prevText;
  }
  return false;
 }, [editingMarker, hasContent, items, notesModified, textEditor]);

 dirtyRef.current = dirty;

 /** Every way out of marking passes here: with unsaved drawings or metadata the user is asked first.
  * Resolves true once `proceed` has run, false if the user kept the sketch. While one
  * question is open, later requests are declined rather than replacing what was asked. */
 const requestExit = useCallback((proceed: () => void, force = false): Promise<boolean> => {
  if (!dirtyRef.current && !force) { proceed(); return Promise.resolve(true); }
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

 const canUndo = pastRef.current.length > 0 || Boolean(textEditor) || Boolean(activeGesture.current);
 const canRedo = futureRef.current.length > 0;

 return {
  tool,
  secondaryTool,
  setTool,
  activeColor,
  setActiveColor,
  strokeColor,
  textColor,
  size,
  setSize,
  items,
  /** Current note text read synchronously (prefer subscribeNotes/getNotesSnapshot in React UI). */
  get notes() { return notesSnapRef.current.value; },
  subscribeNotes,
  getNotesSnapshot,
  setNotes,
  carryNotes,
  sealNotesBurst,
  subscribeLive,
  getLiveSnapshot,
  textEditor,
  updateTextValue,
  commitText,
  cancelText,
  editTextAt,
  canUndo,
  canRedo,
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
  clearHover,
  finalizeItems,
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
