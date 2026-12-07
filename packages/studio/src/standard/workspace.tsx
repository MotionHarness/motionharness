import type {ProjectFailure} from '../studio/transport.js';
import type {ProjectRecoveryState} from '../studio/project-recovery.js';
import {ProWorkflowProvider} from '../components/workspace/pro-workflow-feature.js';
import {proRequestIds} from '../components/workspace/pro-workflow-context.js';
import {AgentInput,CanvasMarkers,MarkerSketchEditorOverlay,PendingPoint,PointingGuide,ProSplitEditor} from '../components/markers/deferred.js';
import {createRoot} from 'react-dom/client';
import {flushSync,createPortal} from 'react-dom';
import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore,useMemo,memo} from 'react';
import {holdSketchFrame,sketchHoldsPlayhead} from '../studio/useMarkerSketch.js';
import type {ReactNode} from 'react';
import {WorkspaceActions,SaveIndicator} from '../components/workspace/WorkspaceActions.js';
import {MonitorStatus} from '../components/canvas/MonitorStatus.js';
import {OpeningCurtain} from '../components/moments/OpeningCurtain.js';
import {lazyFeature} from '../studio/lazy-feature.js';
declare const __MH_PERF__:boolean;
import {monitorState,type MonitorState} from '../studio/monitor-state.js';
import {WorkspaceErrorNotice} from '../components/workspace/WorkspaceErrorNotice.js';
import {PlaybackNotice} from '../components/workspace/PlaybackNotice.js';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {applyHostLocale,getLocale,initializeBrowserI18n,setLocale,subscribeLocale,t,type Locale} from '@motionharness/core/i18n';
import type {StandardState} from '@motionharness/core/standard-viewport';
import {StudioI18nProvider,useStudioI18n} from '../lib/i18n.js';
import {StudioThemeProvider,StudioChrome} from '../lib/theme.js';
import {StudioScopeProvider} from '../studio/scope.js';
import {createDiscardInputConfirmation,DiscardInputDialog} from '../studio/discard-input-confirmation.js';
import {WorkspaceShell} from '../components/workspace/WorkspaceShell.js';
import {readWorkspaceLayout,writeWorkspaceLayout} from '../studio/workspace-layout-storage.js';
import {ProjectHistoryPanel} from '../components/history/ProjectHistoryPanel.js';
import {ProjectNamePanel} from '../components/history/ProjectNamePanel.js';
import type {ProjectLaunchMode} from '../components/history/ProjectLaunchDialog.js';
import {TimelineTransport} from '../components/timeline/TimelineTransport.js';
import {PlaybackProgress} from '../components/timeline/PlaybackProgress.js';
import {createTimelineController,type TimelineOperation} from '../studio/timeline.js';
import {timelineKeyZoom} from '../studio/useTimelineNavigation.js';
import type {ViewportState} from '../studio/viewport.js';
import {usePreviewPlayback} from '../studio/usePreviewPlayback.js';
import type {createPlaybackController} from '../studio/playback.js';
import type {DisplayedFrame} from '../studio/CompositionPreview.js';
import type {PlaybackOperation} from '../studio/playback.js';
import {SceneTimeline,SceneMarkerLane} from './scene-timeline.js';
import {TimelineView,type TimelineViewSource} from '../studio/TimelineView.js';
import {useStudioShortcuts} from '../studio/useStudioShortcuts.js';
import {applyHostShortcuts} from '../studio/shortcut-bindings.js';
import {useStandardAudioEditor,type StandardAudioEditor} from './useAudioEditor.js';
import {StandardAudioControls} from './AudioControls.js';
import {useStandardTimelineAudio,type StandardTimelineAudio} from './useTimelineAudio.js';
import {createStandardAudioLayout} from './audio-layout.js';
import {placeAudioClip} from '../studio/audio-timeline-layout.js';
import {useStandardAudioLayout} from './useAudioLayout.js';
import {standardAudioRange} from './audio-timeline.js';
import {PointerMenu} from '../components/common/PointerMenu.js';
import {DropdownMenuItem,DropdownMenuSeparator} from '@motionharness/ui/dropdown-menu';
import {AiMarkerProvider} from '../studio/ai-markers.js';
import {useStandardDialogs,type StandardStudioUrls} from './dialogs.js';
import type {StandardWorkRuntime} from './runtime.js';
import {AudioMonitor} from '../components/timeline/AudioMonitor.js';
import {timecode} from '../lib/timecode.js';
import {MarkerCard} from '../components/markers/MarkerCard.js';
import {ViewportControls} from '../components/canvas/ViewportControls.js';
import {PreviewSettingsMenu} from '../components/canvas/PreviewSettingsMenu.js';
import {previewFramesPerSecond,type PreviewPlaybackMode,type PreviewSettings} from '../studio/preview-settings.js';
import {Annot} from '../components/common/Annot.js';
import {CanvasDrawing} from '../components/common/Constructs.js';
import {ExportStatus} from '../components/workspace/ExportStatus.js';
import {ProjectExportStatus} from '../components/workspace/ProjectExportStatus.js';
import type {StudioRequest,StudioSaveState} from '../studio/transport.js';
import type {createExportTask} from '../studio/export-task.js';
import type {createCompositionAudioPlayer,createStandardAudio} from '@motionharness/core/standard-audio';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import type {MarkerAnchor} from '@motionharness/sdk';
import {MarkerRegion} from '../components/markers/MarkerRegion.js';
import {markerAnchorFrom} from '../studio/canvas-marker-picker.js';
import {MarkerRangeProvider} from '../studio/marker-range.js';
import {editStandardMarkers,listStandardMarkerData} from '@motionharness/core/composition-markers';
import {saveProjectFile} from '../studio/project-download.js';
import {TelemetryControls} from '../studio/TelemetryControls.js';
import type {StudioTelemetryController} from '../studio/telemetry-controller.js';
import {StudioFeaturesProvider,markersEnabled,type StudioFeatures} from '../studio/studio-features.js';
import type {StudioTopbarActions} from '../components/workspace/WorkspaceTopbar.js';

const PerformancePanel = lazyFeature(async () => (await import('../components/performance/PerformancePanel.js')).PerformancePanel);
const NotesPanel = lazyFeature(async () => (await import('../components/notes/NotesPanel.js')).NotesPanel);
const ProjectSavePanel = lazyFeature(async () => (await import('../components/history/ProjectSavePanel.js')).ProjectSavePanel);
const ProjectLaunchDialog = lazyFeature(async () => (await import('../components/history/ProjectLaunchDialog.js')).ProjectLaunchDialog);

export interface StandardWorkspaceView {
  state:StandardState; locked:boolean; disconnected:boolean; previewError:string; operationError:string; save:StudioSaveState; zoom:number; hand:boolean;
  recovery?:ProjectRecoveryState;
  connectionError?:ProjectFailure;
  player:ReturnType<typeof createCompositionAudioPlayer>; monitorMuted:boolean; pointMode:boolean; proMode:boolean;
  previewSettings:PreviewSettings;
  playbackMode:PreviewPlaybackMode;
}
interface Actions {
  request:StudioRequest;
  /** Local installation telemetry settings; absent in embedding products. */
  telemetry?:StudioTelemetryController;
  runtime:StandardWorkRuntime;
  urls:StandardStudioUrls;
  /** Host features outside the template's code (see `studioFeatures`). */
  features:StudioFeatures;
  opening?:boolean;
  hostActions?:ReactNode;
  acknowledgeWelcome?():Promise<void>;
  managedTutorial?:boolean;
  onStartQuickStart?():void;
  topbarActions?:StudioTopbarActions;
  notice?:string;
  publishProject?():Promise<void>;
  track?(work:Promise<void>):Promise<void>;
  flushWrites():Promise<void>;
  command(path:string,body:Record<string,unknown>):Promise<StandardState>;
  exports?:ReturnType<typeof createExportTask<StandardState>>;
  loadAudio():Promise<ReturnType<typeof createStandardAudio>|undefined>;
  audioTracks():Promise<readonly StandardAudioTrack[]>;
  rename(title:string):Promise<void>;
  undoRedo(operation:'undo'|'redo'):Promise<void>;
  checkpoint(label:string):Promise<void>;
  restore(id:string):Promise<void>;
  seekHistory(id:string):Promise<void>;
  preferences(value:Record<string,unknown>):Promise<void>;
  launch(value:{operation:ProjectLaunchMode;directory:string;packagePath?:string;projectType?:'standard'|'pro'}):Promise<{url:string;directory:string}>;
  downloadProject():Promise<Blob>; exportVideo():void; addMarker():void; reopen():Promise<void>;
  setZoom(value:number):void; fit():void; hand():void; fail(error:unknown):void;
  monitorMute(value:boolean):void;
  previewSettings(value:PreviewSettings):void;
  playbackMode(value:PreviewPlaybackMode):void;
  playback(operation:PlaybackOperation):void; pointMarker(active:boolean):void;
  proMarker(active:boolean):void;
  annotate(x:number,y:number):void;
}
interface Nodes {area:HTMLElement}
// Keep the frame renderer and its DOM mounted through chrome updates, dock
// resizing and language changes. React only owns the surrounding UI.
const Slot=memo(function Slot({node,className}:{node:HTMLElement;className?:string}) {
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{const parent=ref.current!;parent.append(node);return()=>node.remove();},[node]);
  return <div ref={ref} className={className}/>;
});

export function mountStandardWorkspace(container:HTMLElement,nodes:Nodes,initial:StandardWorkspaceView,actions:Actions,runtime:{playback:ReturnType<typeof createPlaybackController>;displayed:{current:DisplayedFrame|undefined};displayedAt:{current:number}}) {
  initializeBrowserI18n();
  const audioLayout=createStandardAudioLayout(layout=>actions.request('studio/audio-layout',layout));
  let current=initial;
  const listeners=new Set<()=>void>();
  const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
  const read=()=>current;
  let clock={time:0,playing:false,starting:false};const clockListeners=new Set<()=>void>();
  const readClock=()=>clock;const subscribeClock=(listener:()=>void)=>{clockListeners.add(listener);return()=>{clockListeners.delete(listener);};};
  const timeline=createTimelineController({...initial.state.document.settings,width:1});
  const timelineOperation=(operation:TimelineOperation)=>{
    if(current.locked&&operation.type!=='resize'&&operation.type!=='configure')return;
    const previous=timeline.read().view;
    const fitted=Math.abs(previous.pixelsPerSecond*previous.duration-previous.width)<1e-7;
    const next=timeline.dispatch(operation).view;
    if(operation.type==='resize'&&fitted)timeline.dispatch({type:'fit'});
    if(operation.type==='seek'||operation.type==='step')actions.playback({type:'seek',time:next.time});
  };
  const timelineSource:TimelineViewSource={
    read:()=>timeline.read().view,isPlaying:()=>clock.playing&&!current.locked,dispatch:timelineOperation,
    subscribe(listener){const offTimeline=timeline.subscribe(listener),offClock=subscribeClock(listener);return()=>{offTimeline();offClock();};},
  };
  let canvas:{document:StandardState['document'];generation?:string;time:number;viewport:ViewportState}|undefined;
  const canvasListeners=new Set<()=>void>();
  const readCanvas=()=>canvas,subscribeCanvas=(listener:()=>void)=>{canvasListeners.add(listener);return()=>{canvasListeners.delete(listener);};};
  let pointSelection:MarkerAnchor|undefined;const pointListeners=new Set<()=>void>();
  const readPoint=()=>pointSelection,subscribePoint=(listener:()=>void)=>{pointListeners.add(listener);return()=>{pointListeners.delete(listener);};};
  const discardInput=createDiscardInputConfirmation();
  const root=createRoot(container);
  let interactions:ReturnType<typeof useStandardDialogs>|undefined;
  let audioSaving=false;
  const changeTheme=(theme:'dark'|'light')=>actions.preferences({theme}).catch(actions.fail);
  // The language is the person's; a host keeps it with the theme, a browser-only Studio in this browser.
  const changeLocale=(locale:Locale)=>{setLocale(locale);actions.preferences({locale}).catch(actions.fail);};
  function Application() {
    const view=useSyncExternalStore(subscribe,read,read);
    const locale=useSyncExternalStore(subscribeLocale,getLocale,getLocale);
    const scope=useRef<HTMLElement|null>(container);
    const hostLocale=view.state.uiPreferences?.locale;
    useEffect(()=>{applyHostLocale(hostLocale);},[hostLocale]);
    const hostShortcuts=JSON.stringify(view.state.uiPreferences?.shortcuts??null);
    useEffect(()=>{
      const saved=view.state.uiPreferences?.shortcuts;
      if(saved!==undefined)applyHostShortcuts(saved,next=>{void actions.preferences({shortcuts:next}).catch(actions.fail);});
    },[hostShortcuts]);
    return <StudioScopeProvider root={scope}><StudioI18nProvider locale={locale} onLocaleChange={changeLocale}>
      <StudioThemeProvider persist={false} theme={view.state.uiPreferences?.theme} onThemeChange={changeTheme}><StudioFeaturesProvider value={actions.features}><Workspace view={view}/></StudioFeaturesProvider><DiscardInputDialog confirmation={discardInput}/></StudioThemeProvider>
    </StudioI18nProvider></StudioScopeProvider>;
  }
  function TimeLabel(){const value=useSyncExternalStore(subscribeClock,readClock,readClock);return <>{timecode(value.time)}</>;}
  function MonitorFeedback({view:{state,previewError,disconnected,recovery},status,presentedGeneration,hideBall}:{
    view:StandardWorkspaceView;status:MonitorState;presentedGeneration?:string;hideBall?:boolean;
  }){
    const starting=useSyncExternalStore(runtime.playback.subscribe,()=>runtime.playback.read().view.starting);
    return <MonitorStatus state={status} picture={state.document.settings} presentedGeneration={status.phase==='normal'?presentedGeneration:undefined} busy={recovery?.pending||starting} hideBall={hideBall}
      retry={disconnected?actions.reopen:()=>actions.playback(runtime.playback.read().view.error&&!state.error&&!previewError?{type:'play'}:{type:'seek',time:readClock().time})}/>;
  }
  function Workspace({view}: {view:StandardWorkspaceView}) {
    const {state,locked,disconnected,recovery,connectionError}=view,{text,locale}=useStudioI18n();
    const [curtainDone,setCurtainDone]=useState(false);
    // Authoring edits; markers keep `locked`, so a read-only Studio keeps comments.
    const editingLocked=locked||!actions.features.editing,markersOn=markersEnabled(actions.features);
    const generation=useSyncExternalStore(subscribeCanvas,()=>readCanvas()?.generation);
    const presentedGeneration=generation===state.generation?generation:undefined;
    const playbackError=useSyncExternalStore(runtime.playback.subscribe,()=>runtime.playback.read().view.error);
    const monitor=monitorState({
      hasFrame:!!presentedGeneration,preparing:Boolean(state.preparing||!state.sourceCurrent||state.historyOperation?.kind==='restore'),
      connection:disconnected?(recovery?.error?recovery:connectionError??{}):undefined,
      sourceError:state.error,previewError:view.previewError||playbackError,showingPrevious:Boolean(generation&&generation!==state.generation),
    });
    // The transport may retain a play intent while reconnecting. The playback
    // effect follows the actual controller and shares Pro's local preferences.
    const playing=useSyncExternalStore(runtime.playback.subscribe,()=>runtime.playback.read().view.playing);
    const audioKey=JSON.stringify(state.document.audio);
    const playbackAudio=useMemo(()=>view.monitorMuted||!state.document.audio.length?undefined:actions.loadAudio,[view.monitorMuted,state.generation,audioKey]);
    const {sequential,changeSequential,slow}=usePreviewPlayback({playing,playback:runtime.playback,audio:playbackAudio,audioPlayer:view.player,
      fps:previewFramesPerSecond(state.document.settings.fps,view.previewSettings.frameRate),
      buildId:state.buildId,generation:state.generation,revision:state.document.revision,
      displayed:runtime.displayed,displayedAt:runtime.displayedAt,once:true,
      mode:view.playbackMode,onModeChange:actions.playbackMode});
    const audio=useStandardTimelineAudio(actions.audioTracks,state.generation,audioKey);
    useStandardAudioLayout(audioLayout,state,audio);
    const audioEditor=useStandardAudioEditor({state,locked:editingLocked,
      editAudio:async(index,patch,expectedRevision)=>{
        if(!audioLayout.read().busy){
          const tracks=state.document.audio as readonly StandardAudioTrack[],next=tracks.map((track,i)=>i===index?{...track,...patch}:track);
          const duration=audio.durations.get(index),current=audioLayout.read();
          const placed=duration===undefined?current:placeAudioClip(current.clips,index,standardAudioRange(next[index],duration,state.document.settings.duration),current.clips.find(clip=>clip.index===index)?.lane??0);
          audioLayout.stage(next,placed);
        }
        try{const result=await actions.command('audio/config',{index,patch,expectedRevision});audioLayout.settle(true);return result;}
        catch(error){audioLayout.settle(false);throw error;}
      },
      deleteAudio:async(index,expectedRevision)=>{
        const before=audioLayout.read(),result=await actions.command('audio/config',{operation:'delete',index,expectedRevision});
        audioLayout.stage(result.document.audio,before);audioLayout.settle(true);return result;
      },
      cancelDelete:async(id,expectedRevision)=>{
        const before=audioLayout.read(),result=await actions.command('markers',{operation:'remove',ids:[id],expectedRevision});
        audioLayout.stage(result.document.audio,before);audioLayout.settle(true);return result;
      },
    });
    useLayoutEffect(()=>{audioSaving=audioEditor.saving;},[audioEditor.saving]);
    const [launch,setLaunch]=useState<{mode:ProjectLaunchMode;type:'standard'|'pro';opener:HTMLElement|null}|null>(null);
    const [canvasMenu,setCanvasMenu]=useState<{x:number;y:number}>();
    const [recordExportPerformance,setRecordExportPerformance]=useState(false);
    const diagnostic=typeof __MH_PERF__!=='undefined'&&__MH_PERF__;
    const exports=actions.exports;
    const dialogActions=diagnostic&&exports?{...actions,exports:{...exports,start:(options:Parameters<typeof exports.start>[0],extra?:Record<string,unknown>)=>exports.start(options,{...extra,recordPerformance:recordExportPerformance})}}:actions;
    const {features}=actions;
    const dialogs=useStandardDialogs({state,locked,active:view.pointMode,proMode:view.proMode,actions:dialogActions,getTime:()=>readClock().time,runtime:actions.runtime,urls:actions.urls,features});
    // Any other move of the playhead (marker jumps, panels, the host) pulls an unsaved sketch's frame back and asks.
    const sketchRef=useRef(dialogs.sketch);sketchRef.current=dialogs.sketch;
    useEffect(()=>holdSketchFrame({subscribe:subscribeClock,time:()=>readClock().time,seek:time=>{actions.playback({type:'pause'});actions.playback({type:'seek',time});}},{
      heldFrame:()=>sketchRef.current.heldFrame(),
      requestExit:proceed=>sketchRef.current.requestExit(proceed),
      reset:()=>sketchRef.current.reset(sketchRef.current.editingMarker?'pick':sketchRef.current.tool),
    }),[]);
    useLayoutEffect(()=>{interactions=dialogs;return()=>{interactions=undefined;};});
    const invoke=(work:()=>Promise<void>)=>void work().catch(actions.fail);
    useStudioShortcuts({locked,
      toggle:()=>{const operation={type:clock.playing||clock.starting?'pause' as const:'play' as const};
        if(!sketchHoldsPlayhead(operation,dialogs.sketch.dirty,dialogs.sketch.startedAt)){actions.playback(operation);return;}
        void dialogs.sketch.requestExit(()=>{dialogs.sketch.reset(dialogs.sketch.editingMarker?'pick':dialogs.sketch.tool);actions.playback(operation);});},
      step:direction=>timelineOperation({type:'step',direction}),
      addMarker:()=>{if(!markersOn||view.proMode)return;const next=!view.pointMode;if(next)actions.pointMarker(true);else void dialogs.sketch.requestExit(()=>actions.pointMarker(false));},
      undo:!editingLocked&&state.undoHistory?.undo?()=>invoke(()=>actions.undoRedo('undo')):undefined,
      redo:!editingLocked&&state.undoHistory?.redo?()=>invoke(()=>actions.undoRedo('redo')):undefined,
      draftUndo:dialogs.sketch.undo,
      draftRedo:dialogs.sketch.redo,
      hasMarkerDraft:dialogs.hasMarkerDraft,
      zoom:direction=>timelineOperation(timelineKeyZoom(timeline.read().view,direction)),
    });
    const settings=state.document.settings;
    const settingsPanel=<><CanvasDrawing width={settings.width} height={settings.height} fps={settings.fps} duration={settings.duration}/><dl className="standard-project-facts">
      <dt>{text('画布尺寸')}</dt><dd>{settings.width} × {settings.height}</dd>
      <dt>{text('时长（秒）')}</dt><dd>{settings.duration} s</dd>
      <dt>FPS</dt><dd>{settings.fps}</dd>
      <dt>{text('场景入口')}</dt><dd>{state.schema.entry}</dd>
      <dt>{text('声音轨道')}</dt><dd>{state.document.audio.length}</dd>
    </dl></>;
    const complete=!state.documentConflict&&!['saving','error','conflict'].includes(view.save.phase);
    const savePhase=state.documentConflict?'conflict':view.save.phase;
    const saveLabel=text(savePhase==='saving'?'正在保存':savePhase==='conflict'?'保存冲突':savePhase==='error'?'保存失败':'已保存');
    const tone=complete?'ok':view.save.phase==='saving'?'busy':'warn';
    const canExportProject=features.projectFiles&&!actions.managedTutorial;
    const [projectPacking,setProjectPacking]=useState(false);
    const [storedLayout]=useState(()=>readWorkspaceLayout('standard'));
    const packing=useRef(false);
    const saveProject=async()=>{
     if(packing.current)return null;
     packing.current=true;setProjectPacking(true);
     try{return await saveProjectArchive();}finally{packing.current=false;setProjectPacking(false);}
    };
    const saveProjectArchive=()=>saveProjectFile({name:state.document.title??'project',prepare:async()=>{
      await dialogs.prepareArchive();
      if(audioSaving)throw new Error('请先完成音频拖动或保存，再导出工程。');
      await audioLayout.flush();
      if(audioSaving)throw new Error('请先完成音频拖动或保存，再导出工程。');
    },download:actions.downloadProject});
    const history=<div className="studio-project-history-page">
      {canExportProject&&<CornerFrame asChild tone="neutral" surface><section className="studio-project-file-card" aria-label={text('当前工程')}>
        <ProjectNamePanel compact title={state.document.title??'MotionHarness'} locked={editingLocked} rename={actions.rename}
          status={<span className="studio-project-save-status" role="status" data-save-phase={savePhase}><i aria-hidden="true"/>{saveLabel}</span>}/>
        <ProjectSavePanel locked={locked} save={saveProject} publish={actions.publishProject}/>
      </section></CornerFrame>}
      <ProjectHistoryPanel edits={state.editHistory??[]} entries={features.checkpoints ? state.history?.entries??[] : []} cursor={features.checkpoints ? state.history?.cursor??null : null}
        locked={locked} operation={state.historyOperation?.kind} createBlocked={!state.sourceCurrent?text('当前源码尚未准备完成。'):undefined}
        create={features.checkpoints?actions.checkpoint:undefined} restore={features.checkpoints?actions.restore:undefined} seek={actions.seekHistory}/>
    </div>;
    const pendingNotes=dialogs.data.markers.filter(item=>!item.completion&&item.origin!=='agent'&&item.intent?.kind!=='pro-edit').length;
    const splitMarker=dialogs.aiMarkers.markers.find(marker=>marker.id===dialogs.marker.markerEditor?.id&&marker.intent?.kind==='pro-edit');
    return <ProWorkflowProvider disabled={!features.agent} projectDirectory={state.projectDirectory} projectType="standard" marking={view.proMode} markers={state.document.timeMarkers} handoff={state.proHandoff} request={actions.request} locked={locked}
      onMarkingChange={async active=>{if(!await dialogs.savePending())throw new Error(text('当前不能编辑'));dialogs.closeMarkerEditor();actions.proMarker(active);}}
      onDiscard={async()=>{const document=read().state.document,ids=proRequestIds(document.timeMarkers,true);if(ids.length)await actions.command('markers',{operation:'remove',ids,expectedRevision:document.revision});dialogs.clearSelection();}}
      editor={splitMarker?{id:splitMarker.id,close:dialogs.closeMarkerEditor,render:close=><ProSplitEditor key={splitMarker.id} marker={splitMarker} types={dialogs.types} revision={state.document.revision} locked={locked} creation={dialogs.marker.markerCreation} registerSave={dialogs.marker.registerMarkerSave} select={time=>actions.playback({type:'seek',time})} close={close} command={actions.command} {...dialogs.access}/>} : undefined}
    ><AiMarkerProvider agentHook={!actions.managedTutorial} value={features.agent?dialogs.aiMarkers:{...dialogs.aiMarkers,request:undefined}} projectDirectory={state.projectDirectory}><MarkerRangeProvider timeline={timelineSource} project={draft=>draft.id&&state.document.timeMarkers?.[draft.id]?listStandardMarkerData(editStandardMarkers(state.document,state.schema,[{id:draft.id,start:draft.start,end:draft.end??null}]),state.schema).markers.find(marker=>marker.id===draft.id):undefined}><CanvasOverlay view={view} dialogs={dialogs}/><WorkspaceShell projectType="standard" initialLayout={storedLayout} onLayoutChange={layout=>writeWorkspaceLayout('standard',layout)} title={state.document.title??'MotionHarness'}
      hostVersion={document.querySelector<HTMLMetaElement>('meta[name="mh-version"]')?.content}
      hostActions={<>{actions.telemetry&&<TelemetryControls controller={actions.telemetry}/>}{actions.hostActions}</>}
      acknowledgeWelcome={actions.acknowledgeWelcome} managedTutorial={actions.managedTutorial} onStartQuickStart={actions.onStartQuickStart} topbarActions={actions.topbarActions}
      quickStartReady={monitor.phase==='normal'}
      locked={locked} projectBusy={locked} onExportProject={canExportProject?()=>invoke(async()=>{await saveProject();}):undefined}
      onLaunchProject={actions.features.projectFiles&&!actions.managedTutorial?(mode,opener,type)=>setLaunch({mode,opener,type:type??'standard'}):undefined}
      onRename={editingLocked?undefined:title=>actions.rename(title)}
      saveStatus={<SaveIndicator detail={view.save.error??state.documentConflict?.message} label={saveLabel} phase={savePhase} tone={tone}/>}
      exportStatus={<><ProjectExportStatus active={projectPacking}/>{features.export?<ExportStatus task={state.export} open={()=>invoke(dialogs.openExport)}/>:undefined}</>}
      actions={<>
       {diagnostic&&<PerformancePanel context={{projectType:'standard',buildId:state.buildId,revision:state.document.revision,...settings}} locked={locked||view.disconnected||!state.sourceCurrent}
        currentTime={()=>readClock().time} startPlayback={time=>{actions.playback({type:'seek',time:time??0});actions.playback({type:'play'});}}
        exportService={exports?{request:actions.request,task:state.export,recording:recordExportPerformance,setRecording:setRecordExportPerformance,openExport:()=>invoke(dialogs.openExport)}:undefined}/> }
       {actions.notice&&<span className="studio-product-notice" role="note" title={text(actions.notice)}>{text(actions.notice)}</span>}
       <WorkspaceActions
        undo={!editingLocked&&state.undoHistory?.undo?()=>invoke(()=>actions.undoRedo('undo')):undefined}
        redo={!editingLocked&&state.undoHistory?.redo?()=>invoke(()=>actions.undoRedo('redo')):undefined}
        openExport={locked?undefined:actions.exportVideo} exportLabel="导出视频" exportHidden={!actions.features.export}/>
      </>}
      inspector={null} settings={settingsPanel} history={history}
      notes={!markersOn?undefined:<NotesPanel markers={dialogs.data.markers} retryTarget={dialogs.retryTarget} types={dialogs.data.types} selected={dialogs.aiMarkers.selected} expanded={dialogs.expanded} setExpanded={dialogs.setExpanded}
        locked={locked} revision={state.document.revision} command={actions.command} select={(id,time,toggle)=>dialogs.aiMarkers.select(id,time,toggle)} setSelected={dialogs.aiMarkers.setSelected}
        creationColor={dialogs.creationColor} setCreationColor={dialogs.marker.setCreationColor} registerSave={dialogs.marker.registerMarkerSave} creation={dialogs.marker.markerCreation} editorTarget={dialogs.marker.markerEditor} access={dialogs.access}/>}
      notesBadge={pendingNotes||undefined} dockRequest={dialogs.dockRequest} dockEditing={Boolean(dialogs.expanded)}
      canvas={()=> <div style={{width:'100%',height:'100%'}} onContextMenu={event=>{event.preventDefault();if(locked||event.currentTarget.closest('[data-pro-workflow]'))return;actions.playback({type:'pause'});setCanvasMenu({x:event.clientX,y:event.clientY});}}><Slot node={nodes.area} className="standard-monitor-slot"/></div>}
      canvasNotice={<MonitorFeedback view={view} status={monitor} presentedGeneration={presentedGeneration} hideBall={!curtainDone}/>}
      notices={view.operationError?<WorkspaceErrorNotice message={view.operationError} onDismiss={()=>actions.fail(undefined)}/>:undefined}
      stageBusy={Boolean(state.preparing)}
      stageNotice={<PlaybackNotice visible={playing&&slow&&monitor.phase==='normal'&&state.uiPreferences?.previewPerformanceNoticeDismissed!==true}
        sequential={sequential} canMuteAudio={Boolean(playbackAudio)}
        saveDismissal={()=>actions.preferences({previewPerformanceNoticeDismissed:true})} onSaveError={actions.fail}/>}
      stageControls={<StudioChrome className="studio-view-controls" role="toolbar" aria-label="Canvas tools" data-studio-canvas-tools="">
        <ViewportControls scale={view.zoom} hand={view.hand} onHand={()=>void dialogs.sketch.requestExit(()=>actions.hand())} onFit={actions.fit} onScale={actions.setZoom}
          settings={<PreviewSettingsMenu settings={view.previewSettings} change={actions.previewSettings} project={state.document.settings}
            sequential={sequential} changeSequential={changeSequential} locked={locked} canMuteAudio={Boolean(playbackAudio)}/>}/>
      </StudioChrome>}
      agentInput={!markersOn?undefined:<AgentInput locked={locked} pointing={view.pointMode} onPointingChange={actions.pointMarker} pending={dialogs.pending} onCancelPending={dialogs.cancelPending}
        onActivate={dialogs.beginNote} upcoming={dialogs.upcoming} types={dialogs.types} onTypeChange={dialogs.setType} submit={dialogs.createNote} timeLabel={<TimeLabel/>} currentTime={readClock().time} focusRequest={dialogs.focusRequest} access={dialogs.access}
        sketch={dialogs.sketch} proSplit={view.proMode} onSubmitSketch={dialogs.submitSketch} onCancelSketch={dialogs.cancelSketch}/>}
      transport={timelineOpen=><Transport view={view} audio={audio} editor={audioEditor} timelineOpen={timelineOpen}/>}
      standardTimeline={<Timeline view={view} dialogs={dialogs} audio={audio} editor={audioEditor}/>}
      timeline={null}
      compactTimeline={<CompactTimeline view={view} dialogs={dialogs}/>}
      overlays={<>{dialogs.overlays}
        {!curtainDone&&<OpeningCurtain phase={monitor.phase} opening={Boolean(actions.opening)} firstFrame={monitor.phase==='normal'&&Boolean(presentedGeneration)} onDone={()=>setCurtainDone(true)}/>}
        {features.projectFiles&&launch&&<ProjectLaunchDialog mode={launch.mode} projectType={launch.type} returnFocusTo={launch.opener} close={()=>setLaunch(null)} pickPath={(kind,english)=>actions.request('project/pick-path',{kind,english})} launch={actions.launch} navigate={url=>location.assign(url)}/>}
        {canvasMenu&&<PointerMenu point={canvasMenu} close={()=>setCanvasMenu(undefined)}>
          {markersOn&&<><DropdownMenuItem data-telemetry-id="markers.canvas.add" onSelect={()=>{actions.annotate(canvasMenu.x,canvasMenu.y);setCanvasMenu(undefined);}}>{text(actions.features.comments?'添加评论':'添加 AI 标记')}</DropdownMenuItem><DropdownMenuSeparator/></>}
          <DropdownMenuItem data-telemetry-id="canvas.menu.fit" onSelect={()=>{actions.fit();setCanvasMenu(undefined);}}>{text('适合窗口')}</DropdownMenuItem>
          {[.5,1,2].map(scale=><DropdownMenuItem data-telemetry-id="canvas.menu.zoom" key={scale} onSelect={()=>{actions.setZoom(scale);setCanvasMenu(undefined);}}>{scale*100}%</DropdownMenuItem>)}
          <DropdownMenuItem data-telemetry-id="canvas.menu.reset" onSelect={()=>{actions.fit();setCanvasMenu(undefined);}}>{text('重置视野')}</DropdownMenuItem>
        </PointerMenu>}</>}
    /></MarkerRangeProvider></AiMarkerProvider></ProWorkflowProvider>;
  }
  function Transport({view,audio,editor,timelineOpen}:{view:StandardWorkspaceView;audio:StandardTimelineAudio;editor:StandardAudioEditor;timelineOpen:boolean}){
    const playback=useSyncExternalStore(subscribeClock,readClock,readClock),settings=view.state.document.settings;
    const timelineView=useSyncExternalStore(timeline.subscribe,timeline.read,timeline.read).view;
    return <TimelineTransport state={{...playback,starting:playback.starting?true:undefined,duration:settings.duration}} timeline={timelineView} timelineOpen={timelineOpen} fps={settings.fps} locked={view.locked}
      playbackMode={view.playbackMode} onPlaybackModeChange={actions.playbackMode}
      playback={actions.playback} operation={timelineOperation}
      audioControls={editor.hasAudio?<StandardAudioControls editor={editor} audio={audio} revision={view.state.document.revision} locked={view.locked}/>:undefined}
      monitor={view.state.document.audio.length>0?<AudioMonitor player={view.player} muted={view.monitorMuted} onMutedChange={actions.monitorMute}/>:undefined}/>;
  }
  function Timeline({view,dialogs,audio,editor}:{view:StandardWorkspaceView;dialogs:ReturnType<typeof useStandardDialogs>;audio:StandardTimelineAudio;editor:StandardAudioEditor}){
    const sketchDraftTime=useSyncExternalStore(
      subscribeClock,
      ()=>(view.pointMode&&!dialogs.pending&&!view.proMode&&!dialogs.sketch.editingMarker?(dialogs.sketch.startedAt??readClock().time):undefined),
      ()=>undefined,
    );
    const laneDraft=dialogs.pending??(sketchDraftTime!==undefined?{time:sketchDraftTime,number:dialogs.upcoming.number,color:dialogs.upcoming.color}:undefined);
    return <TimelineView source={timelineSource} centerPlayheadOnShow followPlayback rememberPosition>{timelineView=><SceneTimeline audioLayout={audioLayout} editor={editor} audio={audio} state={view.state} view={timelineView} locked={view.locked} operation={timelineOperation} seek={time=>actions.playback({type:'seek',time})}
      markers={<SceneMarkerLane draft={laneDraft} state={view.state} view={timelineView} timeline={timelineSource} locked={view.locked||dialogs.markerBusy} drag={dialogs.markerDrag} command={body=>actions.command('markers',body)} seek={time=>actions.playback({type:'seek',time})}/>}/>}</TimelineView>;
  }
  function CompactTimeline({view,dialogs}:{view:StandardWorkspaceView;dialogs:ReturnType<typeof useStandardDialogs>}){
    const clock=useSyncExternalStore(subscribeClock,readClock,readClock);
    const laneDraft=dialogs.pending??(view.pointMode&&!view.proMode&&!dialogs.sketch.editingMarker?{time:dialogs.sketch.startedAt??clock.time,number:dialogs.upcoming.number,color:dialogs.upcoming.color}:undefined);
    return <PlaybackProgress state={{...clock,starting:clock.starting?true:undefined,duration:view.state.document.settings.duration}} fps={view.state.document.settings.fps} locked={view.locked} playback={actions.playback}
      renderMarkers={geometry=><SceneMarkerLane draft={laneDraft} state={view.state} view={geometry} locked={view.locked||dialogs.markerBusy} drag={dialogs.markerDrag} command={body=>actions.command('markers',body)} seek={time=>actions.playback({type:'seek',time})}/>}/>;
  }
  /** Gate marks, picture markers, the pointing guide and the point waiting for its note. */
  function CanvasOverlay({view,dialogs}:{view:StandardWorkspaceView;dialogs:ReturnType<typeof useStandardDialogs>}){
    const pending=dialogs.pending;
    const value=useSyncExternalStore(subscribeCanvas,readCanvas,readCanvas);
    const selection=useSyncExternalStore(subscribePoint,readPoint,readPoint);
    const playing=useSyncExternalStore(subscribeClock,()=>readClock().playing,()=>false);
    // The picture can briefly disappear during resize. Keep the note editor
    // mounted at its last position until the replacement frame is presented.
    const lastViewport=useRef<ViewportState>(undefined);
    const draftViewport=value?.viewport??lastViewport.current;
    useLayoutEffect(()=>{if(value)lastViewport.current=value.viewport;},[value]);
    return createPortal(<>
      {value&&<PresentedCanvas value={value} playing={playing} selection={selection??markerAnchorFrom(pending)} color={pending?.color??dialogs.creationColor} pointing={view.pointMode} dialogs={dialogs} locked={view.locked}/>}
      {draftViewport&&pending&&pending.x!==undefined&&<PendingPoint key={`${pending.x}:${pending.y}:${pending.time}`}
        viewport={draftViewport} locked={view.locked} pending={pending} types={dialogs.types} onTypeChange={dialogs.setType}
        onCancelPending={dialogs.cancelPending} submit={dialogs.createNote} access={dialogs.access}/>}
    </>,nodes.area);
  }
  function PresentedCanvas({value,playing,selection,color,pointing,dialogs,locked}:{value:NonNullable<typeof canvas>;playing:boolean;selection?:MarkerAnchor;color:string;pointing:boolean;dialogs:ReturnType<typeof useStandardDialogs>;locked:boolean}){
    const {width,height}=value.document.settings,{x,y,scale}=value.viewport;
    return <>
      <div className="studio-canvas-gate" style={{left:x,top:y,width:width*scale,height:height*scale}}><i aria-hidden="true"/><i aria-hidden="true"/><i aria-hidden="true"/><i aria-hidden="true"/>
        <span className="studio-gate-annot" data-at="tl" aria-hidden="true"><Annot en="VIEWER" zh="监视器"/><b>{width} × {height}</b></span>
        <span className="studio-gate-annot" data-at="tr" aria-hidden="true"><b>{value.document.settings.fps}</b><Annot en="FPS" zh="帧"/></span>
        <span className="studio-gate-annot" data-at="bl" aria-hidden="true"><Annot en="FRAME" zh="帧号"/><b>{String(Math.round(value.time*value.document.settings.fps)).padStart(4,'0')} / {String(Math.round(value.document.settings.duration*value.document.settings.fps)).padStart(4,'0')}</b></span>
      </div>
      {markersEnabled(actions.features)&&<CanvasMarkers {...value} playing={playing}/>}
      <StudioChrome className="studio-canvas-markers" data-studio-canvas-overlay=""><MarkerRegion anchor={selection} viewport={value.viewport} color={color}/></StudioChrome>
      <MarkerSketchEditorOverlay sketch={dialogs.sketch} active={pointing||Boolean(dialogs.sketch.editingMarker)} compositionSize={value.document.settings} viewport={value.viewport} locked={locked||dialogs.sketch.exitRequest}/>
      {pointing&&dialogs.sketch.tool==='pick'&&!dialogs.sketch.editingMarker&&<PointingGuide/>}
    </>;
  }
  flushSync(()=>root.render(<Application/>));
  return {
    element:container.querySelector<HTMLElement>('main[data-studio-shell]')!,
    updatePlayback(next:typeof clock){if(next.time===clock.time&&next.playing===clock.playing&&next.starting===clock.starting)return;clock=next;timeline.dispatch({type:'seek',time:clock.time});for(const listener of clockListeners)listener();},
    update(next:StandardWorkspaceView){current=next;timeline.dispatch({type:'configure',...next.state.document.settings});for(const listener of listeners)listener();},
    timelineOperation,
    updateCanvas(next:typeof canvas){
      if(canvas&&next&&canvas.document===next.document&&canvas.generation===next.generation&&canvas.time===next.time&&canvas.viewport.x===next.viewport.x&&canvas.viewport.y===next.viewport.y&&canvas.viewport.scale===next.viewport.scale)return;
      canvas=next;for(const listener of canvasListeners)listener();
    },
    updatePointSelection(anchor?:MarkerAnchor){pointSelection=anchor;for(const listener of pointListeners)listener();},
    editMarker(id?:string,anchor?:MarkerAnchor,forPro?:boolean){void interactions?.editMarker(id,anchor,undefined,forPro).catch(actions.fail);},
    cancelPending(){interactions?.cancelPending();},
    clearSelection(){interactions?.clearSelection();},
    hasPending(){return Boolean(interactions?.pending);},
    async prepareArchive(){
      await interactions?.prepareArchive();
      if(audioLayout.hasActiveGesture())throw new Error(t('请先完成音频拖动或保存，再导出工程。'));
      await audioLayout.flush();
      await actions.flushWrites();
      if(audioLayout.hasActiveGesture())throw new Error(t('请先完成音频拖动或保存，再导出工程。'));
    },
    async prepareProjectReopen(options?:{discardDraft?:boolean}){
      const check=()=>{
        // Open marker forms can be read-only in practice. Protect their changes,
        // including marker settings rendered in the local page's UI portal.
        if(!options?.discardDraft&&(interactions?.hasPendingMarker()||audioLayout.hasActiveGesture()||container.ownerDocument.querySelector('[data-studio-draft="true"], [data-gesture-active="true"]')))
          throw new Error(t('请先确认或取消当前编辑，再重新打开工程。'));
      };
      check();
      try{await actions.flushWrites();}catch(error){if(!options?.discardDraft)throw error;}
      check();
    },
    /** Resolves true only when the author chooses to discard unconfirmed input. */
    confirmDiscardInput(){return discardInput.request();},
    openMarkers(){interactions?.openManager();},
    openExport(){void interactions?.openExport().catch(actions.fail);},
    dialogsOpen(){return interactions?.open??false;},
    dispose(){discardInput.settle(false);root.unmount();timeline.dispose();audioLayout.dispose();},
  };
}
