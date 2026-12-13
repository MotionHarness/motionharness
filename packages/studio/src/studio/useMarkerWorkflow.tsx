import {randomUuid} from '@motionharness/core/browser-crypto';
import {sketchAnchorBounds,type ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {AssetReference,MarkerAnchor,MarkerSketch} from '@motionharness/sdk';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {AgentNote,PendingAnchor} from '../components/agent/AgentInput.js';
import {MarkerQuickEdit,PendingTimelineNote} from '../components/markers/deferred.js';
import {quickEditAnchor,type QuickEditAnchor} from '../components/markers/quick-edit-anchor.js';
import type {DockTab} from '../components/workspace/WorkspaceShell.js';
import {useStudioI18n} from '../lib/i18n.js';
import type {AiMarkerServices,MarkerLocation} from './ai-markers.js';
import type {createAssetPreviewLoader} from './asset-preview.js';
import {markerAnchorFrom} from './canvas-marker-picker.js';
import {deferMarkerFrameCapture} from './marker-frame-loader.js';
import {prepareProjectArchive} from './project-download.js';
import {saveEditedSketchMarker} from './marker-sketch-save.js';
import type {StudioFeatures} from './studio-features.js';
import type {StudioRequest} from './transport.js';
import type {useMarkerInteraction} from './useMarkerInteraction.js';
import {useMarkerNotes} from './useMarkerNotes.js';
import {useMarkerSketch} from './useMarkerSketch.js';

export type PendingMarkerDraft = PendingAnchor & {
 target?: MarkerLocation['target'];
 candidateTarget?: MarkerLocation['candidateTarget'];
};

export interface MarkerWorkflowState {
 buildId: string;
 sourceCurrent?: boolean;
 document: {
  revision: number;
  settings: {width: number; height: number; duration: number; fps: number};
  timeMarkers?: Record<string, unknown>;
  markerSequence?: number;
 };
}

type MarkerInteraction = ReturnType<typeof useMarkerInteraction<any>>;

function mergePendingMarkers(base: readonly ListedTimeMarker[], pending: readonly ListedTimeMarker[], existing?: Record<string, unknown>) {
 return pending.length ? [...base, ...pending.filter(item => !existing?.[item.id])] : base;
}

export function useMarkerWorkflow({
 state,
 marker,
 enabled,
 active,
 proMode,
 locked,
 overlayLocked = locked,
 features,
 request,
 track,
 getTime,
 pause,
 seek,
 setPointing,
 command,
 overlayCommand,
 assetUrl,
 preview,
 gateAssets = false,
 reportError,
 expanded,
 setExpanded,
 blockHoverWhenPending = false,
 onNoteSubmitted,
 onSketchCreated,
 onCancelSketch,
}: {
 state: MarkerWorkflowState;
 marker: MarkerInteraction;
 enabled: boolean;
 active: boolean;
 proMode: boolean;
 locked: boolean;
 overlayLocked?: boolean;
 features: Pick<StudioFeatures, 'assets' | 'comments'>;
 request: StudioRequest;
 track?(work: Promise<void>): Promise<void>;
 getTime(): number;
 pause(): void;
 seek(time: number): void;
 setPointing(active: boolean): void;
 command(body: Record<string, unknown>): Promise<unknown>;
 overlayCommand(route: string, body: Record<string, unknown>): Promise<unknown>;
 assetUrl(reference: AssetReference): string;
 preview?: ReturnType<typeof createAssetPreviewLoader>;
 gateAssets?: boolean;
 reportError(cause: unknown): void;
 expanded?: string;
 setExpanded?(id: string | undefined): void;
 blockHoverWhenPending?: boolean;
 onNoteSubmitted?(info: {id: string; at: number; isPro: boolean; pending?: PendingMarkerDraft}): void;
 onSketchCreated?(info: {id: string; at: number; isPro: boolean}): void;
 onCancelSketch?(wasEditing: boolean): void;
}) {
 const {text} = useStudioI18n();
 const [pending, setPending] = useState<PendingMarkerDraft>();
 const [focusRequest, setFocusRequest] = useState(0);
 const focusInput = () => setFocusRequest(value => value + 1);
 const [quick, setQuick] = useState<QuickEditAnchor & {n: number}>();
 const quickCount = useRef(0);
 const [dockRequest, setDockRequest] = useState<{tab: DockTab; nonce: number}>();
 const showNotes = () => setDockRequest(current => ({tab: 'notes', nonce: (current?.nonce ?? 0) + 1}));

 const sketch = useMarkerSketch({compositionSize: state.document.settings, now: getTime});
 const wasActive = useRef(active);
 useEffect(() => {
  if (active && !wasActive.current && !sketch.editingMarker) sketch.setTool('pick');
  if (!active && wasActive.current && !sketch.editingMarker) sketch.reset('pick');
  wasActive.current = active;
 }, [active, sketch.editingMarker]);

 const latest = useRef(state);
 latest.current = state;
 const captureFrame = useMemo(
  () => deferMarkerFrameCapture(request, () => ({
   buildId: latest.current.buildId,
   revision: latest.current.document.revision,
   width: latest.current.document.settings.width,
  })),
  [request],
 );
 const allowAssets = !gateAssets || features.assets;
 const access = {
  preview: allowAssets ? preview : undefined,
  captureFrame: allowAssets ? captureFrame : undefined,
  assetUrl,
 };
 const notes = useMarkerNotes({
  state,
  enabled,
  captureFrames: !features.comments,
  draft: pending,
  capture: captureFrame,
  command,
  track,
 });
 const timeMarkers = useMemo(
  () => mergePendingMarkers(marker.timeMarkers, notes.markers, state.document.timeMarkers),
  [marker.timeMarkers, notes.markers, state.document],
 );
 const displayMarkers = useMemo(
  () => mergePendingMarkers(marker.displayMarkers, notes.markers, state.document.timeMarkers),
  [marker.displayMarkers, notes.markers, state.document],
 );
 useEffect(() => {
  if (quick && !timeMarkers.some(item => item.id === quick.id)) setQuick(undefined);
 }, [quick, timeMarkers]);

 const nextNumber = () => Math.max(Number(state.document.markerSequence ?? 0), ...timeMarkers.map(item => item.number ?? 0)) + 1;
 const savePending = async () => {
  if (!await marker.savePending()) return false;
  try { await notes.flush(); return true; } catch (error) { reportError(error); return false; }
 };
 const prepareMarkerArchive = (flushWrites: () => Promise<void>) => prepareProjectArchive(
  () => marker.saveDetailsForArchive(id => { if (id) setExpanded?.(id); showNotes(); }),
  () => notes.flush(note => { pause(); seek(note.start); showNotes(); }),
  flushWrites,
 );
 const cancelPending = () => setPending(undefined);
 const setType = (color: string) => {
  marker.setCreationColor(color);
  setPending(current => current && {...current, color});
 };

 const submitProjectMarker = (
  note: AgentNote,
  opts: {at: number; isPro: boolean; number: number; color: string; anchor?: MarkerAnchor; target?: MarkerLocation['target']; sketch?: MarkerSketch},
 ) => {
  const id = randomUuid();
  notes.submit({
   id,
   timeSpace: 'project',
   start: opts.at,
   ...(!opts.isPro && (note.duration ?? 0) > 0 ? {end: opts.at + (note.duration ?? 0)} : {}),
   number: opts.number,
   label: opts.isPro ? 'Pro' : text('AI 标记'),
   notes: note.notes,
   color: opts.isPro ? '#df783e' : opts.color,
   origin: 'user',
   onResolve: opts.isPro ? 'delete' : note.onResolve ?? 'delete',
   ...(opts.isPro ? {intent: {kind: 'pro-edit', ...(note.proControls?.length ? {controls: note.proControls} : {})}} : {}),
   ...(opts.anchor ? {anchor: opts.anchor} : {}),
   ...(opts.target ? {target: opts.target} : {}),
   ...(opts.sketch ? {sketch: opts.sketch} : {}),
  }, note.attachments);
  return id;
 };

 const submitNote = async (note: AgentNote) => {
  if (locked || !await marker.savePending()) throw new Error(text('当前不能编辑'));
  pause();
  const at = note.start ?? pending?.time ?? getTime();
  const isPro = Boolean(pending?.proSplit);
  const id = submitProjectMarker(note, {
   at,
   isPro,
   number: pending?.number ?? nextNumber(),
   color: pending?.color ?? marker.creationColor,
   anchor: markerAnchorFrom(pending),
   target: pending?.target,
  });
  onNoteSubmitted?.({id, at, isPro, pending});
  setPending(undefined);
  if (!isPro) setPointing(false);
 };

 const editSketch = (id: string) => {
  if (locked) return;
  const target = displayMarkers.find(item => item.id === id);
  if (!target || target.timeSpace !== 'project') return;
  pause();
  if (target.start !== undefined) seek(target.start);
  setPending(undefined);
  setQuick(undefined);
  setExpanded?.(undefined);
  marker.closeMarkerEditor();
  sketch.startEditing(target);
 };

 const submitSketch = async (note: AgentNote) => {
  if (locked || !await marker.savePending()) throw new Error(text('当前不能编辑'));
  pause();
  if (sketch.editingMarker) {
   await saveEditedSketchMarker({
    marker: sketch.editingMarker,
    note,
    compositionSize: state.document.settings,
    captureFrame: access.captureFrame,
    captureFrames: !features.comments,
    command,
    revision: state.document.revision,
   });
   sketch.reset('pick');
   if (!proMode) setPointing(false);
   return;
  }
  const at = note.start ?? sketch.startedAt ?? getTime();
  const nextSketch = note.sketch?.items.length ? note.sketch : undefined;
  const isPro = proMode;
  const id = submitProjectMarker(note, {
   at,
   isPro,
   number: nextNumber(),
   color: note.color ?? marker.creationColor,
   anchor: sketchAnchorBounds(nextSketch, state.document.settings),
   sketch: nextSketch,
  });
  onSketchCreated?.({id, at, isPro});
  sketch.reset('pick');
  if (!isPro) setPointing(false);
 };

 const cancelSketch = () => {
  const wasEditing = Boolean(sketch.editingMarker);
  sketch.reset('pick');
  setPending(undefined);
  onCancelSketch?.(wasEditing);
 };

 const openMarkerImpl = useRef<AiMarkerServices['open']>(() => {});
 openMarkerImpl.current = (id, anchor, mode = 'pin') => {
  if (displayMarkers.some(item => item.id === id && item.intent?.kind === 'pro-edit')) {
   marker.showMarker(id, anchor, 'pin');
   return;
  }
  if (mode === 'pin') {
   marker.keepMarker();
   if (marker.markerEditor?.pinned === false) marker.setMarkerEditor(undefined);
   if (locked || marker.markerCreation) return;
   pause();
   setQuick({...quickEditAnchor(id, anchor), n: ++quickCount.current});
  } else if (!expanded && (!blockHoverWhenPending || !pending)) {
   marker.showMarker(id, anchor, mode);
  }
 };
 const openMarker = useRef<AiMarkerServices['open']>((...args) => openMarkerImpl.current(...args)).current;

 const quickMarker = quick && timeMarkers.find(item => item.id === quick.id);
 const markerOverlays = <>
  {pending?.timelineAnchor && <PendingTimelineNote
   key={`${pending.time}:${pending.number}`}
   pending={pending}
   locked={overlayLocked}
   types={marker.data.types}
   onTypeChange={setType}
   onCancelPending={cancelPending}
   submit={submitNote}
   access={access}
  />}
  {quick && quickMarker && <MarkerQuickEdit
   key={quick.n}
   marker={quickMarker}
   anchor={quick}
   types={marker.data.types}
   revision={state.document.revision}
   locked={overlayLocked}
   command={overlayCommand}
   access={access}
   close={() => setQuick(current => current?.n === quick.n ? undefined : current)}
  />}
 </>;

 return {
  pending,
  setPending,
  cancelPending,
  focusRequest,
  focusInput,
  quick,
  setQuick,
  dockRequest,
  showNotes,
  sketch,
  captureFrame,
  access,
  notes,
  timeMarkers,
  displayMarkers,
  nextNumber,
  savePending,
  prepareMarkerArchive,
  setType,
  submitNote,
  editSketch,
  submitSketch,
  cancelSketch,
  openMarker,
  markerOverlays,
  hasPendingMarker: () => Boolean(pending || sketch.dirty || sketch.editingMarker || marker.markerCreation || marker.hasActiveGesture()),
  hasMarkerDraft: () => Boolean(pending || quick || expanded || sketch.editingMarker || sketch.dirty || marker.markerEditor),
 };
}
