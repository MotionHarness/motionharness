import { randomUuid } from '@motionharness/core/browser-crypto';
import {readWorkspaceLayout,writeWorkspaceLayout} from './workspace-layout-storage.js';
import type { ProjectRecoveryState } from './project-recovery.js';
import {ExportStatus} from '../components/workspace/ExportStatus.js';
import {ProjectExportStatus} from '../components/workspace/ProjectExportStatus.js';
import {MonitorStatus} from '../components/canvas/MonitorStatus.js';
import {OpeningCurtain} from '../components/moments/OpeningCurtain.js';
import type {NetworkBallPhase} from '@motionharness/ui/network-ball';
import {PlaybackNotice} from '../components/workspace/PlaybackNotice.js';
import {monitorState} from './monitor-state.js';
import {ProWorkflowProvider} from '../components/workspace/pro-workflow-feature.js';
import {proRequestIds} from '../components/workspace/pro-workflow-context.js';
import {AgentInput, MarkerQuickEdit, MarkerSketchEditorOverlay, PendingPoint, PendingTimelineNote, PointingGuide, ProSplitEditor, TimeMarkerEditor} from '../components/markers/deferred.js';
import {deferExportTask} from './export-task-loader.js';
import {isFrameNavigation} from './frame-commit.js';
import { WorkSceneProvider, type WorkRuntime } from './work-runtime.js';
import { ParameterKeyframeNavigationProvider } from '../components/parameters/ParameterKeyframeNavigation.js';
import { useKeyframeDeselection } from './useKeyframeDeselection.js';
import {AudioTrackPicker} from '../components/assets/AudioTrackPicker.js';
import { projectKeyframeMoveOperations, projectKeyframeRemoveOperations } from './value-graph.js';
import {RetimeControls} from '../components/timeline/RetimeControls.js';
import {audioMuteState} from './audio-state.js';
import type {KeyframeReference} from '@motionharness/core/composition-keyframes';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {duplicateSelectedInstances} from './duplicate-selection.js';
import {keyframeClipboard,resolveClipboardKeys} from './keyframe-clipboard.js';
import {AudioOwnership} from '../components/timeline/AudioOwnership.js';
import {AudioFadePanel} from '../components/timeline/AudioFadePanel.js';
import {useTimeMarkers} from './useTimeMarkers.js';
import {AiMarkerProvider,type AiMarkerServices,type MarkerLocation} from './ai-markers.js';
import {MarkerRangeProvider} from './marker-range.js';
import {editCompositionMarkers,listCompositionMarkers,sketchAnchorBounds} from '@motionharness/core/composition-markers';
import {holdSketchFrame,sketchHoldsPlayhead,useMarkerSketch} from './useMarkerSketch.js';
import {saveEditedSketchMarker} from './marker-sketch-save.js';
import type {AgentNote,PendingAnchor} from '../components/agent/AgentInput.js';
import {timecode} from '../lib/timecode.js';
import {markerAnchorFrom} from './canvas-marker-picker.js';
import {quickEditAnchor,type QuickEditAnchor} from '../components/markers/quick-edit-anchor.js';
import type {DockTab} from '../components/workspace/WorkspaceShell.js';
import {RetimeToolbar} from '../components/timeline/TimeEditingToolbar.js';
import {VideoSoundPanel} from '../components/timeline/VideoSoundPanel.js';
import {AudioWaveform} from '../components/timeline/AudioWaveform.js';
import {canReadAudioSourceWaveform} from '@motionharness/core/composition-audio';
import {disposeAudioWaveforms} from './audio-waveform-cache.js';
import {useAudioWaveforms} from './useAudioWaveforms.js';
import {PlaybackProgress} from '../components/timeline/PlaybackProgress.js';
import {AudioMonitor} from '../components/timeline/AudioMonitor.js';
import {compositionInstanceOwners} from "@motionharness/core/composition";
import {revealProDestination, type ProDestination} from './pro-navigation.js';
import { usePreviewPlayback } from "./usePreviewPlayback.js";
import {nativeVideoExperimentEnabled} from "./preview-playback.js";
import {emitStudioTelemetry} from './ui-telemetry.js';
import { previewFramesPerSecond, readPreviewSettings, savePreviewSettings, type PreviewSettings } from './preview-settings.js';
import { PreviewSettingsMenu } from '../components/canvas/PreviewSettingsMenu.js';
import {useAudioMonitor} from './useAudioMonitor.js';
import {useRetimeControls} from './useRetimeControls.js';
import {TimeRemapPanel} from '../components/timeline/TimeRemapPanel.js';
import { studioKeyframes } from "./keyframe-index.js";
declare const __MH_PERF__: boolean;
import { layoutSize, layerTransformOffset } from './canvas-geometry.js';
import { AnchorPresets } from '../components/parameters/AnchorPresets.js';
import { basicBindings, evaluatedBasicTransform, basicTransformEdits, basicParameterEdits, basicParameterResetTargets } from './basic-transform.js';
import { applyTransformOffset, changeBasicAnchor } from '@motionharness/sdk/basic-properties';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@motionharness/ui/dialog';
import { ValueGraphEditor } from "../components/timeline/ValueGraphEditor.js";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@motionharness/ui/select";
import { inspectorInstanceIds } from "./inspector-scope.js";
import {schemaPresentation} from "../lib/parameter-labels.js";
import { WorkspaceErrorNotice } from "../components/workspace/WorkspaceErrorNotice.js";
import {MonitorNotice} from '../components/canvas/MonitorNotice.js';
import { parameterVisible } from "./parameter-visibility.js";
import { ComponentCatalog } from "../components/components/ComponentCatalog.js";
import { ComponentListEditor } from "../components/parameters/ComponentListEditor.js";
import { ProjectNamePanel } from "../components/history/ProjectNamePanel.js";
import { GlobalSettingsPanel } from "../components/history/GlobalSettingsPanel.js";
import { useStudioI18n } from "../lib/i18n.js";
import { deleteSelectedInstances } from "./delete-selection.js";
import { type ExportOptions } from "../components/history/ExportSettingsDialog.js";
import type { StudioExportActions, StudioExportCapabilities } from "./export-actions.js";
import { useStudioShortcuts } from "./useStudioShortcuts.js";
import { applyHostShortcuts } from "./shortcut-bindings.js";
import { ProjectHistoryPanel } from "../components/history/ProjectHistoryPanel.js";
import { prepareProjectArchive, saveProjectFile } from "./project-download.js";
import { TableEditor } from "../components/parameters/TableEditor.js";
import { SequenceEditor } from "../components/parameters/SequenceEditor.js";
import { ComponentEditorHost } from "../components/parameters/ComponentEditorHost.js";
import type { TableRow } from "@motionharness/sdk";
import { effectDropTarget } from "./effect-drop.js";
import { EffectCatalog } from "../components/effects/EffectCatalog.js";
import { EffectStackPanel } from "../components/effects/EffectStackPanel.js";
import { AssetPicker, AssetCenter } from '../components/assets/deferred-assets.js';
import { createAssetPreviewLoader } from "./asset-preview.js";
import { deferMarkerFrameCapture } from './marker-frame-loader.js';
import {useMarkerNotes} from './useMarkerNotes.js';
import { CameraPanel } from "../components/camera/CameraPanel.js";
import { applyCompositionBatch } from "@motionharness/core/composition-commands";
import type { EditableValue } from "@motionharness/sdk";
import type { EffectValue, EffectInstance } from "@motionharness/sdk/effects";
import { KeyframeSelectionPanel } from "../components/timeline/KeyframeSelectionPanel.js";
import {

  resolveCompositionKeyframeSelection,
  editCompositionKeyframeSelection,
} from "@motionharness/core/composition-keyframes";
import { TimelineTransport } from "../components/timeline/TimelineTransport.js";
import { LayerThumbnail } from "../components/layers/LayerThumbnail.js";
import { LayerSnapshots } from "../components/layers/LayerSnapshots.js";
import { LayerTree } from "../components/layers/LayerTree.js";
import { ReadonlyNotice } from "../components/parameters/ReadonlyNotice.js";
import { computedParameters, instanceTree } from "./instance-tree.js";
import { MultiParameterPanel } from "../components/parameters/MultiParameterPanel.js";
import { ParameterGroup } from "../components/parameters/ParameterGroup.js";
import { ParameterField } from "../components/parameters/ParameterField.js";
import {
  parameterContextKey,
  isParameterDraftCurrent,
  resolveParameterDraft,
  type ParameterDraft,
} from "./parameter-draft.js";
import { WorkspaceShell } from "../components/workspace/WorkspaceShell.js";
import {WorkspaceActions,SaveIndicator} from "../components/workspace/WorkspaceActions.js";
import { studioPresentation } from "./presentation.js";
import {
  createStudioCommands,
  projectFailure,
  StudioRequestError,
  type ProjectFailure,
  type StudioTransport,
} from "./transport.js";
import { StudioMark, StudioWordmark } from "../components/workspace/StudioLogo.js";
import "@motionharness/ui/styles.css";
import "@motionharness/studio/styles.css";
import {
  StudioThemeProvider, useStudioTheme,
  StudioChrome,
} from "../lib/theme.js";
import { Button } from "@motionharness/ui/button";
import { CornerFrame } from "@motionharness/ui/decoration";
import { getLocale, type Locale } from "@motionharness/core/i18n";
import { StudioI18nProvider } from "../lib/i18n.js";
import { StudioScopeProvider, useStudioScope } from "./scope.js";
import type { ProjectState as State, ProjectSession, StudioContext, StudioControlRequest, PreparedComposition } from "./project-session.js";
import type { StudioTheme } from "../lib/theme.js";
import { createStudioSession, type StudioOperation } from "./session.js";
import { TimelineSessionView } from './TimelineSessionView.js';
import { createPlaybackController } from "./playback.js";
import {
  forwardRef,
  useImperativeHandle,
  useCallback,
  type Ref,
  type ReactNode,
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import type {
  CompositionSchema,
  AssetReference,
  InstanceReference,
  TransformValue,
} from "@motionharness/sdk";
import { TRANSFORM_AXES } from "@motionharness/sdk/values";
import { type StudioExport } from "./ExportDialog.js";
import type { ExportDismissal } from './ExportPanel.js';
import { lazyFeature } from './lazy-feature.js';
import { StudioFeaturesProvider, markersEnabled, studioFeatures, useStudioFeatures, type StudioFeatures } from "./studio-features.js";
import type { StudioTopbarActions } from '../components/workspace/WorkspaceTopbar.js';
import { CanvasStage } from "./CanvasStage.js";
import { timelineWaveformShift, type TimelineRangeMove } from './timeline-range-preview.js';
import { timelineKeyZoom } from './useTimelineNavigation.js';
import { CompositionTimeline } from "./CompositionTimeline.js";
import { createProAudioLayout } from "./pro-audio-layout.js";
import type { DisplayedFrame } from "./CompositionPreview.js";
import {
  createCompositionFrameScope,
  type CompositionFrameScope,
} from "@motionharness/core/composition-frames";
import {
  createCompositionResources,
  type CompositionResources,
} from "@motionharness/core/composition-resources";
import { compositionAssetReferences } from "@motionharness/core/composition-assets";
import type { CompositionDocument } from "@motionharness/core/composition";
import {
  evaluateInstanceValues,
  instanceLocalTime,
} from "@motionharness/core/composition";
import { viewportSafeArea, type ViewInsets } from "./viewport.js";

const ExportPanel = lazyFeature(async () => (await import('./ExportPanel.js')).ExportPanel);
const PerformancePanel = lazyFeature(async () => (await import('../components/performance/PerformancePanel.js')).PerformancePanel);
const NotesPanel = lazyFeature(async () => (await import('../components/notes/NotesPanel.js')).NotesPanel);

export type StudioProjectAction = 'open' | 'create' | 'import' | 'save-copy';
export interface StudioHandle {
  getContext(): StudioContext;
  dispatch(operation: StudioOperation, expected?: Pick<StudioControlRequest, 'expectedRevision' | 'expectedBuildId' | 'expectedDocumentRevision'>): StudioContext;
  prepareProjectAction(): Promise<void>;
  prepareProjectArchive(): Promise<void>;
  prepareProjectReopen(options?: { discardDraft?: boolean }): Promise<void>;
}
export interface StudioProps {
  project: ProjectSession;
  /** Optional editing capabilities. Omitted flags keep their default (enabled). */
  features?: Partial<StudioFeatures>;
  /** Product-supplied notice in the toolbar. */
  notice?: string;
  /** Version of the running product, displayed in the project menu. */
  hostVersion?: string;
  /** Product-owned controls directly beside the project menu. */
  hostActions?(clientId: string): ReactNode;
  /** The local host supplies confirmation only when the user has not seen the welcome. */
  acknowledgeWelcome?(): Promise<void>;
  managedTutorial?: boolean;
  /** Hosts resuming an existing view may skip the initial caret transition. */
  openingAnimation?: boolean;
  onStartQuickStart?(): void;
  /** Product-owned controls in the top-right toolbar. */
  topbarActions?: StudioTopbarActions;
  theme?: StudioTheme;
  locale?: Locale;
  onThemeChange?(theme: StudioTheme): void | Promise<void>;
  onLocaleChange?(locale: Locale): void;
  onProjectAction?(action: StudioProjectAction, options?: { projectType?: "standard" | "pro" }): void | Promise<void>;
  onContextChange?(context: StudioContext): void;
  projectRecovery?: ProjectRecoveryState & { reopen(): Promise<void> };
  /** Optional product-owned save UI; server filesystem paths never belong to Studio. */
  projectSave?(context: { locked: boolean; prepare(): Promise<void> }): ReactNode;
  exportDismissal?: ExportDismissal;
  exportPerformance?: boolean;
  /** Only capabilities explicitly supported by the current host are offered. */
  exportCapabilities?: StudioExportCapabilities;
  /** Product-owned destinations, alongside the ordinary export action. */
  exportActions?: StudioExportActions;
  /** Whether a host task belongs in the normal file-export result view. */
  presentExport?(task: StudioExport): boolean;
  className?: string;
  style?: CSSProperties;
}
interface ViewRuntime {
  resources: CompositionResources;
  frames: CompositionFrameScope;
  build: PreparedComposition;
  controller: AbortController;
}
function projectStateRank(state: State) {
  return [Number(state.generation), state.document.revision, state.sourceRevision ?? 0, state.history?.revision ?? 0];
}

function StudioView({

  work: initialWork,
  initial,
  resources,
  frames,
  transport,
  project, runtime, props, studioRef, openingCurtainActive, onOpeningState,
}: {
  work: WorkRuntime;
  schema: CompositionSchema;
  buildId: string;
  initial: State;
  transport: StudioTransport;
  resources: CompositionResources;
  frames: CompositionFrameScope;
  project: ProjectSession; runtime: ViewRuntime; props: StudioProps; studioRef: Ref<StudioHandle>;
  openingCurtainActive: boolean;
  onOpeningState(state: { phase: NetworkBallPhase; firstFrame: boolean }): void;
}) {
  const {text,locale}=useStudioI18n();
  const {setTheme}=useStudioTheme();
  const studioScope = useStudioScope()!;
  const previewTelemetry=useRef({started:performance.now(),ready:false,failed:false});
  const projectStore = useMemo(() => ({
    subscribe: project.subscribe.bind(project),
    read: project.getSnapshot.bind(project),
  }), [project]);
  const projectSnapshot = useSyncExternalStore(projectStore.subscribe, projectStore.read, projectStore.read);
  const transportStore = useMemo(() => ({
    subscribe: transport.subscribe.bind(transport),
    read: transport.read.bind(transport),
    request: transport.request.bind(transport),
  }), [transport]);
  const request = transportStore.request;
  // Display rows for the audio timeline live as long as this workspace, so
  // folding or remounting the timeline keeps them; the host saves them as
  // editor metadata beside the project.
  const audioLayout = useMemo(() => createProAudioLayout(layout => request('studio/audio-layout', layout)), [request]);
  const assetPreview = useMemo(
    () =>
      createAssetPreviewLoader((path, signal) =>
        request(path, undefined, { signal }),
      ),
    [request],
  );
  const standardAssetPreview = useMemo(
    () => createAssetPreviewLoader((path, signal) => request(path, undefined, { signal }), "assets/info", "source"),
    [request],
  );
  const saveState = useSyncExternalStore(
    transportStore.subscribe,
    transportStore.read,
    transportStore.read,
  );
  const deviceAssetPreview = useMemo(
    () =>
      createAssetPreviewLoader(
        (path, signal) => request(path, undefined, { signal }),
        "assets/device/info",
      ),
    [request],
  );
  const [view, setView] = useState({
    work: initialWork,
    state: initial,
  });
  const { state, work } = view, composition = work.computed;
  const { buildId } = state;
  const latestState = useRef(state); latestState.current = state;
  const captureMarkerFrame = useMemo(() => deferMarkerFrameCapture(request, () => ({ buildId: latestState.current.buildId, revision: latestState.current.document.revision, width: latestState.current.document.settings.width })), [request]);
  const schemaSnapshot=useRef<{buildId:string;signature:string;schema:CompositionSchema}|undefined>(undefined);
  const schema=useMemo(()=>{
    const signature=JSON.stringify(state.schema),previous=schemaSnapshot.current;
    if(previous?.buildId===buildId&&previous.signature===signature)return previous.schema;
    schemaSnapshot.current={buildId,signature,schema:state.schema};return state.schema;
  },[state.schema,buildId]);
  const presentationSchema=useMemo(()=>schemaPresentation(schema,locale),[schema,locale]);
  useAudioWaveforms({document:state.document,schema,composition,resources});
  const editEpoch = `${buildId}:${state.generation}`;
  const [canvasRestriction, setCanvasRestriction] = useState<{
    reason: string;
    prompt: string;
  } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [playback] = useState(() =>
    createPlaybackController({ duration: initial.document.settings.duration }),
  );
  const {audioPlayer,audio,hasAudio,monitorMuted,changeMonitorMuted,soloIds,toggleSolo}=useAudioMonitor(state.document,schema,resources,work);
  const [studioSession] = useState(() => {
    const session = createStudioSession(
      initial.document,
      initial.schema,
      initial.buildId,
      playback,
    );
    session.dispatch({type:'layer-display',instanceId:initial.document.rootInstanceId,visible:false});
    return session;
  });
  useKeyframeDeselection(studioSession);
  const studioView = useSyncExternalStore(
    studioSession.subscribe,
    studioSession.readEditor,
    studioSession.readEditor,
  );
  useEffect(
    () => studioSession.sync(state.document, schema, buildId),
    [studioSession, state.document, schema, buildId],
  );
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number; insets?: ViewInsets }>({ width: 1, height: 1 });
  const autoFit = useRef(true),
    lastFit = useRef<string | undefined>(undefined);
  const fitCanvas = () => {
    // The workspace reports the monitor's clear area (room for the floating
    // controls); a standalone canvas keeps a small even margin.
    const padding = canvasSize.insets ?? 12;
    // A responsive layout can briefly leave less room than the fit padding.
    // Keep the last viewport until ResizeObserver reports usable bounds.
    try { viewportSafeArea(canvasSize, padding); } catch { return; }
    autoFit.current = true;
    const next = studioSession.dispatch({
      type: "viewport",
      operation: {
        type: "fit",
        content: {
          x: 0,
          y: 0,
          width: state.document.settings.width,
          height: state.document.settings.height,
        },
        viewport: { width: canvasSize.width, height: canvasSize.height },
        padding,
      },
    });
    lastFit.current = JSON.stringify(next.viewport);
  };
  useEffect(() => {
    if (
      lastFit.current &&
      lastFit.current !== JSON.stringify(studioView.viewport)
    )
      autoFit.current = false;
  }, [studioView.viewport]);
  useEffect(() => {
    if (autoFit.current) fitCanvas();
  }, [
    canvasSize.width,
    canvasSize.height,
    JSON.stringify(canvasSize.insets),
    state.document.settings.width,
    state.document.settings.height,
  ]);
  const { view: playbackView } = useSyncExternalStore(
    playback.subscribe,
    playback.read,
    playback.read,
  );
  const { time, playing } = playbackView;
  const setTime = (value: SetStateAction<number>) => {
    const target=typeof value === "function" ? value(playback.read().view.time) : value;
    return playback.dispatch({type:'seek',time:target});
  };
  const setPlaying = (value: SetStateAction<boolean>) =>
    playback.dispatch({
      type: (
        typeof value === "function"
          ? value(playback.read().view.playing)
          : value
      )
        ? "play"
        : "pause",
    });
  useEffect(() => {
    playback.dispatch({
      type: "configure",
      duration: state.document.settings.duration,
    });
  }, [playback, state.document.settings.duration]);
  useEffect(() => {
    if (state.historyOperation?.kind === "restore")
      setPlaying(false);
  }, [state.historyOperation?.kind]);
  const [error, setError] = useState("");
  // A local host keeps shortcuts with the person's settings; a browser-only Studio sends none.
  const hostShortcuts=JSON.stringify(state.uiPreferences?.shortcuts??null);
  useEffect(()=>{
    const saved=state.uiPreferences?.shortcuts;
    if(saved!==undefined)applyHostShortcuts(saved,next=>{void request('studio/preferences',{shortcuts:next}).catch(cause=>setError(String(cause)));});
  },[hostShortcuts]);
  const changeTheme=useCallback((next:StudioTheme)=>{
    void Promise.resolve().then(()=>setTheme(next)).catch(cause=>setError(String(cause)));
  },[setTheme]);
  const [drafting, setDrafting] = useState(false);
  const [parameterDraft, renderParameterDraft] =
    useState<ParameterDraft | null>(null);
  const parameterDraftRef = useRef<ParameterDraft | null>(null);
  const setParameterDraft = (next: SetStateAction<ParameterDraft | null>) => {
    parameterDraftRef.current =
      typeof next === "function" ? next(parameterDraftRef.current) : next;
    renderParameterDraft(parameterDraftRef.current);
  };
  const parameterPreview = useMemo(
    () =>
      resolveParameterDraft(
        state.document,
        schema,
        editEpoch,
        time,
        parameterDraft,
      ),
    [state.document, schema, editEpoch, time, parameterDraft],
  );
  useEffect(() => {
    if (
      parameterDraft &&
      !isParameterDraftCurrent(
        state.document,
        schema,
        editEpoch,
        time,
        parameterDraft,
      )
    )
      setParameterDraft(null);
  }, [state.document, schema, editEpoch, time, parameterDraft]);

  const keyframeEditContext = JSON.stringify([
    editEpoch,
    state.document.revision,
    time,
    studioView.selection.keys,
  ]);
  const [curveDraft, setCurveDraftState] = useState<{
    context: string;
    document: CompositionDocument;
  } | null>(null);
  const curveDraftRef = useRef<typeof curveDraft>(null);
  const setCurveDraft = (next: typeof curveDraft) => {
    curveDraftRef.current = next;
    setCurveDraftState(next);
  };
  const curvePreview =
    curveDraft?.context === keyframeEditContext
      ? curveDraft.document
      : undefined;
  useEffect(() => {
    if (curveDraft && curveDraft.context !== keyframeEditContext)
      setCurveDraft(null);
  }, [keyframeEditContext, curveDraft]);
  // `range` marks a clip move or trim, as opposed to a retime preview that changes the clock.
  const [timingDraft,setTimingDraft]=useState<{document:CompositionDocument;epoch:string;revision:number;move?:TimelineRangeMove;range?:boolean}|null>(null);
  const timingPreview=timingDraft?.epoch===editEpoch&&timingDraft.revision===state.document.revision?timingDraft.document:undefined;
  const timingMove=timingPreview?timingDraft?.move:undefined;
  // Suspend measurements for whole-clip translations. Trims and mapped
  // previews keep their existing layout/measurement cadence.
  const [timingSelectionSuspended,setTimingSelectionSuspended]=useState(false);
  useEffect(()=>setTimingDraft(null),[editEpoch,state.document.revision,time]);
  const [displayed, setDisplayed] = useState<DisplayedFrame>();
  useEffect(()=>{
    if(timingSelectionSuspended&&!timingPreview&&displayed&&!displayed.draft&&displayed.buildId===buildId&&displayed.generation===state.generation&&displayed.revision===state.document.revision&&displayed.time===time)setTimingSelectionSuspended(false);
  },[timingSelectionSuspended,timingPreview,displayed,buildId,state.generation,state.document.revision,time]);
  const displayedAtRef = useRef(0);
  const [frameError, setFrameError] = useState("");
  const [viewClientId] = useState(() => project.createClientId());
  const clientId = useRef(viewClientId);
  const features = useStudioFeatures();
  const hostActions = useMemo(() => props.hostActions?.(viewClientId), [props.hostActions, viewClientId]);
  const replaceAssetPort = features.assets ? (instanceId: string, parameter: string, file: File) => replaceAsset(instanceId, parameter, file) : undefined;
  const frameErrorRef = useRef(frameError);
  frameErrorRef.current = frameError;
  const controlLocked = useRef(false);
  const [projectTransition, setProjectTransition] = useState(false);
  controlLocked.current =
    projectTransition || state.historyOperation?.kind === "restore" || projectSnapshot.connection !== 'connected';
  const displayedRef = useRef(displayed);
  displayedRef.current = displayed;
  const newest = useRef(projectStateRank(initial));
  const sequence = useRef(0),
    mounted = useRef(true);
  const lastPublished = useRef<string | undefined>(undefined);
  const inFlight = useRef(new Map<string, Promise<void>>());
  const publish = (next: State): Promise<void> => {
    const authoritative = project.getSnapshot().state;
    let rank = projectStateRank(next);
    if (authoritative) {
      const savedRank = projectStateRank(authoritative);
      const order = savedRank.map((value, index) => value - rank[index]).find(value => value !== 0) ?? 0;
      // The connection may have rejected this late response's same-version
      // status fields. Display the accepted snapshot while leaving the original
      // mutation receipt untouched for command-queue conflict detection.
      if (order >= 0) { next = authoritative; rank = savedRank; }
    }
    const difference =
      rank
        .map((value, index) => value - newest.current[index])
        .find((value) => value !== 0) ?? 0;
    if (difference < 0) return Promise.resolve();
    newest.current = rank;
    const key = JSON.stringify([
      rank,
      next.error,
      next.preparing,
      next.sourceCurrent,
      next.documentConflict,
      next.historyOperation,
      next.assets,
      next.export,
      next.uiPreferences,
    ]);
    if (lastPublished.current === key) return Promise.resolve();
    const existing = inFlight.current.get(key);
    if (existing) return existing;
    const ticket = ++sequence.current;
    const work = (async () => {
      const current = viewRef.current;
      const prepared =
        next.generation === current.state.generation
          ? undefined
          : await project.content.loadBuild(next, { document: studioScope.root.current!.ownerDocument, signal: runtime.controller.signal });
      try {
        await resources.prepare(
          compositionAssetReferences(
            next.document,
            next.schema,
            next.sourceAssets,
          ),
          next.schema.fonts,
        );
        if (!mounted.current || ticket !== sequence.current) return;
        const work = prepared?.runtime ?? current.work;
        if (prepared) {
          prepared.activate();
          runtime.build.dispose();
          runtime.build = prepared;
        }
        flushSync(() => {
          setView({ work, state: next });
          setTime((current) =>
            Math.min(current, next.document.settings.duration),
          );
        });
        lastPublished.current = key;
      } finally {
        if (prepared && runtime.build !== prepared) prepared.dispose();
      }
    })();
    inFlight.current.set(key, work);
    void work
      .finally(() => {
        if (inFlight.current.get(key) === work) inFlight.current.delete(key);
      })
      .catch(() => {});
    return work;
  };
  const publishRef = useRef(publish);
  publishRef.current = publish;
  const commands = useMemo(() => createStudioCommands({
    transport,
    read: () => viewRef.current.state,
    publish: next => publishRef.current(next),
    beforePublish:(next,edit)=>studioSession.acceptEdit(next.document.revision,edit),
    locked: () => controlLocked.current,
  }), [transport]);
  const lifetime = useRef(0);
  useEffect(() => {
    mounted.current = true;
    const epoch = ++lifetime.current;
    return () => {
      mounted.current = false;
      sequence.current++;
      // A reconnected effect must start fresh work instead of reusing a promise
      // whose publication ticket was invalidated by this cleanup.
      inFlight.current.clear();
      // StrictMode reconnects effects without recreating state. Only dispose on actual detach.
      queueMicrotask(() => {
        if (lifetime.current === epoch) { studioSession.dispose(); playback.dispose(); }
      });
    };
  }, [studioSession, playback]);
  const [updateAttempt, retryUpdate] = useState(0);
  const [updateError, setUpdateError] = useState<string>();
  useEffect(() => {
    const target = projectSnapshot.state;
    if (!target) return;
    let cancelled = false, failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Retry only preparing a saved snapshot, never a document mutation. Host
    // state may remain identical after a transient asset/build request fails.
    const apply = async () => {
      try {
        await publishRef.current(target);
        if (!cancelled) setUpdateError(undefined);
      } catch (cause) {
        if (cancelled) return;
        setUpdateError(String(cause));
        const delay = [250, 1000, 2000][failures++];
        if (delay !== undefined) timer = setTimeout(() => void apply(), delay);
      }
    };
    void apply();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [projectSnapshot.state, updateAttempt]);
  const contextRef = useRef<StudioContext>(null!);
  const readContext = (): StudioContext => ({
    ...studioSession.read(), generation: viewRef.current.state.generation,
    locked: controlLocked.current,
    preview: { displayed: displayedRef.current?.nativeVideoPlaying ? undefined : displayedRef.current, error: frameErrorRef.current || undefined },
  });
  contextRef.current = useMemo(() => ({
    ...studioView, generation: state.generation,
    locked: projectTransition || state.historyOperation?.kind === "restore" || projectSnapshot.connection !== 'connected',
    preview: { displayed: displayed?.nativeVideoPlaying ? undefined : displayed, error: frameError || undefined },
  }), [studioView, state.generation, projectTransition, state.historyOperation?.kind, projectSnapshot.connection, displayed, frameError]);
  const dispatchControl = (operation: StudioOperation, expected?: Pick<StudioControlRequest, 'expectedRevision' | 'expectedBuildId' | 'expectedDocumentRevision'>) => {
    if (!mounted.current) throw new Error('Studio view is not attached');
    const current = viewRef.current.state;
    if (controlLocked.current) throw new Error('Studio controls are locked');
    if (studioScope.root.current?.querySelector('[data-gesture-active="true"]')) throw new Error('User gesture in progress; retry after it completes');
    if ((expected?.expectedBuildId !== undefined && expected.expectedBuildId !== current.buildId) ||
        (expected?.expectedDocumentRevision !== undefined && expected.expectedDocumentRevision !== current.document.revision))
      throw new Error('Work changed before Studio command');
    flushSync(() => { studioSession.dispatch(operation, expected?.expectedRevision); if(isFrameNavigation(operation))setFrameError(''); });
    return readContext();
  };
  const hasDraft = useRef(false);
  hasDraft.current = Boolean(parameterDraftRef.current || curveDraftRef.current || drafting || timingPreview);
  const pendingMarkerInput = useRef<() => boolean>(() => false);
  const sketchUndoRef = useRef<{ undo(): boolean; redo(): boolean; hasDraft(): boolean }>({ undo: () => false, redo: () => false, hasDraft: () => false });
  const hasPendingMarker = () => pendingMarkerInput.current() ||
    Boolean(studioScope.root.current?.ownerDocument.querySelector('[data-studio-draft="true"]'));
  const prepareProjectAction = async (forUpdate = false) => {
    const check = () => {
      if (studioScope.root.current?.querySelector('[data-gesture-active="true"]')) throw new Error('User gesture in progress; retry after it completes');
      if (hasDraft.current || (forUpdate && hasPendingMarker())) throw new Error(text('请先确认或取消当前编辑，再切换工程。'));
    };
    check();
    await (forUpdate ? transport.flush() : transport.settle());
    check();
    if (controlLocked.current) throw new Error('当前操作进行中，请完成后再切换工程。');
  };
  const prepareProjectReopen = async (options?: { discardDraft?: boolean }) => {
    if (!options?.discardDraft && (hasDraft.current || hasPendingMarker())) throw new Error(text('请先确认或取消当前编辑，再重新打开工程。'));
    await transport.settle();
    if (!options?.discardDraft && (hasDraft.current || hasPendingMarker())) throw new Error(text('请先确认或取消当前编辑，再重新打开工程。'));
  };
  const handles = useRef({ readContext, dispatchControl, prepareProjectAction, prepareProjectReopen, prepareArchive: () => prepareArchive() });
  handles.current = { readContext, dispatchControl, prepareProjectAction, prepareProjectReopen, prepareArchive: () => prepareArchive() };
  useImperativeHandle(studioRef, () => ({
    getContext: () => handles.current.readContext(),
    dispatch: (operation, expected) => handles.current.dispatchControl(operation, expected),
    prepareProjectAction: () => handles.current.prepareProjectAction(),
    prepareProjectArchive: () => handles.current.prepareArchive(),
    prepareProjectReopen: options => handles.current.prepareProjectReopen(options),
  }), []);
  useEffect(() => project.attachView({
    clientId: clientId.current,
    read: () => handles.current.readContext(),
    playbackFailed: cause => playback.failed(cause),
    cancelPlayback: () => playback.dispatch({type:'pause'}),
    dispatch: async command => {
      if (command.operation.type === 'project-transition') {
        if (command.operation.phase === 'prepare') {
          flushSync(() => { (document.activeElement as HTMLElement | null)?.blur(); });
          await handles.current.prepareProjectAction(true);
          setPlaying(false);
          flushSync(() => setProjectTransition(true));
        } else flushSync(() => setProjectTransition(false));
        return;
      }
      handles.current.dispatchControl(command.operation, command);
    },
  }), [project]);
  const contextCallback = useRef(props.onContextChange);
  contextCallback.current = props.onContextChange;
  useEffect(() => {
    let last: StudioContext | undefined;
    let lastSnapshot: ReturnType<typeof studioSession.read> | undefined;
    const report = () => {
      const context = contextRef.current;
      const snapshot = studioSession.read();
      if (context !== last || snapshot !== lastSnapshot) {
        last = context; lastSnapshot = snapshot;
        contextCallback.current?.({ ...context, ...snapshot });
      }
    };
    report();
    const timer = setInterval(report, 100);
    return () => clearInterval(timer);
  }, []);
  const launchProject = async (action: StudioProjectAction, options?: { projectType?: "standard" | "pro" }) => {
    try { if(action==='save-copy')await prepareArchive();else await handles.current.prepareProjectAction(); await props.onProjectAction?.(action, options); }
    catch (cause) { setError(String(cause)); }
  };
  useEffect(() => {
    if (
      parameterDraft ||
      curvePreview || timingPreview ||
      drafting ||
      playing ||
      frameError ||
      displayed?.draft ||
      displayed?.nativeVideoPlaying ||
      displayed?.buildId !== buildId ||
      displayed?.generation !== state.generation ||
      displayed?.revision !== state.document.revision ||
      displayed?.time !== time
    )
      return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const stage = studioScope.root.current?.querySelector('[data-testid="composition-stage"]');
      if (!stage || stage.getAttribute("data-gesture-active") === "true")
        return;
      void viewRef.current.work.scene.decoded(stage)
        .then(() => studioScope.root.current?.ownerDocument.fonts.ready)
        .then(() => {
          if (cancelled) return;
          resources.retain(
            compositionAssetReferences(
              state.document,
              schema,
              state.sourceAssets,
            ),
            schema.fonts,
          );
          return request("preview/ack", {
            buildId,
            generation: state.generation,
            revision: state.document.revision,
            time,
          });
        })
        .catch(() => {});
    }, 50);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    buildId,
    state.document.revision,
    time,
    playing,
    displayed,
    frameError,
    drafting,
    parameterDraft,
    curvePreview, timingPreview,
  ]);
  const [previewSettings, setPreviewSettings] = useState(readPreviewSettings);
  const changePreviewSettings = (settings: PreviewSettings) => {
    if(settings.doubleBuffered!==previewSettings.doubleBuffered){setDisplayed(undefined);setFrameError('');}
    setPreviewSettings(settings); savePreviewSettings(settings);
  };
  const {mode: playbackMode, setMode: changePlaybackMode, sequential: framePlayback, changeSequential: changeFramePlayback, slow: slowPlayback} = usePreviewPlayback({
    playing, playback, audio, audioPlayer, fps: previewFramesPerSecond(state.document.settings.fps, previewSettings.frameRate), buildId,
    generation: state.generation, revision: state.document.revision, displayed: displayedRef, displayedAt: displayedAtRef,
    once: !previewSettings.loopPlayback,
  });

  const nativeVideoPlaying = work.mode === 'direct' && nativeVideoExperimentEnabled() && playing && !playbackView.starting
    && !controlLocked.current && playbackMode === 1 && !previewSettings.doubleBuffered && !drafting && !parameterDraft && !curvePreview && !timingPreview;

  const edit = async (
    instanceId: string,
    parameter: string,
    value: unknown,
  ) => {
    try {
      setPlaying(false);
      await commands.mutate("batch", {
        operations: [{ type: "edit", instanceId, parameter, value, time }],
        expectedRevision: state.document.revision,
        expectedBuildId: buildId,
      });
      setError("");
    } catch (cause) {
      setError(String(cause));
    }
  };
  const list = async (
    ownerId: string,
    parameter: string,
    operation: string,
    instanceId?: string,
    index?: number,
  ) => {
    setPlaying(false);
    try {
      const previous=viewRef.current.state.document;
      const next=await commands.mutate("list", {
        ownerId,
        parameter,
        operation,
        instanceId,
        index,
        expectedRevision: state.document.revision,
        expectedBuildId: buildId,
      });
      if(operation==='add'||operation==='duplicate')await revealCreatedLayer(previous,next.document);
      setError("");
    } catch (cause) {
      setError(String(cause));
      throw cause;
    }
  };
  const settings = async (
    settings: Partial<CompositionDocument["settings"]>,
  ) => {
    setPlaying(false);
    try {
      const next = await commands.mutate("settings", {
        settings,
        expectedRevision: state.document.revision,
        expectedBuildId: buildId,
      });
      setTime((current) => Math.min(current, next.document.settings.duration));
      setError("");
    } catch (cause) {
      setError(String(cause));
      throw cause;
    }
  };
  const updateKeyframe = async (
    instanceId: string,
    parameter: string,
    keyframeId: string,
    changes: { time?: number; easing?: string },
  ) => {
    setPlaying(false);
    const updated=await commands.mutate("keyframe/edit", {
      instanceId, parameter, keyframeId, ...changes,
      expectedRevision: state.document.revision, expectedBuildId: buildId,
    });
    setError("");
    return updated.document.revision;
  };
  const replaceAsset = async (
    instanceId: string,
    parameter: string,
    file: File,
  ) => {
    setPlaying(false);
    try {
      await commands.mutate("assets/replace", {
        instanceId,
        parameter,
        name: file.name,
        file,
        expectedRevision: state.document.revision,
        expectedBuildId: buildId,
      });
      setError("");
    } catch (cause) {
      setError(String(cause));
      throw cause;
    }
  };
  const checkpoint = async (checkpointLabel:string) => {
    try {
      await transport.flush();
      await request<{ checkpoint: { label: string } }>(
        "checkpoints/create",
        {
          label: checkpointLabel,
          expectedRevision: state.document.revision,
          expectedBuildId: buildId,
        },
      );
      await publish(await request<State>("state"));
      setError("");
    } catch (cause) {
      setError(String(cause));
      throw cause;
    }
  };
  const restore = async (id: string) => {
    setPlaying(false);
    try {
      await transport.settle();
      const result = await request<{ state: State }>("checkpoints/restore", {
        id,
        expectedRevision: state.document.revision,
        expectedBuildId: buildId,
      });
      await publish(result.state);
      transport.acknowledgeFailure();
      setError("");
    } catch (cause) {
      setError(String(cause));
      throw cause;
    }
  };
  const seekEdit = async (id: string) => {
    setPlaying(false);
    try {
      await commands.mutate("history/seek", { id });
      setError("");
    } catch (cause) {
      setError(String(cause));
      throw cause;
    }
  };
  const [projectPacking,setProjectPacking]=useState(false);
  const projectPackingRef=useRef(false);
  const exportProject=async()=>{
    if(projectPackingRef.current||editingLocked)return;
    projectPackingRef.current=true;setProjectPacking(true);
    try{
      await saveProjectFile({name:state.document.title??schema.id,prepare:prepareArchive,download:()=>project.content.downloadProject()});
      setError("");
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{projectPackingRef.current=false;setProjectPacking(false);}
  };
  const [exportPanelOpen,setExportPanelOpen]=useState(false);
  useEffect(()=>{if(exportPanelOpen)setPlaying(false);},[exportPanelOpen]);
  const [recordExportPerformance,setRecordExportPerformance]=useState(false);
  const exportTask=features.export?deferExportTask({request,transport,owner:clientId.current,read:()=>state,
    artifactUrl:id=>project.content.exportArtifactUrl(id),
    refresh:async()=>{const current=await request<State>('state');await publish(current);return current;},
    validate:current=>{
      if (
        curveDraftRef.current?.context ===
        JSON.stringify([
          `${current.buildId}:${current.generation}`,
          current.document.revision,
          time,
          studioView.selection.keys,
        ])
      )
        throw new Error("请先确认或取消曲线编辑，再开始导出");
      const unresolved = parameterDraftRef.current;
      if (
        unresolved &&
        isParameterDraftCurrent(
          current.document,
          current.schema,
          `${current.buildId}:${current.generation}`,
          time,
          unresolved,
        )
      )
        throw new Error("请先确认或取消参数输入，再开始导出");

    },
  }):undefined;
  const startExport=async(options:ExportOptions)=>{
    if(!exportTask)throw new Error('Export is unavailable');
    setPlaying(false);
    try{const task=await exportTask.start(options,{recordPerformance:Boolean(typeof __MH_PERF__!=="undefined"&&__MH_PERF__&&props.exportPerformance&&recordExportPerformance)});setError("");return task;}
    catch(cause){setError(String(cause));throw cause;}
  };
  const cancelExport=async(id:string)=>{try{await exportTask?.cancel(id);}catch(cause){setError(String(cause));}};
  const presentation = studioPresentation({
    save: saveState,
    documentConflict: state.documentConflict,
    sourceCurrent: state.sourceCurrent,
    preparing: state.preparing,
    sourceError: state.error,
    frameError,
    locked: Boolean(state.historyOperation),
    draft: drafting || Boolean(parameterDraft) || Boolean(curvePreview) || Boolean(timingPreview),
    displayed,
    requested: {
      generation: String(newest.current[0]),
      revision: newest.current[1],
    },
    target: {
      buildId,
      generation: state.generation,
      revision: state.document.revision,
      time,
    },
  });
  const targetState=projectSnapshot.state??state;
  const previewResetting=Boolean(projectTransition||targetState.preparing||targetState.sourceCurrent===false||targetState.historyOperation?.kind==='restore'||targetState.generation!==state.generation);
  const previewMounted=!previewResetting&&!targetState.error;
  const currentFrame=previewMounted&&displayed?.generation===state.generation&&displayed.buildId===buildId?displayed:undefined;
  const monitor=monitorState({hasFrame:!!currentFrame,
    preparing:previewResetting,connection:projectSnapshot.connection==='disconnected'?(props.projectRecovery?.error?props.projectRecovery:projectSnapshot):undefined,
    sourceError:targetState.error,previewError:updateError||frameError||playbackView.error});
  const presentedGeneration=monitor.phase==='normal'&&!currentFrame?.draft?currentFrame?.generation:undefined;
  const hasPresentedFrame=presentedGeneration!==undefined;
  useLayoutEffect(()=>{
    if(openingCurtainActive)onOpeningState({phase:monitor.phase,firstFrame:hasPresentedFrame});
  },[openingCurtainActive,monitor.phase,hasPresentedFrame,onOpeningState]);
  useLayoutEffect(()=>{if(!previewMounted){setDisplayed(undefined);setFrameError('');setPlaying(false);}},[previewMounted]);
  const retryMonitor=()=>{
    if(projectSnapshot.connection==='disconnected')return (props.projectRecovery?.reopen??(()=>project.reconnect()))();
    if(playbackView.error&&!updateError&&!targetState.error&&!frameError){setPlaying(true);return;}
    setFrameError('');setError('');setUpdateError(undefined);setDisplayed(undefined);retryUpdate(value=>value+1);
  };
  const undoRedo = async (direction: "undo" | "redo") => {
    if(markerCreation)return;
    setPlaying(false);
    try {
      await commands.mutate(direction, {});
      setError("");
    } catch (cause) {
      setError(String(cause));
    }
  };
  const readableInstanceNames=useMemo(()=>{
    const names=new Map<string,string>();
    const visit=(node:ReturnType<typeof instanceTree>)=>{names.set(node.id,node.label);node.children.forEach(visit);};
    visit(instanceTree(state.document,schema));return names;
  },[state.document,schema]);
  const workspaceMode = "pro";
  const [proNavigation,setProNavigation]=useState<ProDestination & {sequence:number;panel:"global"|"properties";focusInspector?:boolean}>();
  const [timelineReveal,setTimelineReveal]=useState<ProDestination & {nearest?:boolean;centerTime?:boolean}>();
  const navigateInspector=(target:ProDestination,focusInspector:boolean)=>setProNavigation(previous=>({...target,focusInspector,
    panel:target.instanceId===viewRef.current.state.document.rootInstanceId?'global':'properties',sequence:(previous?.sequence??0)+1}));
  const inspectTimelineKey=(target:ProDestination)=>navigateInspector(target,false);
  const proInspector=useRef<HTMLElement>(null),globalInspector=useRef<HTMLElement>(null);
  useEffect(()=>{
    if(!proNavigation)return;
    const frame=requestAnimationFrame(()=>{const inspector=proNavigation.panel==="global"?globalInspector.current:proInspector.current;if(inspector)revealProDestination(inspector,proNavigation,proNavigation.focusInspector!==false);});
    return()=>cancelAnimationFrame(frame);
  },[proNavigation]);
  const sessionLocked =
    projectTransition || state.historyOperation?.kind === "restore" || projectSnapshot.connection !== 'connected';
  // Authoring edits. Markers follow sessionLocked, so a read-only Studio keeps comments.
  const editingLocked = sessionLocked || !features.editing;
  const markersOn = markersEnabled(features);
  useEffect(() => { if (projectSnapshot.connection !== 'connected') setPlaying(false); }, [projectSnapshot.connection]);
  const removeSelection = ()=>{
      if(markerCreation)return;
      if(!features.editing){
        const ids=[...new Set(studioView.selection.markers.map(ref=>ref.id))].filter(id=>features.comments?.canDelete(id)??true);
        if(!ids.length)return;setPlaying(false);
        void commands.mutate("markers",{operation:"remove",ids}).then(()=>studioSession.dispatch({type:"select",instances:[],keyframes:{keys:[]}}),cause=>setError(cause instanceof Error?cause.message:String(cause)));
        return;
      }
      if(parameterDraftRef.current||curveDraftRef.current||timingPreview){setError("请先确认或取消当前输入，再删除选中内容。");return;}
      setPlaying(false);
      void (async()=>{try{
        if(studioView.selection.markers.length)await commands.mutate("markers",{operation:"remove",ids:[...new Set(studioView.selection.markers.map(ref=>ref.id))]});
        else if(studioView.selection.keys.length)await commands.batch(projectKeyframeRemoveOperations(state.document,schema,studioView.selection.keys,time));
        else {const operations=deleteSelectedInstances(state.document,schema,studioView.selection.instances);if(!operations.length)return;await commands.batch(operations);}
        studioSession.dispatch({type:"select",instances:[],keyframes:{keys:[]}});setError("");
      }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}})();
    };
  // Deletion eligibility depends on saved structure and selection, not playback.
  const canRemoveSelection=useMemo(()=>{if(studioView.selection.markers.length)return true;if(studioView.selection.keys.length)return true;try{return deleteSelectedInstances(state.document,schema,studioView.selection.instances).length>0;}catch{return false;}},[state.document,schema,studioView.selection]);
  const clipboardAction=(action:'copy'|'cut'|'paste')=>{
    if(editingLocked)return;const current=studioSession.read();
    try{
      if(action==='paste'){const operations=keyframeClipboard.pasteOperations(state.document,schema,current.playback.time);setPlaying(false);void commands.batch(operations,{expectedRevision:state.document.revision,expectedBuildId:buildId}).catch(cause=>setError(String(cause)));}
      else if(current.selection.keys.length){keyframeClipboard.copy(state.document,schema,current.selection.keys);if(action==='cut'){setPlaying(false);void commands.batch(projectKeyframeRemoveOperations(state.document,schema,resolveClipboardKeys(state.document,schema,current.selection.keys),current.playback.time),{expectedRevision:state.document.revision,expectedBuildId:buildId}).catch(cause=>setError(String(cause)));}}
    }catch(cause){setError(String(cause));}
  };
  useStudioShortcuts({copy:features.editing?()=>clipboardAction('copy'):undefined,cut:features.editing?()=>clipboardAction('cut'):undefined,paste:features.editing?()=>clipboardAction('paste'):undefined,locked:sessionLocked,addMarker:()=>{if(proMarking||!markersOn)return;if(aiMarkerActive)markerSketch.requestExit(()=>setAiMarkerActive(false));else setAiMarkerActive(true);},undo:features.editing&&state.undoHistory?.undo?()=>void undoRedo("undo"):undefined,redo:features.editing&&state.undoHistory?.redo?()=>void undoRedo("redo"):undefined,
    draftUndo:()=>sketchUndoRef.current.undo(),draftRedo:()=>sketchUndoRef.current.redo(),hasMarkerDraft:()=>sketchUndoRef.current.hasDraft(),
    remove:(features.editing&&workspaceMode==="pro")||studioView.selection.markers.length?removeSelection:undefined,
    zoom:workspaceMode==="pro"?direction=>studioSession.dispatch({type:"timeline",operation:timelineKeyZoom(studioSession.read().timeline,direction)}):undefined,
    toggle:()=>{const operation={type:studioSession.read().playback.playing?'pause' as const:'play' as const};guardPlayhead(operation,()=>studioSession.dispatch({type:'playback',operation}));},step:direction=>guardPlayhead({type:'step'},()=>{studioSession.dispatch({type:"timeline",operation:{type:"step",direction}});})});
  const dropEffect = (instanceId:string,payload:string)=>{
              try {
                const change=effectDropTarget(state.document,schema,instanceId,payload,buildId);
                setPlaying(false);setCurveDraft(null);
                void commands.mutate("effects",change).then(()=>setError(""),cause=>setError(String(cause)));
              } catch(cause) { setError(cause instanceof Error?cause.message:String(cause)); }
            };
  const previewControlField = (instanceId:string,parameter:string,value:unknown) => {
    if(value!==undefined)studioSession.dispatch({type:'marker-focus',instanceId});
    setParameterDraft(current => value === undefined
      ? current?.instanceId === instanceId && current.parameter === parameter ? null : current
      : {instanceId,parameter,value,singleParameter:true,contextKey:parameterContextKey(state.document,schema,editEpoch,time,instanceId,parameter)});
  };
  const authorSurface = (placement:"toolbar"|"overlay") => {
    const selected=studioView.selection.instances;
    if(selected.length>1)return null;
    const id=selected[0]??state.document.rootInstanceId,instance=state.document.instances[id];
    if(!instance||!Object.values(schema.components[instance.componentId].controls??{}).some(control=>control.placement===placement))return null;
    return <ComponentEditorHost onOpenPro={openPro} onFieldStart={()=>setPlaying(false)} onFieldPreview={previewControlField} read={request} assetPreview={assetPreview} replaceAsset={replaceAssetPort} key={`${id}:${buildId}:${placement}`} runtime={work} schema={schema} document={state.document} instanceId={id} buildId={buildId} time={time} locked={editingLocked} placement={placement}
      command={async(route,change)=>{setPlaying(false);return commands.mutate(route,change);}}/>;
  };
  const animationTargets = [
    ...new Map(
      studioKeyframes(state.document, schema).filter(key=>key.instanceId!==state.document.rootInstanceId)
        .filter((key) =>
          studioView.selection.keys.length
            ? studioView.selection.keys.some(
                (selected) => selected.keyframeId === key.keyframeId,
              )
            : studioView.selection.instances.includes(key.instanceId),
        )
        .map((key) => {
          const target = {
            instanceId: key.instanceId,
            channel:key.channel,
            parameter: key.parameter,
            effectId: key.effectId,
            name: key.name,
          };
          return [JSON.stringify(target), target] as const;
        }),
    ).values(),
  ];
  const targetsAt=(instanceId?:string,track?:KeyframeReference)=>instanceId
    ? [...new Map(studioKeyframes(state.document,schema).filter(key=>key.instanceId===instanceId&&(!track||(key.channel===track.channel&&key.parameter===track.parameter&&key.effectId===track.effectId&&key.name===track.name))).map(key=>{const target={instanceId:key.instanceId,channel:key.channel,parameter:key.parameter,effectId:key.effectId,name:key.name};return [JSON.stringify(target),target] as const;})).values()]
    : animationTargets;
  const addKeysAt=async(at:number,instanceId?:string,track?:KeyframeReference)=>{
    if(editingLocked)return;setPlaying(false);
    try{await commands.batch(targetsAt(instanceId,track).map(target=>target.effectId?{type:'effects',...target,operation:'keyframe-set',time:at}:{type:'keyframe/set',...target,time:at}) as CompositionOperation[],{expectedRevision:state.document.revision,expectedBuildId:buildId});setError('');}catch(cause){setError(String(cause));}
  };
  const operateInstances=async(ids:readonly string[],action:'duplicate'|'remove')=>{
    if(editingLocked)return;setPlaying(false);
    const operations=action==='duplicate'?duplicateSelectedInstances(state.document,schema,ids):deleteSelectedInstances(state.document,schema,ids);
    if(operations.length)await commitLayerOperations(operations,state.document.revision);
  };
  const [effectTarget, setEffectTarget] = useState<{ instanceId: string; parameter: string; buildId: string } | null>(null);
  const [catalogPending, setCatalogPending] = useState(false);
  const catalogGate = useRef(false);
  const renderEffectStacks = (id: string) => {
    const instance = state.document.instances[id];
    if (!instance) return null;
    const fields = Object.entries(presentationSchema.components[instance.componentId].parameters).filter(([, field]) => field.kind === "effects");
          return fields.map(([parameter,field]) => <EffectStackPanel keyframeTarget={{instanceId:id,parameter}} hideCatalog dropEffect={dropEffect} key={`${id}:${parameter}`} label={field.label}
            stack={instance.values[parameter] as EffectInstance[]}
            evaluated={evaluateInstanceValues(instance,schema,instanceLocalTime(state.document,schema,id,time))[parameter] as EffectInstance[]}
            assets={state.assets.flatMap(item=>item.reference.kind==='file'?[]:[item.reference])}
            version={{expectedRevision:state.document.revision,expectedBuildId:buildId}}
            contextKey={keyframeEditContext} locked={editingLocked}
            reset={async()=>{setPlaying(false);await commands.mutate("reset",{parameters:[{instanceId:id,parameter}]});}}
            edit={async change => { setPlaying(false); await commands.mutate("effects",{instanceId:id,parameter,time,...change}); }}
            preview={change=>{
              setPlaying(false);
              if (!change) { setCurveDraft(null); return; }
              try { setCurveDraft({context:keyframeEditContext,document:applyCompositionBatch(state.document,schema,{
                expectedRevision:state.document.revision,
                operations:[{type:"effects",instanceId:id,parameter,time,...change} as Parameters<typeof applyCompositionBatch>[2]["operations"][number]],
              })}); } catch { setCurveDraft(null); }
            }} />);
  };
  const [curveActivation, setCurveActivation] = useState({open:false});
  const curveOpen=curveActivation.open;
  const timelineDisclosure=useState<Set<string>>(new Set()),timelineHeading=useState(260);
  const revealTimeline=async(target:ProDestination,{preserveItems=false,focusInspector=true,time:at}:{preserveItems?:boolean;focusInspector?:boolean;time?:number}={})=>{
    setPlaying(false);
    await transport.flush();
    const current=viewRef.current.state,instance=current.document.instances[target.instanceId];
    if(!instance||target.parameter!==undefined&&!Object.hasOwn(current.schema.components[instance.componentId].parameters,target.parameter))throw new Error('定位目标已变化，请重新选择。');
    if(studioSession.read().hiddenTimelineInstances.includes(target.instanceId))studioSession.dispatch({type:'layer-display',instanceId:target.instanceId,visible:true});
    const selection=studioSession.read().selection;
    studioSession.dispatch({type:'select',instances:[target.instanceId],...(preserveItems?{keyframes:{keys:selection.keys},markers:selection.markers}:{})});
    if(at!==undefined)setTime(at);
    timelineDisclosure[1](previous=>new Set([...previous,target.instanceId]));
    setCurveActivation({open:false});
    setTimelineReveal({...target,centerTime:true});
    navigateInspector(target,focusInspector);
  };
  const openPro=(target:ProDestination)=>revealTimeline(target);
  const revealCreatedLayer=async(previous:CompositionDocument,next:CompositionDocument)=>{
    const created=new Set(Object.keys(next.instances).filter(id=>!previous.instances[id]));
    if(!created.size)return;
    const owners=compositionInstanceOwners(next,viewRef.current.state.schema);
    const id=[...created].find(id=>!created.has(owners.get(id)??''));
    if(id)await openPro({instanceId:id});
  };
  const commitLayerOperations=async(operations:readonly unknown[],expectedRevision?:number)=>{
    setPlaying(false);
    const previous=viewRef.current.state.document;
    const next=await commands.batch(operations,expectedRevision===undefined?undefined:{expectedRevision,expectedBuildId:buildId});
    await revealCreatedLayer(previous,next.document);
    return next.document.revision;
  };
  const revealMarkerLayer=(target:ProDestination,at?:number)=>{
    void revealTimeline(target,{preserveItems:true,focusInspector:false,time:at}).catch(cause=>setError(String(cause)));
  };
  useEffect(()=>{
    const prefix='#mh-pro-result=';if(!window.location.hash.startsWith(prefix))return;
    try{const value=JSON.parse(decodeURIComponent(window.location.hash.slice(prefix.length)));const ids=Array.isArray(value.instanceIds)?value.instanceIds.filter((id:unknown)=>typeof id==='string'&&state.document.instances[id]):[];
      if(ids.length){revealMarkerLayer({instanceId:ids[0]},Number.isFinite(value.time)?value.time:0);window.history.replaceState(null,'',window.location.pathname+window.location.search);}
    }catch{setError('Pro result navigation is invalid');}
  },[state.document.rootInstanceId]);
  const [keyEditorOpen,setKeyEditorOpen]=useState(false);
  const [aiMarkerActive,setAiMarkerActive]=useState(false);
  const [proMarking,setProMarking]=useState(false);
  const markerSketch=useMarkerSketch({compositionSize:state.document.settings,now:()=>studioSession.read().playback.time});
  /** An unsaved sketch belongs to the frame it was drawn on: moving off that frame asks first, as leaving does. */
  const guardPlayhead=(operation:{type:string;time?:number},go:()=>void)=>{
    if(!sketchHoldsPlayhead(operation,markerSketch.dirty,markerSketch.startedAt)){go();return;}
    markerSketch.requestExit(()=>{markerSketch.reset(markerSketch.editingMarker?'pick':markerSketch.tool);go();});
  };
  // Any other move of the playhead (marker or keyframe jumps, panels, the host) is caught here.
  const sketchRef=useRef(markerSketch);sketchRef.current=markerSketch;
  useEffect(()=>holdSketchFrame({subscribe:studioSession.subscribe,time:()=>studioSession.read().playback.time,seek:time=>studioSession.dispatch({type:'playback',operation:{type:'seek',time}})},{
    heldFrame:()=>sketchRef.current.heldFrame(),
    requestExit:proceed=>sketchRef.current.requestExit(proceed),
    reset:()=>sketchRef.current.reset(sketchRef.current.editingMarker?'pick':sketchRef.current.tool),
  }),[studioSession]);
  const wasAiMarkerActive=useRef(aiMarkerActive);
  useEffect(()=>{
    if(aiMarkerActive&&!wasAiMarkerActive.current&&!markerSketch.editingMarker)markerSketch.setTool('pick');
    if(!aiMarkerActive&&wasAiMarkerActive.current&&!markerSketch.editingMarker)markerSketch.reset('pick');
    wasAiMarkerActive.current=aiMarkerActive;
  },[aiMarkerActive,markerSketch.editingMarker]);
  // A To Agent note being written: shown on the timeline at its moment until sent or
  // dropped, as in Standard. A picked place's note is written on the picture; a moment
  // chosen on a layer's row keeps that layer as its target. The layer under a picked
  // point is remembered and offered as the target when the note is opened in Notes.
  const [agentDraft,setAgentDraft]=useState<PendingAnchor&{target?:MarkerLocation['target'];candidateTarget?:MarkerLocation['candidateTarget']}>();
  const [agentFocus,setAgentFocus]=useState(0);
  const markerNotes=useMarkerNotes({state,enabled:markersOn,captureFrames:!features.comments,draft:agentDraft,capture:captureMarkerFrame,command:body=>commands.mutate('markers',body),track:transport.track});
  const candidates=useRef(new Map<string,NonNullable<MarkerLocation['candidateTarget']>>());
  // A marker clicked on the picture or the timeline opens in place, growing out of its plate.
  const [quick,setQuick]=useState<QuickEditAnchor&{n:number}>(),quickCount=useRef(0);
  const openMarkerPort=useRef<AiMarkerServices['open']>(()=>{});
  const openMarker=useRef<AiMarkerServices['open']>((...args)=>openMarkerPort.current(...args)).current;
  const sketchTimelineDraft=!agentDraft&&aiMarkerActive&&!proMarking&&!markerSketch.editingMarker?{time:markerSketch.startedAt??time}:undefined;
  const {data:markerData,savePending:saveMarkerDetails,saveDetailsForArchive,creationColor,setCreationColor,markerEditor,markerCreation,hasActiveGesture:markerGestureActive,setMarkerEditor,showMarker,selectMarker,beginMarkerMarquee,finishMarkerMarquee,addMarker,timeMarkers,showCanvas,showTimeline,setShowCanvas,setShowTimeline,renderMarkerLane,renderProjectMarkers,renderCompactMarkers,openCreatedMarker,leaveMarker,keepMarker,pinMarker,closeMarkerEditor,registerMarkerSave,setSelected:setSelectedMarkers}=useTimeMarkers({
    enabled:markersOn,draft:agentDraft??sketchTimelineDraft,pendingMarkers:markerNotes.markers,contextKey:editEpoch,document:state.document,schema,composition,session:studioSession,selected:studioView.selection.markers,
    hiddenTimelineInstances:studioView.hiddenTimelineInstances,
    reveal:revealMarkerLayer,
    locked:sessionLocked,label:text('AI 标记'),pause:()=>setPlaying(false),seek:setTime,error:setError,
    command:body=>commands.mutate('markers',body),open:openMarker,
  });
  pendingMarkerInput.current = () => Boolean(agentDraft || markerSketch.dirty || markerSketch.editingMarker || markerCreation || markerGestureActive());
  sketchUndoRef.current = {
    undo: markerSketch.undo,
    redo: markerSketch.redo,
    hasDraft: () => Boolean(agentDraft || quick || markerSketch.editingMarker || markerSketch.dirty || markerEditor),
  };
  const saveMarkerPending=async()=>{if(!await saveMarkerDetails())return false;try{await markerNotes.flush();return true;}catch(error){setError(String(error));return false;}};
  openMarkerPort.current=(id,anchor,mode='pin')=>{
    if(timeMarkers.some(marker=>marker.id===id&&marker.intent?.kind==='pro-edit')){showMarker(id,anchor,'pin');return;}
    if(mode!=='pin'){showMarker(id,anchor,mode);return;}
    keepMarker();if(markerEditor?.pinned===false)setMarkerEditor(undefined);
    if(sessionLocked||markerCreation)return;setPlaying(false);
    setQuick({...quickEditAnchor(id,anchor),n:++quickCount.current});
  };
  useEffect(()=>{if(quick&&!timeMarkers.some(item=>item.id===quick.id))setQuick(undefined);},[quick,timeMarkers]);
  const quickMarker=quick&&timeMarkers.find(item=>item.id===quick.id);
  const [notesDockRequest,setNotesDockRequest]=useState<{tab:DockTab;nonce:number}>();
  const openNotesDock=()=>setNotesDockRequest(previous=>({tab:'notes',nonce:(previous?.nonce??0)+1}));
  const prepareArchive=async()=>{
    await prepareProjectAction();
    await prepareProjectArchive(()=>saveDetailsForArchive(openNotesDock),()=>markerNotes.flush(note=>{
      setPlaying(false);setTime(note.start);openNotesDock();
    }),()=>transport.flush());
    await audioLayout.flush();
  };
  // Keep Pro's target binding, optimistic saves and conflict handling. The
  // existing marker detail editor now lives in Notes instead of a pinned popover.
  useEffect(()=>{
    if(markerEditor?.view==='manager'||markerEditor?.id&&markerEditor.pinned!==false&&!timeMarkers.some(marker=>marker.id===markerEditor.id&&marker.intent?.kind==='pro-edit'))openNotesDock();
  },[markerEditor?.id,markerEditor?.view,markerEditor?.pinned]);
  useEffect(()=>{if(markerEditor?.id&&!timeMarkers.some(marker=>marker.id===markerEditor.id))closeMarkerEditor();},[markerEditor?.id,timeMarkers]);
  const submitAgentNote=async({notes,attachments,start,duration=0,onResolve='delete',proControls}:AgentNote)=>{
    if(sessionLocked||!await saveMarkerDetails())throw new Error(text('当前不能编辑'));
    setPlaying(false);
    const id=randomUuid(),at=start??agentDraft?.time??studioSession.read().playback.time;
    const point=markerAnchorFrom(agentDraft);
    const isPro=Boolean(agentDraft?.proSplit);
    markerNotes.submit({id,timeSpace:'project',start:at,...(!isPro&&duration>0?{end:at+duration}:{}),number:agentDraft?.number??nextMarkerNumber(),label:isPro?'Pro':text('AI 标记'),notes,
      color:isPro?'#df783e':agentDraft?.color??creationColor,origin:'user',onResolve:isPro?'delete':onResolve,
      ...(isPro?{intent:{kind:'pro-edit',...(proControls?.length?{controls:proControls}:{})}}:{}),
      ...(point?{anchor:point}:{}),...(agentDraft?.target?{target:agentDraft.target}:{}),
      },attachments);
    if(agentDraft?.candidateTarget)candidates.current.set(id,agentDraft.candidateTarget);
    // The local marker stays at its moment while the single save finishes.
    setAgentDraft(undefined);
    if(!isPro)setAiMarkerActive(false);
  };
  const editMarkerSketch=(id:string)=>{
    if(sessionLocked)return;
    const target=timeMarkers.find(item=>item.id===id);
    if(!target||target.timeSpace!=='project')return;
    setPlaying(false);
    if(target.start!==undefined)setTime(target.start);
    setAgentDraft(undefined);setQuick(undefined);closeMarkerEditor();
    markerSketch.startEditing(target);
  };
  const submitMarkerSketch=async(note:AgentNote)=>{
    if(sessionLocked||!await saveMarkerDetails())throw new Error(text('当前不能编辑'));
    setPlaying(false);
    if(markerSketch.editingMarker){
      await saveEditedSketchMarker({
        marker:markerSketch.editingMarker,note,compositionSize:state.document.settings,
        captureFrame:captureMarkerFrame,captureFrames:!features.comments,
        command:body=>commands.mutate('markers',body),revision:state.document.revision,
      });
      markerSketch.reset('pick');
      if(!proMarking)setAiMarkerActive(false);
      return;
    }
    const id=randomUuid(),at=note.start??markerSketch.startedAt??studioSession.read().playback.time;
    const nextSketch=note.sketch?.items.length?note.sketch:undefined;
    const point=sketchAnchorBounds(nextSketch,state.document.settings);
    const isPro=proMarking;
    markerNotes.submit({id,timeSpace:'project',start:at,...(!isPro&&(note.duration??0)>0?{end:at+(note.duration??0)}:{}),
      number:nextMarkerNumber(),label:isPro?'Pro':text('AI 标记'),notes:note.notes,
      color:isPro?'#df783e':note.color??creationColor,origin:'user',onResolve:isPro?'delete':note.onResolve??'delete',
      ...(isPro?{intent:{kind:'pro-edit',...(note.proControls?.length?{controls:note.proControls}:{})}}:{}),
      ...(point?{anchor:point}:{}),...(nextSketch?{sketch:nextSketch}:{})},note.attachments);
    markerSketch.reset('pick');
    if(!isPro)setAiMarkerActive(false);
  };
  const cancelMarkerSketch=()=>{
    const wasEditing=Boolean(markerSketch.editingMarker);
    markerSketch.reset('pick');
    setAgentDraft(undefined);
    if(proMarking)setProMarking(false);
    if(!wasEditing)setAiMarkerActive(false);
  };
  const nextMarkerNumber=()=>Math.max(Number((state.document as {markerSequence?:number}).markerSequence??0),...timeMarkers.map(item=>item.number??0))+1;
  /** A place picked on the picture waits for its note there; it is saved with the note. */
  const pickPlace=(location:MarkerLocation&{anchor:{x:number;y:number}})=>{
    if(sessionLocked)return;
    markerSketch.requestExit(()=>{setAiMarkerActive(false);setPlaying(false);
    setAgentDraft({time:location.time??studioSession.read().playback.time,number:nextMarkerNumber(),color:creationColor,...location.anchor,
      ...(location.target?{target:location.target}:{}),...(location.candidateTarget?{candidateTarget:location.candidateTarget}:{})});});
  };
  /** A moment chosen on the timeline: the playhead goes there and To Agent takes the note. */
  const beginDraft=(location:MarkerLocation&{time:number},anchor?:DOMRect)=>{
    if(sessionLocked)return;
    markerSketch.requestExit(()=>{setAiMarkerActive(false);setPlaying(false);setTime(location.time);
    setAgentDraft({time:location.time,number:nextMarkerNumber(),color:creationColor,...(location.target?{target:location.target}:{}),...(anchor?{timelineAnchor:{x:anchor.left+anchor.width/2,y:anchor.bottom}}:{})});
    if(!anchor)setAgentFocus(value=>value+1);});
  };
  const aiMarkerPorts=useRef({setSelectedMarkers,addMarker,selectMarker,showMarker,leaveMarker,commands,setMarkerEditor,setError,pickPlace,beginDraft,editMarkerSketch});
  aiMarkerPorts.current={setSelectedMarkers,addMarker,selectMarker,showMarker,leaveMarker,commands,setMarkerEditor,setError,pickPlace,beginDraft,editMarkerSketch};
  const aiMarkerServices=useMemo<AiMarkerServices>(()=>({
    // Without a request there is no marker sync with Agents.
    request:features.agent?request:undefined,
    markerAgentDecides:state.uiPreferences?.markerAgentDecides,setMarkerAgentDecides:async enabled=>{
      await request('studio/preferences',{markerAgentDecides:enabled});await project.refresh();
    },
    active:aiMarkerActive,locked:sessionLocked||Boolean(markerCreation),creationColor,markers:timeMarkers,pendingSaves:markerNotes.saves,selected:markerCreation?[{id:markerCreation.marker.id}]:studioView.selection.markers,showCanvas,showTimeline,setShowCanvas,setShowTimeline,
    add:(location,anchor)=>{
      if(proMarking&&location.anchor){
        setPlaying(false);
        setAgentDraft({time:location.time??studioSession.read().playback.time,number:nextMarkerNumber(),color:'#df783e',...location.anchor,proSplit:true,
          ...(location.target?{target:location.target}:{}),...(location.candidateTarget?{candidateTarget:location.candidateTarget}:{})});
        return Promise.resolve();
      }
      if(proMarking)return aiMarkerPorts.current.addMarker({...location,intent:{kind:'pro-edit' as const}},anchor);
      // As in Standard, a place on the picture or a moment on the timeline waits for its
      // note and is saved with it; a request about an object, with no moment, opens its card.
      if(!location.intent&&location.anchor){aiMarkerPorts.current.pickPlace({...location,anchor:location.anchor});return Promise.resolve();}
      if(!location.intent&&location.time!==undefined){aiMarkerPorts.current.beginDraft({...location,time:location.time},anchor);return Promise.resolve();}
      setAiMarkerActive(false);return aiMarkerPorts.current.addMarker(location,anchor);},
    select:(...args)=>aiMarkerPorts.current.selectMarker(...args),
    setSelected:markers=>aiMarkerPorts.current.setSelectedMarkers(markers),
    open:openMarker,leave:()=>aiMarkerPorts.current.leaveMarker(),
    commit:(markers,revision)=>aiMarkerPorts.current.commands.mutate('markers',{operation:'upsert',markers,expectedRevision:revision}),
    error:message=>aiMarkerPorts.current.setError(message),
    manage:()=>aiMarkerPorts.current.setMarkerEditor({view:'manager'}),
    editingSketchId:markerSketch.editingMarker?.id,
    editSketch:id=>aiMarkerPorts.current.editMarkerSketch(id),
  }),[request,project,features,proMarking,aiMarkerActive,markerSketch.editingMarker?.id,sessionLocked,markerCreation,creationColor,timeMarkers,markerNotes.saves,studioView.selection.markers,showCanvas,showTimeline,state.uiPreferences?.markerAgentDecides]);
  useEffect(()=>{if(aiMarkerActive)setPlaying(false);},[aiMarkerActive]);
  const {retimeInstances,retimeTarget,graphFocus,setGraphFocus,openRetime,openRetimeCurve,closeRetime,closeAllRetime}=useRetimeControls({
    document:state.document,schema,selection:studioView.selection,time,pause:()=>setPlaying(false),openPro,
    select:instanceId=>studioSession.dispatch({type:'select',instances:[instanceId]}),
    reveal:instanceId=>timelineDisclosure[1](previous=>new Set(previous).add(instanceId)),
    activateCurve:()=>setCurveActivation({open:true}),
  });
  const keyframeInspector = studioView.selection.keys.length ? (<KeyframeSelectionPanel compact hideEasing
            commitOperations={async operations=>{setPlaying(false);await commands.batch(operations,{expectedRevision:state.document.revision,expectedBuildId:buildId});}}
            navigate={(key, time) => {
              setTime(time);
              studioSession.dispatch({
                type: "select",
                keyframes: { keys: [key] },
              });
              revealMarkerLayer({instanceId:key.instanceId,...(key.parameter?{parameter:key.parameter}:{})},time);
            }}
            editContext={keyframeEditContext}
            commitValue={async (key, value) => {
              setPlaying(false);
              if (key.effectId)
                await commands.mutate("effects", {
                  ...key,
                  operation: "keyframe-edit",
                  value,
                });
              else await commands.mutate("keyframe/edit", { ...key, value });
            }}
            previewValue={(key, value) => {
              if (value === undefined) {
                setCurveDraft(null);
                return;
              }
              setPlaying(false);
              try {
                const operation = key.effectId
                  ? {
                      type: "effects" as const,
                      ...key,
                      operation: "keyframe-edit" as const,
                      value: value as EffectValue,
                    }
                  : {
                      type: "keyframe/edit" as const,
                      ...key,
                      value: value as EditableValue,
                    };
                setCurveDraft({
                  context: keyframeEditContext,
                  document: applyCompositionBatch(state.document, schema, {
                    operations: [operation],
                    expectedRevision: state.document.revision,
                  }),
                });
              } catch {
                setCurveDraft(null);
              }
            }}
            preview={(easing) => {
              if (easing === undefined) {
                setCurveDraft(null);
                return;
              }
              setPlaying(false);
              try {
                setCurveDraft({
                  context: keyframeEditContext,
                  document: editCompositionKeyframeSelection(
                    state.document,
                    schema,
                    {
                      operation: "easing",
                      keys: studioView.selection.keys,
                      easing,
                      expectedRevision: state.document.revision,
                    },
                  ),
                });
              } catch {
                setCurveDraft(null);
              }
            }}
            document={state.document}
            schema={schema}
            selection={studioView.selection.keys}
            locked={editingLocked}
            commit={async (action) => {
              setPlaying(false);
              if(action.operation==='remove')await commands.batch(projectKeyframeRemoveOperations(state.document,schema,studioView.selection.keys,time));
              else await commands.mutate("keyframes/selection", {...action,keys:studioView.selection.keys,time});
            }}
          />) : <p className="studio-curve-empty">{text("选择关键帧以调整运动曲线")}</p>;
  const renderAudio=(instanceId:string,view:import('../components/timeline/TimelineRanges.js').TimelineGeometry)=>{
    const shift=timingMove?timelineWaveformShift(timingMove,instanceId):undefined;
    // A timing gesture never recomputes a mapped envelope: a move translates the
    // prepared one, and a trim keeps it under the changing clip edges until saved.
    // Waveforms read straight from the source stay live; they are cheap to redraw.
    const held=shift===undefined&&timingPreview&&timingDraft?.range&&!canReadAudioSourceWaveform(timingPreview,schema,instanceId);
    return <AudioWaveform document={shift!==undefined?timingMove!.document:held?state.document:timingPreview ?? parameterPreview ?? curvePreview ?? state.document} schema={schema} instanceId={instanceId} resources={resources} composition={composition}
      view={shift?{...view,scroll:view.scroll-shift*view.pixelsPerSecond}:view} priority={timingPreview||parameterPreview||curvePreview?'interaction':'visible'}/>;
  };

  const seekTimeline=(time:number)=>guardPlayhead({type:'seek',time},()=>{studioSession.dispatch({type:'playback',operation:{type:'seek',time}});});
  const selectTimelineItems=(selection:import('./timeline-selection.js').TimelineSelection)=>{setPlaying(false);studioSession.dispatch({type:'select',instances:selection.instances,keyframes:{keys:selection.keys},markers:selection.markers});finishMarkerMarquee();};
  const renderTimeline=(active:boolean)=>(<TimelineSessionView session={studioSession} centerPlayheadOnShow followPlayback rememberPosition positionKey={timelineReveal}>{timelineView=><CompositionTimeline seekTimeline={seekTimeline} selectMarquee={selectTimelineItems} selectedMarkers={studioView.selection.markers} beginMarquee={beginMarkerMarquee} retimeInstances={retimeInstances} previewDocument={timingPreview} previewMove={timingMove} openRetime={id=>void openRetime(id)} renderRetime={(id,view)=>retimeInstances.has(id)?<RetimeControls select={()=>studioSession.dispatch({type:"select",instances:[id]})} document={state.document} schema={schema} instanceId={id} view={view} time={time} contextKey={editEpoch} locked={editingLocked}
              commit={async(operations,expectedRevision)=>{setPlaying(false);await commands.batch(operations,{expectedRevision,expectedBuildId:buildId});}}
              preview={operations=>{if(!operations?.length){setTimingDraft(null);return;}try{setPlaying(false);setTimingDraft({document:applyCompositionBatch(state.document,schema,{operations,expectedRevision:state.document.revision}),epoch:editEpoch,revision:state.document.revision});}catch{setTimingDraft(null);}}}
              openCurve={(keyId,at)=>openRetimeCurve(id,keyId,at)} close={()=>closeRetime(id)}/>:null} addMarkerAt={features.agent?at=>beginDraft({time:at}):undefined} addKeysAt={(at,id,parameter)=>void addKeysAt(at,id,parameter)} canAddKeysAt={(id,parameter)=>targetsAt(id,parameter).length>0} renderMarkers={renderProjectMarkers} renderInstanceMarkers={(id,view,visible,includeHidden)=>renderMarkerLane(view,id,visible,includeHidden)} renderAudio={renderAudio} audioResources={resources} audioLayout={audioLayout} savedAudioLayout={state.audioLayout} composition={composition} soloIds={soloIds} toggleSolo={toggleSolo} toggleMuted={id=>{const mute=audioMuteState(state.document,schema,id,time);if(mute&&!mute.readOnly)void commands.mutate('edit',{instanceId:id,parameter:mute.parameter,value:!mute.muted,time}).catch(cause=>setError(String(cause)));}} active={active}
            onToggleCurveMode={()=>setCurveActivation(state=>({open:!state.open}))}
            previewTiming={(next,move)=>{if(next){setPlaying(false);setTimingSelectionSuspended(Boolean(move));}setTimingDraft(next?{document:next,move,range:true,epoch:editEpoch,revision:state.document.revision}:null);}}
            commitTiming={async(instanceId,timing,expectedRevision)=>{setPlaying(false);return (await commands.mutate('timing',{instanceId,timing,expectedRevision,expectedBuildId:buildId})).document.revision;}}
            dropEffect={dropEffect}
            contextKey={editEpoch}
            locked={editingLocked}
            navigationLocked={sessionLocked}
            operation={(operation) => {
              if (operation.type !== "configure")
                studioSession.dispatch({ type: "timeline", operation });
            }}
            reorder={async(instanceId,targetId,expectedRevision)=>{setPlaying(false);await commands.mutate("layer-order",{instanceId,targetId,expectedRevision,expectedBuildId:buildId});}}
            setVisible={async(instanceId,visible,expectedRevision)=>{setPlaying(false);await commands.mutate("visibility",{instanceId,visible,expectedRevision,expectedBuildId:buildId});}}
            selectedInstances={studioView.selection.instances}
            playing={playing}
            revealTarget={timelineReveal}
            selectInstance={(id,track) => {
              studioSession.dispatch({ type: "select", instances: [id] });
              if(track)inspectTimelineKey(track);
            }}
            inspectKey={inspectTimelineKey}
            hiddenInstances={studioView.hiddenTimelineInstances}
            onTimelineDisplay={(instanceId, visible) => studioSession.dispatch({type: "layer-display", instanceId, visible})}
            view={timelineView}
            selectedReferences={studioView.selection.keys}
            navigateKeys={keys=>studioSession.dispatch({type:"select",instances:[...studioSession.read().selection.instances],keyframes:{keys}})}
            selectedKeys={studioView.selection.keys.map(
              (key) => key.keyframeId,
            )}
            selectKey={(key, additive) => {
              const group = resolveCompositionKeyframeSelection(
                state.document,
                { keys: [key] },
                schema,
              );
              const selected = studioView.selection.keys;
              const keys = additive
                ? selected.some((item) => item.keyframeId === key.keyframeId)
                  ? selected.filter(
                      (item) =>
                        !group.some(
                          (member) => member.keyframeId === item.keyframeId,
                        ),
                    )
                  : [...selected, ...group]
                : group;
              studioSession.dispatch({ type: "select", keyframes: { keys } });
            }}
            selectKeys={(keys, additive) =>
              studioSession.dispatch({
                type: "select",
                keyframes: {
                  keys: additive
                    ? [...studioView.selection.keys, ...keys]
                    : keys,
                },
              })
            }
            moveSelection={async (keys, delta, expectedRevision) => {
              const updated=await commands.batch(projectKeyframeMoveOperations(state.document,schema,keys,delta), {expectedRevision,expectedBuildId:buildId});
              setError("");
              return updated.document.revision;
            }}
            document={state.document}
            schema={schema}
            time={time}
            seek={(time) => {
              setPlaying(false);
              setTime(time);
            }}
            move={(instanceId, parameter, keyframeId, time) =>
              updateKeyframe(instanceId, parameter, keyframeId, { time })
            }
            disclosure={timelineDisclosure} headingSize={timelineHeading}
            commitKeys={commitLayerOperations}
            editKeys={()=>setKeyEditorOpen(true)}
            curveMode={curveOpen} renderGraph={model=>(<ValueGraphEditor seekTimeline={seekTimeline} focus={graphFocus} active={active&&curveOpen} document={state.document} schema={schema} contextKey={editEpoch} time={time} view={model.view} embedded preparedCurves={model.curves} curveSelection={model.selection} snapFrames={model.snapFrames} snapTargets={model.snapTargets} locked={editingLocked}
          selectedInstances={studioView.selection.instances} selectedKeys={studioView.selection.keys} editKeys={()=>setKeyEditorOpen(true)}
          operation={operation=>{if(operation.type!=="configure")studioSession.dispatch({type:"timeline",operation});}}
          seek={value=>{setPlaying(false);setTime(value);}} pause={()=>setPlaying(false)} toggle={()=>setCurveActivation(state=>({open:!state.open}))}
          select={key=>{studioSession.dispatch({type:"select",keyframes:{keys:resolveCompositionKeyframeSelection(state.document,{keys:[key]},schema)}});inspectTimelineKey(key);model.revealKey(key);}}
          preview={operations=>{
            if(!operations?.length){setCurveDraft(null);return;}
            try{setCurveDraft({context:keyframeEditContext,document:applyCompositionBatch(state.document,schema,{operations,expectedRevision:state.document.revision})});}catch{setCurveDraft(null);}
          }}
          commit={async(operations,expectedRevision)=>{setPlaying(false);return (await commands.batch(operations,{expectedRevision,expectedBuildId:buildId})).document.revision;}}
        />)}
          />}</TimelineSessionView>);
  const focusParameterMarker=(target:EventTarget)=>{
    if(editingLocked||!(target instanceof Element)||!target.closest('input,textarea,select,button,[role="slider"],[contenteditable="true"]'))return;
    const instanceId=target.closest<HTMLElement>('.studio-parameter-group[data-instance-id]')?.dataset.instanceId;
    if(instanceId)studioSession.dispatch({type:'marker-focus',instanceId});
  };
  const renderInspector = (scope: "selection" | "root") => (
    <fieldset
      disabled={editingLocked}
      style={{ border: 0, padding: 0, margin: 0 }}
    >
      <aside onPointerDownCapture={event=>focusParameterMarker(event.target)} onFocusCapture={event=>focusParameterMarker(event.target)} data-keyframe-interaction={scope === "selection" ? "" : undefined} ref={scope === "selection" ? proInspector : globalInspector} aria-label={scope === "root" ? "Global parameters" : "Parameters"} className="studio-parameter-panel">
      {scope==='selection'&&canvasRestriction&&<ReadonlyNotice onDismiss={()=>setCanvasRestriction(null)} reason={canvasRestriction.reason} prompt={canvasRestriction.prompt}/>}

        {scope === "selection" && studioView.selection.instances.length > 1 && (
          <MultiParameterPanel
            previewDocument={parameterPreview}
            document={state.document}
            schema={schema}
            ids={studioView.selection.instances}
            time={time}
            epoch={editEpoch}
            disabled={editingLocked}
            pause={() => setPlaying(false)}
            preview={setParameterDraft}
            commit={async (operations) => {
              await commands.mutate("batch", { operations });
            }}
          />
        )}
        {/* nothing chosen yet: say where the properties come from instead of an empty panel */}
        {scope === "selection" && !studioView.selection.instances.length && inspectorInstanceIds(state.document.rootInstanceId, studioView.selection, scope).length === 0 && (
          <p className="studio-inspector-empty">{text("在画面或时间线上选中图层，这里会显示它的参数。")}</p>
        )}
        {inspectorInstanceIds(state.document.rootInstanceId, studioView.selection, scope)
          .map(id => {
            const instance = state.document.instances[id];
            if (!instance) return null;
            return (
            <ParameterGroup
              kindLabel={id===state.document.rootInstanceId?"PROJECT":"COMP"}
              key={id}
              label={readableInstanceNames.get(id) ?? instance.componentId}
              sectionLabel={schema.components[instance.componentId].audio ? "声音参数" : "内容与外观"}
              instanceId={id}
              supplementaryControls={<>
                {schema.components[instance.componentId].audio&&<AudioOwnership document={state.document} schema={schema} id={id} locked={editingLocked} commit={(operations,expectedRevision)=>commands.batch(operations,{expectedRevision,expectedBuildId:buildId})}/>}
                {schema.components[instance.componentId].audio&&<AudioFadePanel document={state.document} schema={schema} composition={composition} time={time} onEditStart={()=>setPlaying(false)} instanceId={id} locked={editingLocked} preview={(parameter,value)=>previewControlField(id,parameter,value)} reset={async parameter=>{await commands.mutate("reset",{parameters:[{instanceId:id,parameter}]});}} keyframe={async parameter=>{await commands.mutate("keyframe/set",{instanceId:id,parameter,time});}} commit={async(parameter,value)=>{setPlaying(false);return commands.mutate('edit',{instanceId:id,parameter,value,time});}}/>}
                {schema.components[instance.componentId].video&&<VideoSoundPanel document={state.document} schema={schema} instanceId={id} locked={editingLocked} preview={assetPreview} command={async body=>{setPlaying(false);return commands.mutate('audio',body);}} select={instanceId=>studioSession.dispatch({type:'select',instances:[instanceId]})}/>}
              </>}
              transformControls={basicBindings(state.document,schema,id)&&<AnchorPresets disabled={editingLocked||computedParameters(state.document,schema,id).some(([,field])=>Boolean(field.basicProperty))} change={async anchor=>{
                const element=Array.from(work.scene.elements<HTMLElement>(studioScope.root.current!, '[data-mh-basic]') ?? []).find(element=>element.dataset.mhOwner===id&&!element.hasAttribute('data-mh-readonly')&&!element.closest('[data-mh-preview-buffer="hidden"]'));
                const box=element&&work.scene.layout(element);
                if(!element||!box!.offsetWidth||!box!.offsetHeight)throw new Error(text('请先将播放头移到图层可见的时间。'));
                const offset=layerTransformOffset(element),origin=applyTransformOffset(evaluatedBasicTransform(state.document,schema,id,time),offset),size=layoutSize(work.scene,element),value=changeBasicAnchor(origin,{x:anchor.x*size.width,y:anchor.y*size.height});
                const operations=basicTransformEdits(id,basicBindings(state.document,schema,id)!,origin,value,time,offset);
                if(operations.length){setPlaying(false);await commands.batch(operations,{expectedRevision:state.document.revision,expectedBuildId:buildId});}
              }}/>}
              timeControls={id!==state.document.rootInstanceId&&!instance.linkedVideo&&<TimeRemapPanel retimeOpen={retimeInstances.has(id)} openRetime={()=>openRetime(id)} document={state.document} schema={schema} instanceId={id} locked={editingLocked}
                commit={async(operations,expectedRevision)=>{setPlaying(false);await commands.batch(operations,{expectedRevision,expectedBuildId:buildId});}}/>}
              disabled={editingLocked}
              onResetParameters={async names=>{if(!names.length)return;setPlaying(false);await commands.mutate("reset",{parameters:names.map(parameter=>({instanceId:id,parameter}))});}}
              onReset={async () => {
                setPlaying(false);
                const parameters = Object.entries(
                  presentationSchema.components[instance.componentId].parameters,
                )
                  .filter(
                    ([name, field]) =>
                      ![
                        "effects",
                        "table",
                        "component",
                        "component-list",
                      ].includes(field.kind) &&
                      !(
                        Object.values(
                          schema.components[instance.componentId].outputs ?? {},
                        ).some((output) => output.parameter === name) &&
                        !instance.drivers?.[name]
                      ),
                  )
                  .map(([parameter]) => ({ instanceId: id, parameter }));
                if (parameters.length)
                  await commands.mutate("reset", { parameters });
              }}
            >
              {editingLocked && (
                <ReadonlyNotice
                  reason={
                    "工程暂时无法编辑，请等待当前操作完成。"
                  }
                />
              )}
              <ComponentEditorHost onOpenPro={openPro} onFieldStart={()=>setPlaying(false)} onFieldPreview={previewControlField} read={request} assetPreview={assetPreview} replaceAsset={replaceAssetPort} runtime={work} schema={schema} document={state.document} instanceId={id} buildId={buildId} time={time} locked={editingLocked}
                command={async(route,change)=>{setPlaying(false);return commands.mutate(route,change);}}/>
              {computedParameters(state.document, schema, id).map(
                ([name, field]) => (
                  <ReadonlyNotice
                    key={`readonly-${name}`}
                    reason={`${field.label}由代码计算，不能直接修改。`}
                    prompt={`让${field.label}可以手动调整。`}
                  />
                ),
              )}
              {id !== state.document.rootInstanceId && id !== state.document.cameraInstanceId && !schema.components[instance.componentId].audio &&
                !Object.values(
                  presentationSchema.components[instance.componentId].parameters,
                ).some(
                  (field) =>
                    field.kind === "transform" || field.kind === "geometry" || field.basicProperty,
                ) && (
                  <ReadonlyNotice
                    reason="此图层未开放画布拖动，已开放的参数可在属性面板编辑。"
                    prompt="让这个元素的位置可以拖动调整。"
                  />
                )}
              {Object.entries(presentationSchema.components[instance.componentId].parameters).filter(([,field])=>field.kind==="table").map(([parameter,field])=><div key={parameter} data-pro-parameter={parameter}><TableEditor target={{instanceId:id,parameter}} parameter={field} rows={instance.values[parameter] as TableRow[]} contextKey={`${buildId}:${state.document.revision}`} locked={editingLocked}
                commit={async change=>{setPlaying(false);await commands.mutate("table",{instanceId:id,parameter,...change,expectedRevision:state.document.revision,expectedBuildId:buildId});}}/></div>)}
              {Object.entries(
                presentationSchema.components[instance.componentId].parameters,
              )
                .filter(([, parameter]) => parameter.kind === "component-list")
                .map(([name, parameter]) => {
                  const entries = instance.values[name] as InstanceReference[];
                  return (
                    <ComponentListEditor key={name} label={parameter.label} locked={editingLocked}
                      minItems={parameter.minItems} maxItems={parameter.maxItems}
                      items={entries.map(reference=>({id:reference.$instance,label:readableInstanceNames.get(reference.$instance)!}))}
                      commit={async change=>{await list(id,name,change.operation,change.instanceId,change.index);}}>
                      <SequenceEditor document={state.document} schema={schema} instanceId={id} parameter={name} locked={editingLocked} commit={async change=>{setPlaying(false);await commands.mutate("sequence",{...change,expectedBuildId:buildId});}}/>
                    </ComponentListEditor>
                  );
                })}
              {Object.entries(
                presentationSchema.components[instance.componentId].parameters,
              )
                .filter(
                  ([name, parameter]) =>
                    !([schema.components[instance.componentId].audio?.hold,schema.components[instance.componentId].audio?.holdAt,schema.components[instance.componentId].audio?.stream,schema.components[instance.componentId].audio?.fadeIn,schema.components[instance.componentId].audio?.fadeOut].includes(name)) &&
                    !(instance.linkedVideo&&['asset','startFrom','playbackRate','loop','hold','holdAt'].includes(name)) &&
                    ![
                      "effects",
                      "table",
                      "component",
                      "component-list",
                    ].includes(parameter.kind) &&
                    !(
                      Object.values(
                        schema.components[instance.componentId].outputs ?? {},
                      ).some((output) => output.parameter === name) &&
                      !instance.drivers?.[name]
                    ),
                )
                .filter(([, parameter]) => parameterVisible(parameter, instance.values))
                .map(([name, parameter]) => (
                  <ParameterField
                    key={name}
                    testId={`field-${id}-${name}`}
                    parameter={schema.components[instance.componentId].audio?.loop===name?{...parameter,label:text('循环播放素材'),description:text('素材会自动循环播放，你可以任意延长声音片段')}:parameter}
                    keyframeTracks={[{instanceId:id,parameter:name}]}
                    parameterName={name}
                    markerTarget={{kind:'parameter',instanceId:id,parameter:name}}
                    unit={schema.components[instance.componentId].audio?.volume === name ? 'dB' : [schema.components[instance.componentId].audio?.fadeIn,schema.components[instance.componentId].audio?.fadeOut,schema.components[instance.componentId].audio?.startFrom,schema.components[instance.componentId].audio?.holdAt].includes(name) ? 's' : undefined}
                    previewValue={parameterPreview?.instances[id] ? evaluateInstanceValues(parameterPreview.instances[id], schema, instanceLocalTime(parameterPreview,schema,id,time))[name] : undefined}
                    geometryReference={state.document.settings}
                    onGeometrySettings={async (edit) => {
                      await transport.flush();
                      await commands.mutate("geometry", {
                        instanceId: id,
                        parameter: name,
                        time,
                        ...edit,
                      });
                    }}
                    value={
                      evaluateInstanceValues(
                        instance,
                        schema,
                        instanceLocalTime(state.document, schema, id, time),
                      )[name]
                    }
                    contextKey={parameterContextKey(
                      state.document,
                      schema,
                      editEpoch,
                      time,
                      id,
                      name,
                    )}
                    disabled={editingLocked}
                    animated={Boolean(instance.tracks[name])}
                    onStart={() => setPlaying(false)}
                    onPreview={(value, options) =>
                      setParameterDraft((current) =>
                        value === undefined
                          ? current?.instanceId === id &&
                            current.parameter === name
                            ? null
                            : current
                          : {
                              instanceId: id,
                              parameter: name,
                              scaleLinked: options?.scaleLinked,
                              value,
                              contextKey: parameterContextKey(
                                state.document,
                                schema,
                                editEpoch,
                                time,
                                id,
                                name,
                              ),
                            },
                      )
                    }
                    onCommit={async (value, options) => {
                      try {
                        await commands.mutate("batch", {
                          operations: basicParameterEdits(state.document,schema,id,name,value,time,options?.scaleLinked),
                        });
                        setError("");
                      } catch (cause) {
                        setError(
                          cause instanceof Error
                            ? cause.message
                            : String(cause),
                        );
                        throw cause;
                      }
                    }}
                    onReset={async (options) => {
                      setPlaying(false);
                      setParameterDraft(null);
                      await commands.mutate("reset", {
                        parameters: basicParameterResetTargets(state.document,schema,id,name,options?.scaleLinked),
                      });
                    }}
                    onKeyframe={
                      parameter.animatable
                        ? async () => {
                            setPlaying(false);
                            await commands.mutate("keyframe/set", {
                              instanceId: id,
                              parameter: name,
                              time,
                            });
                          }
                        : undefined
                    }
                    assetEditor={
                      parameter.kind === "asset" && features.assets ? (<>
                        <AssetPicker
                          accept={parameter.accept}
                          optional={parameter.optional}
                          value={instance.values[name] as AssetReference}
                          label={parameter.label}
                          disabled={editingLocked}
                          contextKey={`${buildId}:${state.document.revision}:${id}:${name}`}
                          read={request}
                          preview={assetPreview}
                          onReplace={(file) => replaceAsset(id, name, file)}
                          onChoose={async (value) => {
                            setPlaying(false);
                            await commands.mutate("batch", {
                              operations: [{ type: "edit", instanceId: id, parameter: name, value, time }],
                              expectedRevision: state.document.revision,
                              expectedBuildId: buildId,
                            });
                          }}
                        />
                        {schema.components[instance.componentId].audio?.asset===name&&schema.components[instance.componentId].audio?.stream&&<AudioTrackPicker reference={instance.values[name] as AssetReference} stream={Number(instance.values[schema.components[instance.componentId].audio!.stream!])} locked={editingLocked} preview={assetPreview} change={async value=>{setPlaying(false);await commands.mutate('edit',{instanceId:id,parameter:schema.components[instance.componentId].audio!.stream!,value,time});}}/>}
                        </>
                      ) : undefined
                    }
                  >
                    {instance.tracks[name] && (
                      <Button data-telemetry-id="studio.composition-studio.button.001"
                        variant="ghost"
                        size="xs"
                        aria-label={`检查${parameter.label}关键帧`}
                        onClick={() => {
                          const candidates=studioKeyframes(state.document,schema).filter(key=>key.instanceId===id&&key.parameter===name);
                          if(!candidates.length){studioSession.dispatch({type:'select',instances:[id]});setGraphFocus({instanceId:id,parameter:name,channel:'parameter'});setCurveActivation({open:true});return;}
                          const key=candidates.reduce((best,key)=>Math.abs(key.time-time)<Math.abs(best.time-time)?key:best);
                          setTime(key.time);
                          studioSession.dispatch({
                            type: "select",
                            keyframes: {
                              keys: [
                                {
                                  instanceId: id,
                                  parameter: name,
                                  keyframeId: key.keyframeId,
                                  occurrenceTime:key.occurrenceTime,
                                },
                              ],
                            },
                          });
                        }}
                      >
                        关键帧 · {instance.tracks[name].keyframes.length}
                      </Button>
                    )}
                  </ParameterField>
                ))}
              {renderEffectStacks(id)}
            </ParameterGroup>
            );
          })}
      </aside>
    </fieldset>
  );
  const historyPanel = <div className="studio-project-history-page">
    <CornerFrame asChild tone="neutral" surface><section className="studio-project-file-card" aria-label={text("当前工程")}>
      <ProjectNamePanel compact key={`${buildId}:${state.document.revision}`} title={state.document.title ?? schema.id} locked={editingLocked}
        status={<span className="studio-project-save-status" role="status" data-save-phase={presentation.savePhase}><i aria-hidden="true"/>{text(presentation.saveLabel)}</span>}
        rename={async title=>{await commands.mutate("rename",{title,expectedRevision:state.document.revision,expectedBuildId:buildId});}}/>
      {!features.projectFiles || props.managedTutorial ? null : props.projectSave ? props.projectSave({ locked: editingLocked || Boolean(state.historyOperation), prepare: prepareArchive }) : props.onProjectAction && <Button data-telemetry-id="project.save-copy" variant="outline" disabled={editingLocked} onClick={() => void launchProject('save-copy')}>{text('导出工程（.vmg）')}</Button>}
    </section></CornerFrame>
    <ProjectHistoryPanel edits={state.editHistory} entries={features.checkpoints ? state.history?.entries??[] : []} cursor={features.checkpoints ? state.history?.cursor??null : null} locked={Boolean(state.historyOperation)} seekLocked={editingLocked||Boolean(markerCreation)} operation={state.historyOperation?.kind}
    createBlocked={state.documentConflict?"请先解决工程的外部修改冲突。":state.preparing?"请等待当前源码准备完成。":state.error?"当前源码有错误，请修复或恢复 Checkpoint。":!state.sourceCurrent?"请等待当前源码准备完成。":frameError?"当前预览失败，请先修复后再创建 Checkpoint。":undefined}
    create={features.checkpoints?checkpoint:undefined} restore={features.checkpoints?restore:undefined} seek={seekEdit}/></div>;
  const splitMarker=timeMarkers.find(marker=>marker.id===markerEditor?.id&&marker.intent?.kind==='pro-edit');
  const [storedLayout]=useState(()=>readWorkspaceLayout('pro'));
  return (
    <WorkSceneProvider value={work.scene}><ProWorkflowProvider disabled={!features.agent} projectDirectory={state.projectDirectory} onReveal={result=>revealMarkerLayer({instanceId:result.instanceIds[0]},result.time)} projectType="pro" marking={proMarking} markers={state.document.timeMarkers} handoff={state.proHandoff} request={request} locked={editingLocked}
      onMarkingChange={async active=>{if(!await saveMarkerPending())throw new Error('Save the current request first');return markerSketch.requestExit(()=>{closeMarkerEditor();setQuick(undefined);setAgentDraft(undefined);markerSketch.reset('pick');setProMarking(active);setAiMarkerActive(active);setPlaying(false);});}}
      onDiscard={async()=>{const document=viewRef.current.state.document,ids=proRequestIds(document.timeMarkers,true);if(ids.length)await commands.mutate('markers',{operation:'remove',ids,expectedRevision:document.revision});setSelectedMarkers([]);}}
      editor={splitMarker?{id:splitMarker.id,close:closeMarkerEditor,render:close=><ProSplitEditor key={splitMarker.id} marker={splitMarker} types={markerData.types} revision={state.document.revision} locked={editingLocked} creation={markerCreation} registerSave={registerMarkerSave} select={setTime} close={close} command={commands.mutate} assetUrl={reference=>project.content.assetUrl(reference)} preview={assetPreview} captureFrame={captureMarkerFrame}/>} : undefined}
    ><AiMarkerProvider agentHook={!props.managedTutorial} value={aiMarkerServices} projectDirectory={state.projectDirectory}><MarkerRangeProvider timeline={{read:()=>studioSession.read().timeline,dispatch:operation=>{studioSession.dispatch({type:'timeline',operation});}}} project={draft=>draft.id&&state.document.timeMarkers?.[draft.id]?listCompositionMarkers(editCompositionMarkers(state.document,schema,{operation:'upsert',markers:[{id:draft.id,start:draft.start,end:draft.end??null}],expectedRevision:state.document.revision}),schema).find(marker=>marker.id===draft.id):undefined}><ParameterKeyframeNavigationProvider document={state.document} schema={schema} session={studioSession} reveal={revealMarkerLayer}><LayerSnapshots runtime={work} buildId={buildId} version={`${buildId}:${state.document.revision}`} schema={schema} document={state.document} resources={resources}>
    <WorkspaceShell
      initialLayout={storedLayout} onLayoutChange={layout=>writeWorkspaceLayout('pro',layout)}
      dockRequest={notesDockRequest}
      dockEditing={Boolean(markerEditor?.id&&markerEditor.pinned!==false)}
      notesBadge={timeMarkers.filter(marker=>!marker.completion&&marker.origin!=='agent'&&marker.intent?.kind!=='pro-edit').length||undefined}
      notes={markersOn?<NotesPanel markers={timeMarkers} retryTarget={markerNotes.retryTarget} types={markerData.types} selected={aiMarkerServices.selected}
        expanded={markerEditor?.pinned!==false?markerEditor?.id:undefined} setExpanded={id=>{if(!id){closeMarkerEditor();return;}const candidateTarget=candidates.current.get(id);setMarkerEditor({id,pinned:true,...(candidateTarget?{candidateTarget}:{})});}}
        locked={sessionLocked} revision={state.document.revision} command={async(route,body)=>{setPlaying(false);return commands.mutate(route,body);}}
        select={selectMarker} setSelected={setSelectedMarkers} creationColor={creationColor} setCreationColor={setCreationColor}
        registerSave={registerMarkerSave} access={{assetUrl:reference=>project.content.assetUrl(reference),preview:assetPreview,captureFrame:captureMarkerFrame}}
        document={state.document} schema={schema} creation={markerCreation} editorTarget={markerEditor}/>:undefined}
      agentInput={markersOn?<AgentInput locked={sessionLocked||Boolean(markerCreation)} pointing={aiMarkerActive} onPointingChange={setAiMarkerActive} focusRequest={agentFocus}
        pending={agentDraft} upcoming={{number:nextMarkerNumber(),color:creationColor}} types={markerData.types}
        onTypeChange={color=>{setCreationColor(color);setAgentDraft(draft=>draft&&{...draft,color});}}
        onActivate={()=>{if(editingLocked||agentDraft)return;setPlaying(false);setAgentDraft({time:studioSession.read().playback.time,number:nextMarkerNumber(),color:creationColor});}}
        onCancelPending={()=>{setAgentDraft(undefined);if(!proMarking)setAiMarkerActive(false);}} submit={submitAgentNote} timeLabel={timecode(time)} currentTime={time}
        sketch={markerSketch} sketchTime={markerSketch.startedAt===undefined?undefined:timecode(markerSketch.startedAt)} proSplit={proMarking} onSubmitSketch={submitMarkerSketch} onCancelSketch={cancelMarkerSketch}/>:undefined}
      onRename={editingLocked?undefined:async title=>{await commands.mutate("rename",{title,expectedRevision:state.document.revision,expectedBuildId:buildId});}}
      markerToolActive={aiMarkerActive}
      onToolChange={tool=>{const apply=()=>{setProMarking(false);setAiMarkerActive(tool==='markers');};if(tool!=='markers'&&(aiMarkerActive||proMarking))markerSketch.requestExit(apply);else apply();}}
      proNavigation={proNavigation}
      onDeleteSelection={!markerCreation&&canRemoveSelection&&(features.editing||studioView.selection.markers.length>0)?removeSelection:undefined}
      quickControls={studioView.selection.instances.length>1?renderInspector("selection"):Object.values(schema.components[schema.rootComponentId].controls ?? {}).some(control => control.placement === "standard") ? (
        <ComponentEditorHost onOpenPro={openPro} onFieldStart={()=>setPlaying(false)} onFieldPreview={previewControlField} read={request} assetPreview={standardAssetPreview} replaceAsset={replaceAssetPort} key={`standard:${buildId}`} runtime={work} schema={schema} document={state.document}
          instanceId={state.document.rootInstanceId} buildId={buildId} time={time} locked={editingLocked} placement="standard"
          command={async (route, change) => { setPlaying(false); return commands.mutate(route, change); }} />
      ) : null}
      title={state.document.title ?? schema.id}
      hostVersion={props.hostVersion}
      hostActions={hostActions}
      acknowledgeWelcome={props.acknowledgeWelcome} managedTutorial={props.managedTutorial} onStartQuickStart={props.onStartQuickStart} topbarActions={props.topbarActions}
      quickStartReady={monitor.phase==='normal'}
      onExportProject={features.projectFiles&&!props.managedTutorial?()=>void exportProject():undefined}
      onLaunchProject={features.projectFiles && props.onProjectAction ? (mode, _opener, projectType) => { void launchProject(mode, projectType ? { projectType } : undefined); } : undefined}
      onThemeChange={changeTheme}
      projectBusy={projectPacking||editingLocked||props.projectRecovery?.pending}
      locked={editingLocked}
      onCanvasSize={setCanvasSize}
      data-preview-build-id={displayed?.buildId}
      data-preview-revision={displayed?.revision}
      data-preview-time={displayed?.time}
      data-preview-current={
        !drafting &&
        !parameterDraft &&
        !curvePreview && !timingPreview &&
        !frameError &&
        !displayed?.draft &&
        !displayed?.nativeVideoPlaying &&
        !nativeVideoPlaying &&
        displayed?.buildId === buildId &&
        displayed?.generation === state.generation &&
        displayed?.revision === state.document.revision &&
        displayed?.time === time
          ? "true"
          : "false"
      }
      data-preview-error={frameError || undefined}
      data-document-revision={state.document.revision}
      data-build-id={buildId}
      saveStatus={<SaveIndicator detail={presentation.saveError} label={text(presentation.saveLabel)} phase={presentation.savePhase}
        tone={presentation.saveLabel==="已保存"?"ok":presentation.savePhase==="saving"||presentation.saveLabel==="未保存"?"busy":"warn"}/>}
      exportStatus={<>{projectPacking&&<ProjectExportStatus active/>}{features.export?<ExportStatus task={state.export} open={()=>setExportPanelOpen(true)}/>:undefined}</>}
      actions={
        <>
          {(typeof __MH_PERF__ !== "undefined" && __MH_PERF__) && <PerformancePanel locked={editingLocked} context={{projectType:'pro',buildId,revision:state.document.revision,...state.document.settings,instances:Object.keys(state.document.instances).length}} currentTime={()=>time} startPlayback={time=>{setTime(time??0);setPlaying(true);}}
            exportService={features.export&&props.exportPerformance?{request:project.request,task:state.export,recording:recordExportPerformance,setRecording:setRecordExportPerformance,openExport:()=>setExportPanelOpen(true)}:undefined}/>}
          {props.notice&&<span className="studio-product-notice" role="note" title={text(props.notice)}>{text(props.notice)}</span>}
          <WorkspaceActions
            exportHidden={!features.export}
            undo={!editingLocked&&!markerCreation&&state.undoHistory?.undo?()=>void undoRedo("undo"):undefined}
            redo={!editingLocked&&!markerCreation&&state.undoHistory?.redo?()=>void undoRedo("redo"):undefined}
            openExport={state.export?.locked||(!editingLocked&&!state.historyOperation&&state.sourceCurrent&&!state.documentConflict)?()=>setExportPanelOpen(true):undefined}/>
        </>
      }
      canvasToolbar={authorSurface("toolbar")}
      canvasOverlay={authorSurface("overlay")}
      canvasNotice={<MonitorStatus state={monitor} picture={state.document.settings} presentedGeneration={presentedGeneration}
        busy={props.projectRecovery?.pending||playbackView.starting} retry={retryMonitor} hideBall={openingCurtainActive}/>}
      stageNotice={<PlaybackNotice visible={playing&&slowPlayback&&monitor.phase==='normal'&&projectSnapshot.state?.uiPreferences?.previewPerformanceNoticeDismissed!==true}
        sequential={framePlayback} canMuteAudio={Boolean(audio)} saveDismissal={async()=>{
          await request('studio/preferences',{previewPerformanceNoticeDismissed:true});
          await project.refresh();
        }} onSaveError={cause=>setError(cause instanceof Error?cause.message:String(cause))}/>}

      canvas={(size, mode) => (
        <fieldset
          disabled={sessionLocked}
          style={{
            border: 0,
            padding: 0,
            margin: 0,
            width: "100%",
            height: "100%",
            minWidth: 0,
            pointerEvents: sessionLocked ? "none" : undefined,
          }}
        >
          <CanvasStage playing={playing} markerDraft={agentDraft?{anchor:markerAnchorFrom(agentDraft),color:agentDraft.color}:undefined} locked={sessionLocked} transforms={features.editing} selectionSuspended={timingSelectionSuspended} annotationTime={!displayed?.nativeVideoPlaying&&displayed?.buildId===buildId&&displayed.generation===state.generation&&displayed.revision===state.document.revision&&!displayed.draft?displayed.time:undefined}
            previewSettings={<PreviewSettingsMenu settings={previewSettings} change={changePreviewSettings} project={state.document.settings}
              sequential={framePlayback} changeSequential={changeFramePlayback} locked={sessionLocked} canMuteAudio={Boolean(audio)} showLoopPlayback />}
            onRevealInstance={id=>{void openPro({instanceId:id}).catch(cause=>setError(String(cause)));}}
            onDuplicateInstances={features.editing?ids=>operateInstances(ids,'duplicate'):undefined}
            onDeleteInstances={features.editing?ids=>operateInstances(ids,'remove'):undefined}
            editable={mode === "pro" && !sessionLocked && work.capabilities.canvasEditing}
            stageSize={size}
            onDraftChange={setDrafting}
            onReadonly={setCanvasRestriction}
            selectedInstances={studioView.selection.instances}
            onSelect={(instances) => {
              const ids=instances.filter(id=>id!==state.document.rootInstanceId);
              studioSession.dispatch({ type: "select", instances:ids });
              if(workspaceMode==='pro'&&ids.length===1&&!studioView.hiddenTimelineInstances.includes(ids[0]))setTimelineReveal({instanceId:ids[0],nearest:true,centerTime:false});
            }}
            onViewportChange={(operation) => {
              autoFit.current = false;
              studioSession.dispatch({ type: "viewport", operation });
            }}
            onFit={fitCanvas}
            viewport={studioView.viewport}
            document={state.document}
            schema={schema}
            time={time}
            buildId={buildId}
            pause={() => setPlaying(false)}
            reportError={setError}
            commit={async (edit) => {
              await commands.mutate("batch", {
                operations: edit.operations ?? [
                  {
                    type: "edit",
                    instanceId: edit.instanceId,
                    parameter: edit.parameter,
                    value: edit.value,
                    time: edit.time,
                  },
                ],
                expectedRevision: edit.expectedRevision,
                expectedBuildId: edit.expectedBuildId,
              });
              setError("");
            }}
          >
            {(document, draft) =>
              (
                previewMounted&&<work.Viewport key={`${editEpoch}:${updateAttempt}`}
                  preparing={()=>setDisplayed(undefined)}
                  drawingPixelRatio={previewSettings.resolution}
                  doubleBuffered={previewSettings.doubleBuffered}
                  draft={
                    draft || Boolean(parameterDraft) || Boolean(curvePreview) || Boolean(timingPreview)
                  }
                  generation={state.generation}
                  buildId={buildId}
                  frame={{
                    schema,
                    document: timingPreview ?? parameterPreview ?? curvePreview ?? document,
                    time,
                    resources,
                    frames,
                    nativeVideoPlaying: nativeVideoPlaying && !draft ? true : undefined,
                  }}
                  failed={(message) => {
                    if(!previewTelemetry.current.failed){previewTelemetry.current.failed=true;emitStudioTelemetry(studioScope.root.current,'preview.runtime_failed',{error_code:'preview_error',error_stage:'frame'});}
                    setPlaying(false);
                    if(!previewSettings.doubleBuffered)setDisplayed(undefined);
                    setFrameError(message);
                  }}
                  ready={(receipt) => {
                    if (Boolean(receipt.nativeVideoPlaying) !== Boolean(nativeVideoPlaying && !draft)) return;
                    if(!receipt.draft&&!previewTelemetry.current.ready){previewTelemetry.current.ready=true;emitStudioTelemetry(studioScope.root.current,'preview.ready',{duration_ms:Math.round(performance.now()-previewTelemetry.current.started)});}
                    if(previewTelemetry.current.failed){previewTelemetry.current.failed=false;emitStudioTelemetry(studioScope.root.current,'preview.recovery_completed');}
                    displayedAtRef.current = performance.now();
                    setError((current) =>
                      current === frameError ? "" : current,
                    );
                    setFrameError("");
                    setDisplayed((current) =>
                      current?.buildId === receipt.buildId &&
                      current.generation === receipt.generation &&
                      current.revision === receipt.revision &&
                      current.time === receipt.time &&
                      current.draft === receipt.draft &&
                      current.nativeVideoPlaying === receipt.nativeVideoPlaying
                        ? current
                        : receipt,
                    );
                  }}
                />
              )
            }
          </CanvasStage>
          {/* Picking a place and writing its note happen over the picture, as in Standard. */}
          <MarkerSketchEditorOverlay sketch={markerSketch} active={aiMarkerActive||proMarking||Boolean(markerSketch.editingMarker)} compositionSize={state.document.settings} viewport={studioView.viewport} locked={sessionLocked||Boolean(markerCreation)||markerSketch.exitRequest}/>
          {aiMarkerActive&&markerSketch.tool==='pick'&&!markerSketch.editingMarker&&<PointingGuide/>}
          {agentDraft?.x!==undefined&&<PendingPoint key={`${agentDraft.x}:${agentDraft.y}:${agentDraft.time}`} viewport={studioView.viewport}
            locked={sessionLocked||Boolean(markerCreation)} pending={agentDraft} types={markerData.types}
            onTypeChange={color=>{setCreationColor(color);setAgentDraft(draft=>draft&&{...draft,color});}}
            onCancelPending={()=>setAgentDraft(undefined)} submit={submitAgentNote}
            access={{assetUrl:reference=>project.content.assetUrl(reference),preview:assetPreview,captureFrame:captureMarkerFrame}}/>}
        </fieldset>
      )}
      camera={
        <CameraPanel
          document={state.document}
          schema={schema}
          time={time}
          epoch={editEpoch}
          locked={editingLocked}
          pause={() => setPlaying(false)}
          command={async (route, body) => {
            await commands.mutate(route, body);
          }}
          preview={(instanceId, parameter, value) =>
            setParameterDraft((current) =>
              value === undefined
                ? current?.instanceId === instanceId &&
                  current.parameter === parameter
                  ? null
                  : current
                : {
                    instanceId,
                    parameter,
                    value,
                    contextKey: parameterContextKey(
                      state.document,
                      schema,
                      editEpoch,
                      time,
                      instanceId,
                      parameter,
                    ),
                  },
            )
          }
        />
      }
      inspector={renderInspector("selection")}
      history={historyPanel}
      settings={<><GlobalSettingsPanel settings={state.document.settings} defaultSettings={schema.settings}
        contextKey={`${buildId}:${state.document.revision}`} locked={editingLocked} commit={settings}
        title={state.document.title ?? schema.id}
        rename={async title => { await commands.mutate("rename", { title, expectedRevision: state.document.revision, expectedBuildId: buildId }); }}
      />{renderInspector("root")}</>}
      compactTimeline={<PlaybackProgress state={studioView.playback} fps={state.document.settings.fps} locked={sessionLocked} renderMarkers={renderCompactMarkers}
        playback={operation=>guardPlayhead(operation,()=>studioSession.dispatch({type:'playback',operation}))}/>}
      transport={timelineOpen=>
        <TimelineSessionView session={studioSession}>{timelineView=><TimelineTransport monitor={hasAudio&&<AudioMonitor player={audioPlayer} muted={monitorMuted} onMutedChange={changeMonitorMuted}/>} markers={retimeInstances.size>0?presentation=>presentation!=='primary'&&<RetimeToolbar presentation={presentation} locked={editingLocked} hasRetimeTarget={Boolean(retimeTarget)}
          closeRetime={()=>{setTimingDraft(null);closeAllRetime();}}
          addSpeedPoint={()=>{if(retimeTarget){setPlaying(false);void commands.batch([{type:'time-remap/retime',instanceId:retimeTarget,operation:'add',time,timeSpace:'project'}],{expectedRevision:state.document.revision,expectedBuildId:buildId}).catch(cause=>setError(String(cause)));}}}/>:undefined}
          curveOpen={curveOpen}
          onCurveToggle={workspaceMode === "pro" && features.editing ? ()=>setCurveActivation(state=>({open:!state.open})) : undefined}
          canAddKeyframe={animationTargets.length > 0}
          onAddKeyframe={features.editing?()=>addKeysAt(time):undefined}
          state={studioView.playback}
          timeline={timelineView}
          timelineOpen={timelineOpen}
          fps={state.document.settings.fps}
          locked={sessionLocked}
          playbackMode={playbackMode}
          onPlaybackModeChange={changePlaybackMode}
          playback={(operation) => {
            if (operation.type !== "advance" && operation.type !== "configure")
              guardPlayhead(operation,()=>studioSession.dispatch({ type: "playback", operation }));
          }}
          operation={(operation) => {
            if (operation.type !== "configure")
              studioSession.dispatch({ type: "timeline", operation });
          }}
        />}</TimelineSessionView>
      }

      timeline={visible =>
        <div className="studio-timeline-mode" data-graph-mode={curveOpen}>
        <fieldset
          disabled={sessionLocked}
          style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
        >
          {renderTimeline(visible)}
        </fieldset>
        <Dialog open={keyEditorOpen&&studioView.selection.keys.length>0} onOpenChange={open=>{setKeyEditorOpen(open);if(!open)setCurveDraft(null);}}><DialogContent data-keyframe-interaction="" className="studio-keyframe-value-dialog"><DialogHeader><DialogTitle>{text("编辑时间与数值")}</DialogTitle><DialogDescription>{text("缓动预设请点击两个关键帧之间的曲线段。")}</DialogDescription></DialogHeader>{keyframeInspector}</DialogContent></Dialog>
        </div>
      }
      toolPanels={{
        components: <ComponentCatalog key={buildId} createText={async()=>{
          setPlaying(false);
          const start=Math.max(0,Math.min(time,state.document.settings.duration-1/state.document.settings.fps));
          const next=await commands.mutate('elements',{operation:'add',start,timeSpace:'project',name:text('文本'),initialProps:{text:text('文本')},expectedRevision:state.document.revision,expectedBuildId:buildId});
          const created=next.document.instances[next.document.rootInstanceId].elements?.at(-1)?.$instance;
          if(created)await openPro({instanceId:created,parameter:'text',focusText:true});
        }} readAssets={async()=> (await request<{items:import("../components/assets/types.js").AssetCatalogItem[]}>("assets/catalog")).items} document={state.document} schema={schema} locked={editingLocked} create={async(ownerId,parameter,preset,initialProps)=>{
          setPlaying(false);
          const previous=new Set((state.document.instances[ownerId].values[parameter] as InstanceReference[]).map(ref=>ref.$instance));
          const next=await commands.mutate("list",{ownerId,parameter,operation:"add",...(preset?{preset}:{}),...(initialProps?{initialProps}:{}),expectedRevision:state.document.revision,expectedBuildId:buildId});
          const created=(next.document.instances[ownerId].values[parameter] as InstanceReference[]).find(ref=>!previous.has(ref.$instance));
          if(created)await openPro({instanceId:created.$instance});
        }}/>,
        assets: features.assets && (
          <AssetCenter
            playbackRunning={playing} pausePlayback={()=>setPlaying(false)} audition={async reference=>{await resources.prepare([reference]);return resources.audio(reference,0);}}
            revision={state.document.revision}
            buildId={buildId}
            locked={editingLocked}
            read={request}
            command={async (route, body) => commands.mutate(route, body)}
            deviceCommand={(route, body) => request(route, body)}
            devicePreview={deviceAssetPreview}
            preview={assetPreview}
            addSound={async item=>{
              const selected=studioView.selection.instances[0];
              const ownerId=!selected||selected===state.document.cameraInstanceId?state.document.rootInstanceId:schema.components[state.document.instances[selected].componentId].audio?compositionInstanceOwners(state.document,schema).get(selected)??state.document.rootInstanceId:selected;
              const info=await assetPreview(item.reference.$asset,new AbortController().signal),previous=new Set(Object.keys(state.document.instances));
              if(item.reference.kind==='video'&&!info.streams?.length)throw new Error(text('这个视频没有音轨'));
              const next=await commands.mutate('audio',{operation:'add',ownerId,asset:item.reference,name:item.label,duration:info.duration??state.document.settings.duration});
              const created=Object.keys(next.document.instances).find(id=>!previous.has(id));if(created)await openPro({instanceId:created});
            }}
            selectInstance={(id) =>
              void openPro({instanceId:id}).catch(cause=>setError(String(cause)))
            }
          />
        ),
        effects: (() => {
          const id = studioView.selection.instances.length > 1 ? undefined : studioView.selection.instances[0] ?? state.document.rootInstanceId;
          const instance = id ? state.document.instances[id] : undefined;
          const fields = instance ? Object.entries(presentationSchema.components[instance.componentId].parameters).filter(([, field]) => field.kind === "effects") : [];
          const selected = fields.length === 1 ? fields[0][0] : effectTarget && effectTarget.instanceId === id && effectTarget.buildId === buildId && fields.some(([name]) => name === effectTarget.parameter) ? effectTarget.parameter : undefined;
          return <div className="studio-effects-panel">
            <h2>{text("效果库")}</h2>
            <p className="studio-field-description">{text("为图层添加效果")}</p>
            <p className="studio-field-description">{text("拖到图层，双击应用于选中图层")}</p>
            {fields.length > 1 && <Select value={selected ?? ""} disabled={editingLocked || catalogPending} onValueChange={parameter => setEffectTarget({instanceId:id!,parameter,buildId})}>
              <SelectTrigger data-telemetry-id="studio.composition-studio.selecttrigger.001" aria-label={text("目标效果栈")}><SelectValue placeholder={text("请选择效果栈")}/></SelectTrigger>
              <SelectContent>{fields.map(([name, field]) => <SelectItem data-telemetry-id="studio.composition-studio.selectitem.001" key={name} value={name}>{field.label}</SelectItem>)}</SelectContent>
            </Select>}
            <EffectCatalog dropEffect={dropEffect} label="可用" locked={editingLocked || catalogPending}
              version={{expectedRevision:state.document.revision,expectedBuildId:buildId}} onDragStart={()=>setPlaying(false)}
              add={id && selected ? type => {
                if (editingLocked || catalogGate.current) return;
                catalogGate.current = true; setCatalogPending(true); setPlaying(false); setCurveDraft(null);
                void commands.mutate("effects", {instanceId:id,parameter:selected,time,operation:"add",effect:{type},expectedRevision:state.document.revision,expectedBuildId:buildId})
                  .then(()=>setError(""),cause=>setError(cause instanceof Error ? cause.message : String(cause)))
                  .finally(()=>{catalogGate.current=false;setCatalogPending(false);});
              } : undefined}/>
            {!fields.length && <ReadonlyNotice reason="当前元素未开放效果编辑。可将效果拖到其他已开放效果的时间线图层。" prompt="为这个元素开放可编辑效果栈。" />}
          </div>;
        })(),
        layers: (
          <LayerTree time={time}
            thumbnail={(id) => <LayerThumbnail instanceId={id}/>}
            hiddenTimelineInstances={studioView.hiddenTimelineInstances}
            onTimelineDisplay={(instanceId, visible) =>
              studioSession.dispatch({
                type: "layer-display",
                instanceId,
                visible,
              })
            }
            document={state.document}
            schema={schema}
            selected={studioView.selection.instances}
            select={(instances) => {
              setCanvasRestriction(null);
              studioSession.dispatch({ type: "select", instances:instances.filter(id=>id!==state.document.rootInstanceId) });
            }}
            locked={editingLocked}
            commit={async (operations) => {
              await commitLayerOperations(operations);
            }}
          />
        ),
      }}
      notices={error&&error!==frameError?<WorkspaceErrorNotice message={error} onDismiss={()=>setError('')}/>:undefined}
      overlays={<>
        {agentDraft?.timelineAnchor&&<PendingTimelineNote key={`${agentDraft.time}:${agentDraft.number}`} pending={agentDraft} locked={editingLocked} types={markerData.types}
          onTypeChange={color=>{setCreationColor(color);setAgentDraft(draft=>draft&&{...draft,color});}} onCancelPending={()=>setAgentDraft(undefined)} submit={submitAgentNote}
          access={{assetUrl:reference=>project.content.assetUrl(reference),preview:assetPreview,captureFrame:captureMarkerFrame}}/>}
        {quick&&quickMarker&&<MarkerQuickEdit key={quick.n} marker={quickMarker} anchor={quick} types={markerData.types} revision={state.document.revision} locked={editingLocked}
          command={async(route,body)=>{setPlaying(false);return commands.mutate(route,body);}} access={{assetUrl:reference=>project.content.assetUrl(reference),preview:assetPreview,captureFrame:captureMarkerFrame}} close={()=>setQuick(current=>current?.n===quick.n?undefined:current)}/>}
        {exportTask&&<ExportPanel fileName={state.document.title??schema.id} open={exportPanelOpen} setOpen={setExportPanelOpen} presentExport={props.presentExport}
          configuration={{format:'mp4',settings:state.document.settings,time,capabilities:props.exportCapabilities,
            actions:props.exportActions?context=>props.exportActions!({...context,hasPendingEdits:Boolean(hasDraft.current || projectSnapshot.save.pending > 0 || ['saving','error','conflict'].includes(projectSnapshot.save.phase)),observe:action=>context.observe(async()=>{
              setPlaying(false);
              await action();
            }),run:action=>context.run(async options=>{
              setPlaying(false);
              await transport.flush();
              if(hasDraft.current)throw new Error('请先确认或取消当前编辑，再导出。');
              await action(options);
            })}):undefined,
            preview:work.capabilities.exportPreview?{runtime:work,buildId,generation:state.generation,frame:{schema,document:state.document,resources}}:undefined,
            plan:exportTask.plan,
            renderPreview:exportTask.preview,
            start:startExport}}
          result={{
            dismissal:props.exportDismissal,
            task:state.export,status:exportTask.status,cancel:id=>void cancelExport(id),artifactUrl:id=>project.content.exportArtifactUrl(id)}}/>}
      </>}
    />
    {markerEditor&&(markerEditor.view==='settings'||markerEditor.pinned===false)&&<TimeMarkerEditor key={markerEditor.id??markerEditor.view??'manager'} target={markerEditor} selectedMarkerIds={studioView.selection.markers.map(marker=>marker.id)} creation={markerCreation} onAddProjectMarker={async at=>beginDraft({time:at})} navigate={setMarkerEditor} creationColor={creationColor} onCreationColorChange={setCreationColor} assetUrl={reference=>project.content.assetUrl(reference)} captureFrame={captureMarkerFrame} resources={resources} close={closeMarkerEditor} document={state.document} schema={schema} composition={composition} time={time} locked={editingLocked} preview={assetPreview} select={selectMarker} onCreated={openCreatedMarker} onPin={pinMarker} onKeep={keepMarker} onLeave={leaveMarker} registerSave={registerMarkerSave} command={async(route,body)=>{setPlaying(false);return commands.mutate(route,body);}}/>}
    </LayerSnapshots></ParameterKeyframeNavigationProvider></MarkerRangeProvider></AiMarkerProvider></ProWorkflowProvider></WorkSceneProvider>
  );
}
function isStartupConnectionFailure(cause: unknown, snapshotConnection: string): boolean {
  if (snapshotConnection === 'disconnected') return true;
  if (cause instanceof TypeError) return true;
  if (cause instanceof StudioRequestError) {
    return cause.status === 410 || cause.status === 502 || cause.status === 503 || cause.status === 504
      || cause.errorCode === 'SESSION_UNAVAILABLE'
      || cause.errorCode === 'studio_local_network_denied'
      || cause.errorCode === 'PROJECT_REOPEN_BLOCKED';
  }
  return false;
}
function readLocalHomeUrl(): string | undefined {
  if (typeof document === 'undefined' || typeof location === 'undefined') return undefined;
  const value = document.querySelector<HTMLMetaElement>('meta[name="mh-studio-home"]')?.content;
  if (!value) return undefined;
  try {
    const target = new URL(value, location.href);
    return target.origin === location.origin ? target.href : undefined;
  } catch {
    return undefined;
  }
}
function StudioStartupView({
  failure,
  disconnected,
  busy,
  retry,
}: {
  failure?: ProjectFailure;
  disconnected: boolean;
  busy: boolean;
  retry(): Promise<void> | void;
}) {
  const { text } = useStudioI18n();
  const state = monitorState(
    failure
      ? (disconnected ? { hasFrame: false, connection: failure } : { hasFrame: false, startupError: failure.error })
      : { hasFrame: false },
  );
  const failed = state.phase === 'error';
  const homeUrl = failed && !disconnected ? readLocalHomeUrl() : undefined;
  return (
    <StudioChrome
      className="studio-project-startup"
      data-studio-shell=""
      data-startup-state={failed ? 'error' : 'loading'}
      style={{ position: 'relative', width: '100%', height: '100%' }}
    >
      {failed ? (
        <section className="studio-startup-card" data-mh-ui-corners="accent" data-mh-ui-corner-surface="" data-active="">
          <header className="studio-startup-header">
            <div className="studio-startup-brand" aria-label="MotionHarness">
              <StudioMark className="studio-startup-mark" />
              <StudioWordmark className="studio-startup-wordmark" />
            </div>
            <span className="studio-startup-status" data-tone="error">
              <span className="studio-startup-dot" aria-hidden="true" />
              {text(disconnected ? '连接已断开' : '启动受阻')}
            </span>
          </header>
          <MonitorStatus state={state} busy={busy} retry={retry} hideBall />
          {homeUrl && (
            <footer className="studio-startup-footer">
              <a className="studio-startup-home" href={homeUrl}>{text('返回 Studio 首页')}</a>
            </footer>
          )}
        </section>
      ) : null}
    </StudioChrome>
  );
}
/** Embeddable Studio. The caller owns project lifetime and the containing React root. */
export const Studio = forwardRef<StudioHandle, StudioProps>(function Studio(props, ref) {
  const { project } = props;
  const root = useRef<HTMLDivElement>(null);
  const [attempt, retry] = useState(0);
  const [loaded, setLoaded] = useState<{ project: ProjectSession; state: State; runtime: ViewRuntime; key: string }>();
  const [failure, setFailure] = useState<{ cause: ProjectFailure; disconnected: boolean }>();
  const [localLocale, setLocalLocale] = useState<Locale>(() => getLocale());
  const [curtainDone, setCurtainDone] = useState(false);
  const [stageOpening, setStageOpening] = useState<{ phase: NetworkBallPhase; firstFrame: boolean }>({ phase: 'loading', firstFrame: false });
  const handleOpeningState = useCallback((next: { phase: NetworkBallPhase; firstFrame: boolean }) => {
    setStageOpening(prev => prev.phase === next.phase && prev.firstFrame === next.firstFrame ? prev : next);
  }, []);
  useEffect(() => {
    setCurtainDone(false);
    setStageOpening({ phase: 'loading', firstFrame: false });
  }, [project]);
  const projectStore = useMemo(
    () => ({ subscribe: (listener: () => void) => project.subscribe(listener), read: () => project.getSnapshot() }),
    [project],
  );
  const projectSnapshot = useSyncExternalStore(projectStore.subscribe, projectStore.read, projectStore.read);
  const previousConnection = useRef(projectSnapshot.connection);
  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    let runtime: ViewRuntime | undefined;
    setFailure(undefined);
    const release = async () => {
      if (!runtime) return;
      const current = runtime; runtime = undefined;
      disposeAudioWaveforms(current.resources);
      await current.frames.dispose().finally(() => { current.resources.dispose(); current.build.dispose(); });
    };
    void (async () => {
      try {
        const state = await project.refresh();
        if (disposed) return;
        const build = await project.content.loadBuild(state, { document: root.current!.ownerDocument, signal: controller.signal });
        if (disposed) { build.dispose(); return; }
        const resources = createCompositionResources(reference => project.content.assetUrl(reference));
        runtime = { build, resources, frames: createCompositionFrameScope(), controller };
        await resources.prepare(compositionAssetReferences(state.document, state.schema, state.sourceAssets), state.schema.fonts);
        if (disposed) { await release(); return; }
        build.activate();
        setLoaded({ project, state, runtime, key: randomUuid() });
      } catch (cause) {
        await release();
        if (!disposed) {
          setFailure({
            cause: projectFailure(cause),
            disconnected: isStartupConnectionFailure(cause, project.getSnapshot().connection),
          });
        }
      }
    })();
    return () => { disposed = true; controller.abort(); void release().catch(() => {}); };
  }, [project, attempt]);
  const active = loaded?.project === project && !loaded.runtime.controller.signal.aborted ? loaded : undefined;
  useEffect(() => {
    const previous = previousConnection.current;
    previousConnection.current = projectSnapshot.connection;
    if (!active && failure?.disconnected && previous === 'disconnected' && projectSnapshot.connection === 'connected') {
      retry(value => value + 1);
    }
  }, [active, failure?.disconnected, projectSnapshot.connection]);
  const startupDisconnected = Boolean(failure?.disconnected || (failure && projectSnapshot.connection === 'disconnected'));
  const startupFailure = startupDisconnected && props.projectRecovery?.error ? props.projectRecovery : failure?.cause;
  const retryStartup = async () => {
    if (props.projectRecovery?.reopen && startupDisconnected) {
      await props.projectRecovery.reopen();
    }
    retry(value => value + 1);
  };
  const resolvedFeatures = studioFeatures(props.features);
  const curtainPhase: NetworkBallPhase = active ? stageOpening.phase : (startupFailure ? 'error' : 'loading');
  const curtainFirstFrame = Boolean(active && stageOpening.firstFrame);
  const curtainOpening = Boolean(active && attempt === 0 && props.openingAnimation !== false && !props.managedTutorial && resolvedFeatures.agent);
  return <div ref={root} data-mh-studio="" lang={props.locale ?? localLocale} className={props.className} style={{ position: 'relative', width: '100%', height: '100%', minWidth: 0, minHeight: 0, ...props.style }}>
    <StudioScopeProvider root={root}>
      <StudioI18nProvider locale={props.locale ?? localLocale} onLocaleChange={value => { if (props.locale === undefined) setLocalLocale(value); props.onLocaleChange?.(value); }}>
        <StudioThemeProvider theme={props.theme} onThemeChange={props.onThemeChange} persist={false}>
          <StudioFeaturesProvider value={resolvedFeatures}>
          {active ? <StudioView key={active.key} initial={active.state} work={active.runtime.build.runtime} schema={active.state.schema} buildId={active.state.buildId}
            resources={active.runtime.resources} frames={active.runtime.frames} runtime={active.runtime} project={project} transport={project.transport} props={props} studioRef={ref}
            openingCurtainActive={!curtainDone} onOpeningState={handleOpeningState} />
            : <StudioStartupView failure={startupFailure} disconnected={startupDisconnected} busy={Boolean(props.projectRecovery?.pending)} retry={retryStartup} />}
          {!curtainDone && <OpeningCurtain phase={curtainPhase} opening={curtainOpening} firstFrame={curtainFirstFrame}
            canComplete={Boolean(active)} onDone={() => setCurtainDone(true)} />}
          </StudioFeaturesProvider>
        </StudioThemeProvider>
      </StudioI18nProvider>
    </StudioScopeProvider>
  </div>;
});
