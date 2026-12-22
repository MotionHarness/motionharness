import type {StudioExportIntegration} from '../studio/export-actions.js';
import {restoreTutorialHandoff} from '../tutorial-handoff.js';
import type {StandardState} from '@motionharness/core/standard-viewport';
import type {PreviewReceipt} from '@motionharness/core/standard-preview';
import {createCompositionAudioPlayer,createStandardAudio,resolveStandardAudioTracks} from '@motionharness/core/standard-audio';
import {readMonitorMuted,restoreMonitorVolume,writeMonitorMuted} from '../studio/monitor-storage.js';
import {initializeBrowserI18n,t} from '@motionharness/core/i18n';
import type {StandardConfig} from '@motionharness/project-format';
import type {MarkerAnchor} from '@motionharness/sdk';
import type {StandardValues,Viewport3DCameraReport,Viewport3DPose} from '@motionharness/sdk/standard';
import {defaultView3DPose,dollyPose,movePose,orbitPose,panPose,poseFromCamera,recordCameraTrail,snapAxisPose,type CameraTrailSample,type View3DAxis} from '../studio/viewport-3d.js';
import type {ReactNode} from 'react';
import {flushSync} from 'react-dom';
import {createCanvasMarkerPicker,isCanvasOverlay} from '../studio/canvas-marker-picker.js';
import {blurLeftPage} from '../studio/window-blur.js';
import uiStyle from '@motionharness/ui/styles.css?inline';
import studioStyle from '@motionharness/studio/styles.css?inline';
import {mountStandardWorkspace} from './workspace.js';
const standardWorkspaceStyle=`
html,body,#root{height:100%;margin:0}#root{height:100dvh}
.standard-monitor-slot,.standard-monitor{width:100%;height:100%;min-height:0;position:relative;overflow:hidden}
.standard-monitor{display:grid;place-items:center;background:transparent;touch-action:none}
.standard-clear-area{position:absolute;inset:var(--studio-monitor-top,0) var(--studio-monitor-right,0) var(--studio-monitor-bottom,0) var(--studio-monitor-left,0);pointer-events:none;visibility:hidden}
.standard-monitor[data-hand=true]{cursor:grab}.standard-monitor:fullscreen{background:#050608}
.standard-stage{position:absolute;overflow:hidden;flex:none;background:repeating-conic-gradient(#17181c 0 25%,#111215 0 50%) 0/16px 16px;box-shadow:var(--studio-picture-shadow)}
.standard-scene-layer{position:absolute;left:0;top:0;transform-origin:0 0}
`;
import {markersEnabled,studioFeatures,type StudioFeatures} from '../studio/studio-features.js';
import type {StudioTopbarActions} from '../components/workspace/WorkspaceTopbar.js';
import {createProjectSession,type HostProjectState,type ProjectSession,type ProjectView,type StandardViewState} from '../studio/project-session.js';
import {createProjectRecovery} from '../studio/project-recovery.js';
import {createStudioTransport,createStudioCommands,type StudioRequest} from '../studio/transport.js';
import {createPlaybackController,type PlaybackOperation} from '../studio/playback.js';
import {framePlaybackPreference,nativeVideoExperimentEnabled,readFramePlaybackPreference} from '../studio/preview-playback.js';
import {defaultPreviewPlaybackRate,readPreviewSettings,savePreviewSettings,type PreviewPlaybackMode} from '../studio/preview-settings.js';
import {deferExportTask} from '../studio/export-task-loader.js';
import {requestProjectDownload} from '../studio/project-download.js';
import type {DisplayedFrame} from '../studio/CompositionPreview.js';
import {createViewportGestures} from '../studio/viewport-gestures.js';
import {domWorkScene} from '../studio/work-scene-dom.js';
import {applyViewportOperation,type ViewportOperation} from '../studio/viewport.js';
import {installStudioTelemetry,emitStudioTelemetry} from '../studio/ui-telemetry.js';
import {createStudioTelemetryController,type StudioTelemetryController} from '../studio/telemetry-controller.js';
import type {StandardWorkRuntime,StandardPreview} from './runtime.js';
import type {StandardStudioUrls} from './dialogs.js';
import {createDirectStandardRuntime} from './runtime-direct.js';
import {hasStandardParameters,resolveStandardPreviewValues,type StandardParameterDraft} from './standard-parameters.js';

export type {StandardWorkRuntime,StandardWorkRuntimeCapabilities,StandardPreview,StandardPreviewCallbacks,StandardPreviewOptions,StandardExportPreviewProps} from './runtime.js';
export {createDirectStandardRuntime} from './runtime-direct.js';
export {createIsolatedStandardRuntime,standardRuntimePage} from './runtime-isolated.js';
export type {StandardStudioUrls} from './dialogs.js';

export interface StandardStudioOptions {
  root:HTMLElement;
  project:ProjectSession<any,any>;
  runtime:StandardWorkRuntime;
  clientId:string;
  urls:StandardStudioUrls;
  features?:Partial<StudioFeatures>;
  notice?:string;
  hostActions?:ReactNode;
  topbarActions?:StudioTopbarActions;
}

type Local={
  exportIntegration?:StudioExportIntegration;
  api:string;base:string;stableEntry?:string;telemetry?:StudioTelemetryController;stopTelemetry():void;
  renderTopbarActions?(context:{busy:boolean;publishProject?():Promise<void>;cloudReviewProject?():Promise<void>}):ReactNode;
  renderHostActions?:(options:{request:StudioRequest;currentVersion:string;clientId:string;navigate(url:string):void;prepare():Promise<void>})=>ReactNode;
  createPublisher?:(request:StudioRequest,navigate:(url:string)=>void)=>((prepare:()=>Promise<void>)=>Promise<void>)|undefined;
  createCloudReviewer?:(request:StudioRequest,navigate:(url:string)=>void)=>((prepare:()=>Promise<void>)=>Promise<void>)|undefined;
};

function el<K extends keyof HTMLElementTagNameMap>(tag:K,className?:string){const node=document.createElement(tag);if(className)node.className=className;return node;}

export async function mountStandardStudio(options:{config:StandardConfig;buildId:string;createExportIntegration?(request:StudioRequest,identity:string):StudioExportIntegration;topbarActions?:Local['renderTopbarActions']}&Pick<StandardStudioOptions,'features'|'notice'>,renderHostActions?:Local['renderHostActions'],createPublisher?:Local['createPublisher'],createCloudReviewer?:Local['createCloudReviewer']){
  initializeBrowserI18n();
  const meta=(name:string)=>document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)!.content;
  const api=meta('mh-api'),base=meta('mh-base'),client=meta('mh-client');
  const practice = Boolean(document.querySelector('meta[name="mh-studio-tutorial"][content="demo"]'));
  const publication = Boolean(document.querySelector('meta[name="mh-studio-publication-preview"][content="true"]'));
  const telemetry=publication?undefined:createStudioTelemetryController(api);
  const stopCollecting=telemetry&&!practice?installStudioTelemetry(telemetry):undefined;
  const stopTelemetry=()=>{stopCollecting?.();telemetry?.dispose();};
  const entry=document.querySelector<HTMLMetaElement>('meta[name="mh-project-entry"]')?.content;
  const stableEntry=entry?.startsWith('/projects/')?entry:undefined;
  const transport=createStudioTransport(api);
  let state:StandardState;
  try{state=await transport.request<StandardState>('state');}
  catch(error){
    stopTelemetry();
    if(!stableEntry)throw error;
    const query=new URLSearchParams(location.search);query.set('recover','1');
    location.replace(stableEntry+'/?'+query+location.hash);return;
  }
  const project=createProjectSession({id:base,transport,content:{},initialState:state,clientId:client,pollInterval:400});
  const previewOrigin=document.querySelector<HTMLMetaElement>('meta[name="mh-standard-preview-origin"]')?.content;
  const exportIntegration=options.createExportIntegration?.(project.request,stableEntry?.split('/').at(-1)??base);
  const studio=start({root:document.getElementById('root')!,project,runtime:createDirectStandardRuntime({base,previewOrigin}),clientId:client,
    urls:{storageKey:base,asset:reference=>`${api}/assets/${reference.$asset}`,exportArtifact:id=>`${api}/exports/${id}/artifact`},
    features:options.features,notice:options.notice},{api,base,stableEntry,telemetry,stopTelemetry,exportIntegration,renderHostActions,renderTopbarActions:options.topbarActions,createPublisher,createCloudReviewer});
  addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
  addEventListener('pagehide',()=>studio.dispose(),{once:true});
}

export function mountStandardWorkStudio(options:StandardStudioOptions):{dispose():void} {
  initializeBrowserI18n();
  return start(options);
}

function start(host:StandardStudioOptions,local?:Local):{dispose():void} {
  const {project,runtime,clientId:client}=host,features=studioFeatures(host.features);
  const telemetryStarted=performance.now();let firstFrame=false,recoveryStarted=0;
  const stableEntry=local?.stableEntry;
  let state=project.getSnapshot().state as StandardState&HostProjectState;
  if(!state)throw new Error('Project session has no state');
  const restoreKey='mh-standard-project-recovery:'+(stableEntry?.split('/').at(-1)??local?.base);
  type ViewState=Partial<StandardViewState>&{time?:number};
  let restored:ViewState|undefined;
  if(local){
    try{const value=sessionStorage.getItem(restoreKey);if(value)restored=JSON.parse(value);sessionStorage.removeItem(restoreKey);}catch{}
    if(location.hash.startsWith('#mh-resume=')&&location.hash.length<512*1024){
      try{
        const view=JSON.parse(decodeURIComponent(location.hash.slice('#mh-resume='.length))) as {playback?:{time?:number};standardView?:StandardViewState}|null;
        restored={...view?.standardView,time:view?.playback?.time};
      }catch{}
      history.replaceState(null,'',location.pathname+location.search);
    }
  }
  const call=project.request,playback=createPlaybackController({duration:state.document.settings.duration,time:Number.isFinite(restored?.time)?restored!.time:0});
  const player=createCompositionAudioPlayer();
  restoreMonitorVolume(player);
  const displayed:{current:DisplayedFrame|undefined}={current:undefined},displayedAt={current:0};
  let audio:ReturnType<typeof createStandardAudio>|undefined,audioCancellation=new AbortController();
  let shown:StandardState|undefined,time=playback.read().view.time,displayedTime=0,seekVersion=0,closed=false;
  const displayKey=()=>[screen.width,screen.height,devicePixelRatio].join(':');
  let previewSettings=readPreviewSettings();
  let playbackMode:PreviewPlaybackMode=readFramePlaybackPreference()?'sequential':defaultPreviewPlaybackRate;
  const nativeVideoExperiment = Boolean(local) && nativeVideoExperimentEnabled();
  let exactFramePending = false;
  let nativeVideoPlaying = false;
  let parameterDraft: StandardParameterDraft | undefined;
  const currentParameterDraft = (): StandardParameterDraft | undefined => {
    if (!parameterDraft) return undefined;
    const parameters = state.schema.parameters;
    if (parameterDraft.buildId !== state.buildId || parameterDraft.generation !== state.generation || parameterDraft.revision !== state.document.revision || !hasStandardParameters(parameters) || !Object.hasOwn(parameters, parameterDraft.parameter)) return undefined;
    return parameterDraft;
  };
  const previewValues = (): StandardValues | undefined => resolveStandardPreviewValues(state.document.values, currentParameterDraft());
  const shouldPlayNativeVideo = () => {
    if (currentParameterDraft()) return false;
    const view = playback.read().view;
    return nativeVideoExperiment && view.playing && !view.starting && !previewSettings.doubleBuffered && playbackMode === 1;
  };
  type Preview={generation:string;display:string;resolution:number;doubleBuffered:boolean;failed:boolean;layer:HTMLElement;renderer:StandardPreview};
  let activePreview:Preview|undefined,layer:HTMLElement|undefined;
  let previewRetried=false,resumeAfterPreview=false;
  let workspace:ReturnType<typeof mountStandardWorkspace>|undefined;
  let recovery:ReturnType<typeof createProjectRecovery>|undefined;
  let main:HTMLElement=el('main');
  const css=el('style');css.textContent=uiStyle+'\n'+studioStyle+'\n'+standardWorkspaceStyle;document.head.append(css);
  const area=el('section','standard-monitor'),stage=el('div','standard-stage');
  area.tabIndex=0;let viewGestures:ReturnType<typeof createViewportGestures>|undefined;
  const clear=el('div','standard-clear-area');clear.setAttribute('aria-hidden','true');
  stage.dataset.testid='composition-stage';area.append(clear,stage);
  let zoom=Number.isFinite(restored?.zoom)?Math.max(.5,Math.min(2.5,restored!.zoom!)):1,hand=false;
  let pan=restored?.pan&&[restored.pan.x,restored.pan.y].every(Number.isFinite)?restored.pan:{x:0,y:0};
  let monitorMuted=typeof restored?.monitorMuted==='boolean'?restored.monitorMuted:readMonitorMuted(),pointMode=false,proMode=false,previewError='',operationError='';
  let view3dSupported=false,view3dActive=false,view3dShowTrajectory=true;
  let view3dPose:Viewport3DPose|undefined,view3dAuthored:Viewport3DCameraReport|undefined;
  let view3dTrail:CameraTrailSample[]=[],view3dTrailGeneration=state.generation;
  let projectTransition=false;
  const locked=()=>projectTransition||Boolean(state.historyOperation);
  const preconditions=()=>({expectedRevision:state.document.revision,expectedBuildId:state.buildId});
  const updateWorkspace=()=>{
    const snapshot=project.getSnapshot();
    workspace?.update({state,locked:locked(),disconnected:snapshot.connection==='disconnected',connectionError:snapshot,recovery:recovery?.getSnapshot(),save:snapshot.save,previewError,operationError,zoom,hand,player,monitorMuted,pointMode,proMode,previewSettings,playbackMode,view3dSupported,view3dActive,view3dPose,view3dAuthored,view3dTrail,view3dShowTrajectory});
  };
  const updatePlayback=()=>{const value=playback.read().view;workspace?.updatePlayback({time:value.time,playing:value.playing||resumeAfterPreview,starting:Boolean(value.starting)});};
  const setPreviewError=(value:string)=>{if(value!==previewError){previewError=value;updateWorkspace();}};
  const failure=(error:unknown)=>{operationError=error===undefined?'':error instanceof Error?error.message:String(error);updateWorkspace();};
  const pause=()=>{resumeAfterPreview=false;playback.dispatch({type:'pause'});player.stop();};
  recovery=local&&stableEntry?createProjectRecovery({project,entry:stableEntry,sessionUrl:new URL(local.base,location.href).href,events:window,
    beforeReload:async manual=>{
      pause();
      try{await workspace?.prepareProjectReopen();}
      catch(error){
        if(!manual||!await workspace?.confirmDiscardInput())throw error;
        await workspace?.prepareProjectReopen({discardDraft:true});
      }
      try{sessionStorage.setItem(restoreKey,JSON.stringify({time,zoom,pan,monitorMuted}));}catch{}
    },
    reload:()=>location.replace(stableEntry+'/'+location.search+location.hash),
  }):undefined;
  const unsubscribeRecovery=recovery?.subscribe(updateWorkspace);
  const safe=()=>clear.offsetWidth>0&&clear.offsetHeight>0?{x:clear.offsetLeft,y:clear.offsetTop,width:clear.offsetWidth,height:clear.offsetHeight}:{x:0,y:0,width:Math.max(1,area.clientWidth),height:Math.max(1,area.clientHeight)};
  const fitScale=()=>{if(!shown)return 1;const {width,height}=shown.document.settings,box=safe();return Math.max(.01,Math.min(box.width/width,box.height/height));};
  const readViewport=()=>{
    if(!shown)return;const {width,height}=shown.document.settings,scale=fitScale()*zoom,box=safe();
    return {x:box.x+(box.width-width*scale)/2+pan.x,y:box.y+(box.height-height*scale)/2+pan.y,scale};
  };
  const fit=()=>{
    const view=readViewport();if(!shown||!view)return;const {width,height}=shown.document.settings,{x,y,scale}=view;
    Object.assign(stage.style,{width:`${width*scale}px`,height:`${height*scale}px`,left:`${x}px`,top:`${y}px`});area.dataset.hand=String(hand);
    if(layer)layer.style.transform=`scale(${scale})`;
    workspace?.updateCanvas({document:shown.document,generation:shown.generation,time:displayedTime,viewport:view});
  };
  const resize=new ResizeObserver(fit);resize.observe(area);resize.observe(clear);
  const updateReceipt=()=>{
    const drafting=Boolean(currentParameterDraft());
    main.dataset.previewCurrent=String(Boolean(!drafting&&!displayed.current?.draft&&project.getSnapshot().connection==='connected'&&shown&&activePreview&&displayedTime===time&&(!nativeVideoExperiment||!exactFramePending&&!nativeVideoPlaying)&&!activePreview?.failed&&!main.dataset.previewRecovering&&!main.dataset.previewError&&state.sourceCurrent&&shown.buildId===state.buildId&&shown.document.revision===state.document.revision));
    main.dataset.previewBuildId=shown?.buildId??'';main.dataset.previewRevision=String(shown?.document.revision??-1);main.dataset.previewTime=String(displayedTime);
  };
  const retire=(preview:Preview|undefined)=>{if(preview){void preview.renderer.dispose().catch(()=>{});preview.layer.remove();}};
  const clearPreview=()=>{
    const old=activePreview;activePreview=undefined;shown=undefined;layer=undefined;
    displayed.current=undefined;displayedAt.current=0;workspace?.updateCanvas(undefined);
    retire(old);updateReceipt();
  };
  const rebuilding=()=>Boolean(state.preparing||!state.sourceCurrent||state.error||state.historyOperation?.kind==='restore');
  const requestFrame=()=>{
    if(closed)return;
    if(rebuilding()){if(activePreview)clearPreview();return;}
    if(locked()||project.getSnapshot().connection==='disconnected')return;
    const display=displayKey();
    const environmentChanged=activePreview&&(activePreview.generation!==state.generation||activePreview.display!==display||activePreview.resolution!==previewSettings.resolution||activePreview.doubleBuffered!==previewSettings.doubleBuffered);
    if(environmentChanged)previewRetried=false;
    if(!activePreview||activePreview.failed||environmentChanged){
      clearPreview();
      const candidateLayer=el('div','standard-scene-layer');
      candidateLayer.style.opacity='0';stage.append(candidateLayer);
      let candidate:Preview;
      const renderer=runtime.createPreview(candidateLayer,state,{
        presented(frame:PreviewReceipt){
          if(closed||activePreview!==candidate||candidate.failed||locked()||frame.epoch!==seekVersion||frame.revision!==state.document.revision)return;
          layer=candidateLayer;candidateLayer.style.opacity='1';
          if(!firstFrame){firstFrame=true;emitStudioTelemetry(main,'preview.ready',{duration_ms:Math.round(performance.now()-telemetryStarted)});}
          if(recoveryStarted){emitStudioTelemetry(main,'preview.recovery_completed',{duration_ms:Math.round(performance.now()-recoveryStarted)});recoveryStarted=0;}
          if (nativeVideoExperiment && Boolean(frame.nativeVideoPlaying) !== nativeVideoPlaying) return;
          if (!frame.nativeVideoPlaying) exactFramePending = false;
          const drafting=Boolean(currentParameterDraft());
          shown=state;displayedTime=frame.time;setPreviewError('');delete main.dataset.previewError;delete main.dataset.previewRecovering;
          if(view3dTrailGeneration!==frame.generation){view3dTrailGeneration=frame.generation;view3dTrail=[];}
          if(frame.view3d?.supported){
            view3dSupported=true;
            if(frame.view3d.camera){
              view3dAuthored=frame.view3d.camera;
              view3dTrail=recordCameraTrail(view3dTrail,frame.time,frame.view3d.camera);
            }
            updateWorkspace();
          }
          displayed.current={buildId:frame.buildId,generation:frame.generation,revision:frame.revision,time:frame.time,draft:drafting,nativeVideoPlaying:frame.nativeVideoPlaying};
          displayedAt.current=performance.now();fit();updateReceipt();
          if (!frame.nativeVideoPlaying && !drafting) void call('preview/ack',{buildId:frame.buildId,generation:frame.generation,revision:frame.revision,time:frame.time}).catch(()=>{});
          if(resumeAfterPreview && !drafting){resumeAfterPreview=false;playback.dispatch({type:'play'});}
        },
        failed(error){
          if(closed||activePreview!==candidate||candidate.failed)return;
          candidate.failed=true;
          emitStudioTelemetry(main,'preview.runtime_failed',{error_code:'preview_error',error_stage:'frame'});
          const resume=playback.read().view.playing||resumeAfterPreview;pause();
          if(project.getSnapshot().connection==='disconnected'){
            delete main.dataset.previewRecovering;updateReceipt();return;
          }
          if(!previewRetried){
            recoveryStarted=performance.now();emitStudioTelemetry(main,'preview.recovery_started');
            previewRetried=true;resumeAfterPreview=resume;
            if(resumeAfterPreview)playback.preparing();
            delete main.dataset.previewError;main.dataset.previewRecovering='true';
            setPreviewError('');updateReceipt();requestFrame();
          }else{
            emitStudioTelemetry(main,'preview.recovery_failed',{error_code:'preview_error',error_stage:'recovery'});recoveryStarted=0;
            delete main.dataset.previewRecovering;
            setPreviewError(error.message);
            main.dataset.previewError=previewError;updateReceipt();
          }
        },
      },{doubleBuffered:previewSettings.doubleBuffered,drawingPixelRatio:previewSettings.resolution});
      candidate={generation:state.generation,display,resolution:previewSettings.resolution,doubleBuffered:previewSettings.doubleBuffered,failed:false,layer:candidateLayer,renderer};
      activePreview=candidate;
    }
    const values=previewValues();
    const view3dOverride=view3dActive&&view3dPose?view3dPose:view3dSupported?null:undefined;
    activePreview.renderer.setTarget({time,epoch:seekVersion,revision:state.document.revision,...(values!==undefined?{values}:{}),...(nativeVideoExperiment?{nativeVideoPlaying}:{}),...(view3dOverride!==undefined?{view3d:view3dOverride}:{})});
  };
  const clearParameterDraft=(rerender=true)=>{
    if(!parameterDraft)return;
    parameterDraft=undefined;
    if(rerender){
      seekVersion++;
      activePreview?.renderer.invalidate(seekVersion);
      updateReceipt();
      updateWorkspace();
      requestFrame();
    }
  };
  const previewParameter=(parameter:string,value:unknown|undefined)=>{
    if(value===undefined){
      if(parameterDraft?.parameter===parameter)clearParameterDraft(true);
      return;
    }
    if(locked()||!features.editing||project.getSnapshot().connection==='disconnected')return;
    const parameters=state.schema.parameters;
    if(!hasStandardParameters(parameters)||!Object.hasOwn(parameters,parameter))return;
    const entering=!currentParameterDraft();
    pause();
    parameterDraft={parameter,value,buildId:state.buildId,generation:state.generation,revision:state.document.revision};
    if(entering)seekVersion++;
    updateReceipt();
    if(entering)updateWorkspace();
    requestFrame();
  };
  let resolution:MediaQueryList|undefined;
  const displayChanged=()=>{
    resolution?.removeEventListener('change',displayChanged);
    resolution=window.matchMedia?.(`(resolution: ${devicePixelRatio}dppx)`);
    resolution?.addEventListener('change',displayChanged);
    if(activePreview&&activePreview.display!==displayKey())requestFrame();
  };
  addEventListener('resize',displayChanged);displayChanged();
  const setTime=(value:number)=>{
    if(!Number.isFinite(value)||locked())return;
    previewRetried=false;pause();seekVersion++;delete main.dataset.previewError;setPreviewError('');const previous=time;playback.dispatch({type:'seek',time:value});updateReceipt();if(time===previous)requestFrame();
  };
  const controlPlayback=(operation:PlaybackOperation)=>{
    if(locked())return;
    if(operation.type==='play'&&project.getSnapshot().connection==='disconnected'){
      if(recovery)void recovery.reopen().catch(()=>{});return;
    }
    if(operation.type==='seek')setTime(operation.time);
    else if(operation.type==='pause')pause();
    else if(operation.type==='play'){
      if(playback.read().view.starting)pause();
      else{previewRetried=false;resumeAfterPreview=false;delete main.dataset.previewError;setPreviewError('');requestFrame();playback.dispatch(operation);}
    }
  };
  const syncNativeVideo=()=>{
    const wasNative=nativeVideoPlaying;
    nativeVideoPlaying=shouldPlayNativeVideo();
    if(wasNative&&!nativeVideoPlaying){
      exactFramePending=true;
      displayed.current=undefined;
      activePreview?.renderer.invalidate(++seekVersion);
      updateReceipt();
    }
    return wasNative!==nativeVideoPlaying;
  };
  const unsubscribePlayback=playback.subscribe(()=>{
    const previous=time;
    time=playback.read().view.time;const nativeChanged=syncNativeVideo();updatePlayback();updateReceipt();
    if(time!==previous||nativeChanged)requestFrame();
  });
  const commands=createStudioCommands({transport:project.transport,read:()=>state,locked,publish:async()=>{}});
  const mutate=commands.mutate;
  const commitParameter=async(route:'edit'|'table'|'reset',body:Record<string,unknown>)=>{
    const draft=parameterDraft;
    try{
      if(!features.editing||project.getSnapshot().connection==='disconnected')throw new Error('Studio editing is locked');
      pause();
      await mutate(route,body);
      failure(undefined);
    }catch(error){
      failure(error);
      throw error;
    }finally{
      if(draft&&parameterDraft===draft)clearParameterDraft();
    }
  };
  function editMarker(id?:string,anchor?:MarkerAnchor,forPro=proMode){if(markersEnabled(features)&&!locked()){pause();workspace?.editMarker(id,anchor,forPro);}}
  const markerPicker=markersEnabled(features)?createCanvasMarkerPicker(anchor=>workspace?.updatePointSelection(anchor)):undefined;
  const cancelPoint=()=>markerPicker?.cancel();
  const blurPoint=(event:Event)=>{if(blurLeftPage(event))cancelPoint();};
  if(markerPicker){
    area.addEventListener('click',event=>{if(pointMode||isCanvasOverlay(event.target))return;workspace?.clearSelection();});
    let skipMarkerClick=false,pointVersion='';
    const pointAt=(event:PointerEvent)=>{const rect=stage.getBoundingClientRect();return {x:Math.max(0,Math.min(shown!.document.settings.width,(event.clientX-rect.left)*shown!.document.settings.width/rect.width)),y:Math.max(0,Math.min(shown!.document.settings.height,(event.clientY-rect.top)*shown!.document.settings.height/rect.height))};};
    const pointContext=()=>JSON.stringify([state.buildId,state.generation,state.document.revision]);
    stage.addEventListener('pointerdown',event=>{
      if(!pointMode||locked()||!shown||event.button!==0||isCanvasOverlay(event.target))return;
      event.preventDefault();event.stopImmediatePropagation();skipMarkerClick=true;pointVersion=pointContext();
      markerPicker.begin(event,stage,{time:shown.time,anchor:pointAt(event)});
    },true);
    stage.addEventListener('pointermove',event=>{if(markerPicker.active){event.preventDefault();markerPicker.move(event,pointAt(event));}});
    stage.addEventListener('pointerup',event=>{
      if(!markerPicker.active)return;event.preventDefault();event.stopPropagation();
      if(locked()||pointVersion!==pointContext()){markerPicker.cancel();return;}
      const location=markerPicker.finish(event,pointAt(event));if(!location)return;
      if(!proMode)pointMode=false;updateWorkspace();editMarker(undefined,location.anchor);
    });
    stage.addEventListener('pointercancel',cancelPoint);
    stage.addEventListener('lostpointercapture',()=>{if(markerPicker.active)markerPicker.cancel();});
    stage.addEventListener('click',event=>{if(isCanvasOverlay(event.target))return;if(pointMode||skipMarkerClick){skipMarkerClick=false;event.preventDefault();event.stopImmediatePropagation();}},true);
    addEventListener('blur',blurPoint);
  }
  let wasLocked=false,wasRebuilding=false;
  function refresh(){
    const resume=wasLocked&&!locked();
    const readyAgain=wasRebuilding&&!rebuilding();wasRebuilding=rebuilding();
    if(!wasLocked&&locked()){parameterDraft=undefined;seekVersion++;activePreview?.renderer.invalidate(seekVersion);}
    wasLocked=locked();
    if(local)document.title=`${state.document.title??'MotionHarness'} · Standard`;
    if(locked())pause();
    if(parameterDraft&&!currentParameterDraft())parameterDraft=undefined;
    viewGestures?.update();
    if(rebuilding()&&activePreview)clearPreview();
    updateReceipt();if(resume||readyAgain)requestFrame();updatePlayback();updateWorkspace();
  }
  let disconnected=false;
  const unsubscribeProject=project.subscribe(()=>{
    const next=project.getSnapshot().state as typeof state|null;
    if(next&&next!==state){
      const changed=next.generation!==state.generation||next.document.revision!==state.document.revision;
      const audioChanged=JSON.stringify(next.document.audio)!==JSON.stringify(state.document.audio);
      const sameVisualDocument=audioChanged&&JSON.stringify({...next.document,audio:undefined,revision:undefined,timeMarkers:undefined})===JSON.stringify({...state.document,audio:undefined,revision:undefined,timeMarkers:undefined});
      const retain=audioChanged&&next.buildId===state.buildId&&next.generation===state.generation&&next.standardAudioMutable===true&&sameVisualDocument
        &&next.sourceCurrent&&!next.preparing&&!next.error&&shown?.document.revision===state.document.revision&&shown.generation===next.generation
        &&activePreview&&!activePreview.failed&&displayedTime===time&&!nativeVideoPlaying&&!exactFramePending&&!displayed.current?.draft;
      if(next.generation!==state.generation||audioChanged){audioCancellation.abort();audioCancellation=new AbortController();audio=undefined;}
      state=next;
      if(changed){
        parameterDraft=undefined;
        pause();previewRetried=false;setPreviewError('');delete main.dataset.previewError;seekVersion++;playback.dispatch({type:'configure',duration:state.document.settings.duration});
        if(retain){
          activePreview!.renderer.invalidate(seekVersion);shown=state;
          displayed.current={buildId:state.buildId,generation:state.generation,revision:state.document.revision,time:displayedTime,draft:false};
          fit();updateReceipt();
          void call('preview/ack',{...displayed.current}).catch(()=>{});
        }else requestFrame();
      }
    }
    const wasDisconnected=disconnected;disconnected=project.getSnapshot().connection==='disconnected';
    if(disconnected){parameterDraft=undefined;pause();}
    else if(wasDisconnected){previewRetried=false;requestFrame();}
    refresh();
  });
  const viewLimits=()=>({min:fitScale()*.5,max:fitScale()*2.5});
  const changeViewport=(operation:ViewportOperation)=>{
    const current=readViewport();if(!shown||!current)return;
    const next=applyViewportOperation(current,operation),box=safe(),{width,height}=shown.document.settings;
    zoom=next.scale/fitScale();
    pan={x:next.x-box.x-(box.width-width*next.scale)/2,y:next.y-box.y-(box.height-height*next.scale)/2};
    fit();updateWorkspace();
  };
  let spacePan=false;
  const onSpaceDown=(event:KeyboardEvent)=>{if(event.code==='Space'&&!(event.target instanceof HTMLTextAreaElement||event.target instanceof HTMLInputElement))spacePan=true;};
  const onSpaceUp=(event:KeyboardEvent)=>{if(event.code==='Space')spacePan=false;};
  const onSpaceBlur=()=>{spacePan=false;};
  addEventListener('keydown',onSpaceDown,true);addEventListener('keyup',onSpaceUp,true);addEventListener('blur',onSpaceBlur);
  viewGestures=createViewportGestures(area,{
    read:()=>({viewport:readViewport(),enabled:!closed&&Boolean(shown)&&!locked(),hand:hand||spacePan,limits:viewLimits()}),
    change:changeViewport,cancelEdit:()=>{},ownsKeyboard:event=>main.contains(event.target as Node),
    scene:domWorkScene,
  });
  let view3dDrag:{pointer:number;mode:'orbit'|'pan';x:number;y:number;moved:boolean}|undefined;
  let suppressView3dContextMenu=false;
  const enterView3D=()=>{
    if(!view3dSupported||locked())return false;
    hand=false;pointMode=false;view3dActive=true;
    if(!view3dPose)view3dPose=view3dAuthored?poseFromCamera(view3dAuthored):defaultView3DPose();
    fit();updateWorkspace();requestFrame();return true;
  };
  const exitView3D=()=>{
    if(!view3dActive)return;
    view3dActive=false;view3dPose=undefined;view3dDrag=undefined;
    fit();updateWorkspace();requestFrame();
  };
  const stopView3dDrag=()=>{
    if(!view3dDrag)return;
    if(area.hasPointerCapture?.(view3dDrag.pointer))area.releasePointerCapture(view3dDrag.pointer);
    view3dDrag=undefined;
  };
  area.addEventListener('pointerdown',event=>{
    if(isCanvasOverlay(event.target))return;
    const altOrbit=view3dSupported&&!locked()&&(event.altKey&&event.button===0||event.button===1&&!hand&&!spacePan);
    if(altOrbit&&!view3dActive)enterView3D();
    if(view3dActive&&!pointMode&&!hand&&!spacePan&&!locked()){
      if(event.button===0||event.button===1||event.button===2){
        const mode=event.button===2||event.shiftKey?'pan':'orbit';
        view3dDrag={pointer:event.pointerId,mode,x:event.clientX,y:event.clientY,moved:false};
        area.setPointerCapture?.(event.pointerId);
        event.preventDefault();
        return;
      }
    }
    if(!pointMode||event.button===1||spacePan||hand)viewGestures!.pointerDown(event);
  });
  area.addEventListener('pointermove',event=>{
    if(view3dDrag&&event.pointerId===view3dDrag.pointer&&view3dPose){
      const dx=event.clientX-view3dDrag.x,dy=event.clientY-view3dDrag.y;
      if(Math.hypot(dx,dy)>2)view3dDrag.moved=true;
      view3dDrag.x=event.clientX;view3dDrag.y=event.clientY;
      const box=stage.getBoundingClientRect();
      view3dPose=view3dDrag.mode==='pan'
        ?panPose(view3dPose,dx,dy,box.width||area.clientWidth,box.height||area.clientHeight)
        :orbitPose(view3dPose,dx,dy,box.width||area.clientWidth,box.height||area.clientHeight);
      updateWorkspace();requestFrame();
      return;
    }
    viewGestures!.pointerMove(event);
  });
  area.addEventListener('pointerup',event=>{
    if(view3dDrag&&event.pointerId===view3dDrag.pointer){
      if(event.button===2&&view3dDrag.moved)suppressView3dContextMenu=true;
      stopView3dDrag();
      return;
    }
    viewGestures!.pointerUp(event);
  });
  area.addEventListener('pointercancel',()=>{stopView3dDrag();viewGestures!.cancel();});
  area.addEventListener('lostpointercapture',()=>{stopView3dDrag();viewGestures!.cancel();});
  area.addEventListener('wheel',event=>{
    if(!view3dActive||!view3dPose||pointMode||hand||spacePan||locked()||isCanvasOverlay(event.target))return;
    event.preventDefault();event.stopImmediatePropagation();
    view3dPose=dollyPose(view3dPose,event.deltaY);
    updateWorkspace();requestFrame();
  },{passive:false,capture:true});
  area.addEventListener('contextmenu',event=>{
    if(suppressView3dContextMenu){suppressView3dContextMenu=false;event.preventDefault();event.stopImmediatePropagation();}
  },true);
  const sourceAction=async(path:string,body:Record<string,unknown>)=>{pause();await project.transport.flush();await call(path,{...preconditions(),...body});await project.refresh();};
  const exports=features.export?deferExportTask({request:call,transport:project.transport,read:()=>state,refresh:()=>project.refresh() as Promise<typeof state>,owner:client,artifactUrl:host.urls.exportArtifact}):undefined;
  const audioTracks=()=>runtime.audioSources(state.generation).then(sources=>resolveStandardAudioTracks(state.document.audio as Parameters<typeof resolveStandardAudioTracks>[0],sources));
  const loadAudio=async()=>{
    if(monitorMuted||!state.document.audio.length)return;
    if(audio)return audio;
    const generation=state.generation,signal=audioCancellation.signal;
    const tracks=await audioTracks();
    if(signal.aborted||state.generation!==generation)return;
    return audio=createStandardAudio(tracks,signal);
  };
  const managedTutorial = !!local && !!document.querySelector('meta[name="mh-studio-tutorial"][content="demo"]');
  const homeValue=local&&document.querySelector<HTMLMetaElement>('meta[name="mh-studio-home"]')?.content;
  const home=homeValue?new URL(homeValue,location.href):undefined;
  const tutorialUrl=home?.origin===location.origin?new URL('?tutorial=1',home):undefined;
  const openHome=async(url:URL)=>{pause();await workspace?.prepareProjectReopen();location.assign(url);};
  const navigate=(url:string)=>{recovery?.dispose();location.assign(url);};
  const publisher=features.projectFiles&&!managedTutorial?local?.createPublisher?.(call,navigate):undefined;
  const cloudReviewer=features.projectFiles&&!managedTutorial?local?.createCloudReviewer?.(call,navigate):undefined;
  const publishProject=publisher?()=>publisher(async()=>{pause();await workspace?.prepareArchive();}):undefined;
  const renderTopbarActions=local?.renderTopbarActions;
  workspace=mountStandardWorkspace(host.root,{area},{state,locked:locked(),disconnected:false,save:project.getSnapshot().save,previewError,operationError,zoom,hand,player,monitorMuted,pointMode,proMode,previewSettings,playbackMode,view3dSupported,view3dActive,view3dPose,view3dAuthored,view3dTrail,view3dShowTrajectory},{
    request:call,command:mutate,exports,exportIntegration:local?.exportIntegration,telemetry:local?.telemetry,track:project.transport.track,flushWrites:()=>project.transport.flush(),runtime,urls:host.urls,features,
    opening:features.agent&&!managedTutorial&&!restored&&(!local||new URLSearchParams(location.search).get('telemetry')!=='preview'),
    hostActions:local?local.renderHostActions?.({request:call,currentVersion:document.querySelector<HTMLMetaElement>('meta[name="mh-version"]')?.content??'',clientId:client,prepare:async()=>{pause();await workspace?.prepareProjectReopen();await project.transport.flush();},navigate}):host.hostActions,
    topbarActions:renderTopbarActions?({busy})=>renderTopbarActions({busy,publishProject,cloudReviewProject:cloudReviewer?()=>cloudReviewer(async()=>{pause();await workspace?.prepareArchive();}):undefined}):host.topbarActions,notice:host.notice,managedTutorial,
    onStartQuickStart:features.projectFiles&&!managedTutorial&&tutorialUrl?()=>void openHome(tutorialUrl).catch(failure):undefined,
    publishProject,
    acknowledgeWelcome:local&&document.querySelector('meta[name="mh-studio-welcome"][content="pending"]')?async()=>{
      const result=await call<{homeUrl?:string}>('studio/welcome/acknowledge',{}, {keepalive:true});
      if(managedTutorial){
        const destination=new URL(result.homeUrl??'?tab=community',home);
        if(destination.origin!==location.origin||destination.pathname!==home?.pathname)throw new Error('Invalid Studio homepage address');
        restoreTutorialHandoff(destination);
        location.replace(destination);
      }
    }:undefined,
    annotate:(x,y)=>{const bounds=stage.getBoundingClientRect();const inside=x>=bounds.left&&x<=bounds.right&&y>=bounds.top&&y<=bounds.bottom;editMarker(undefined,inside?{x:(x-bounds.left)*state.document.settings.width/bounds.width,y:(y-bounds.top)*state.document.settings.height/bounds.height}:undefined);},
    playback:controlPlayback,loadAudio,audioTracks,
    proMarker:active=>{if(active&&!features.agent)return;proMode=active;pointMode=active;hand=false;pause();updateWorkspace();},
    pointMarker:active=>{if(active&&!markersEnabled(features))return;cancelPoint();proMode=false;pointMode=active;hand=false;pause();fit();updateWorkspace();},
    rename:async title=>{pause();await mutate('rename',{title});},undoRedo:async operation=>{pause();clearParameterDraft(false);await mutate(operation,{});},
    startParameterEdit:pause,
    previewParameter,
    editParameter:(parameter,value)=>commitParameter('edit',{parameter,value}),
    tableParameter:(parameter,change)=>commitParameter('table',{parameter,...change}),
    resetParameter:parameter=>commitParameter('reset',{parameters:[{parameter}]}),
    clearParameterDraft:()=>clearParameterDraft(true),
    hasParameterDraft:()=>Boolean(currentParameterDraft()),
    checkpoint:label=>sourceAction('checkpoints/create',{label}),restore:id=>sourceAction('checkpoints/restore',{id}),seekHistory:id=>sourceAction('history/seek',{id}),
    preferences:async preferences=>{await call('studio/preferences',preferences);await project.refresh();},
    launch:async value=>{pause();await project.transport.flush();return call('project/launch',value);},
    downloadProject:()=>local?requestProjectDownload(`${local.api}/project/download`):Promise.reject(new Error('Project download is unavailable')),
    exportVideo:()=>{if(!features.export)return;pause();workspace?.openExport();},addMarker:()=>{proMode=false;pointMode=false;updateWorkspace();editMarker(undefined,undefined,false);},
    reopen:()=>recovery?recovery.reopen():local?Promise.resolve(location.assign(document.querySelector<HTMLMetaElement>('meta[name="mh-project-entry"]')?.content??local.base)):project.reconnect(),
    monitorMute:value=>{monitorMuted=value;writeMonitorMuted(value);updateWorkspace();},
    previewSettings:value=>{
      if(locked())return;
      const changed=value.doubleBuffered!==previewSettings.doubleBuffered||value.resolution!==previewSettings.resolution;
      previewSettings=value;savePreviewSettings(value);
      if(changed){previewRetried=false;seekVersion++;delete main.dataset.previewError;setPreviewError('');requestFrame();}
      updateWorkspace();
    },
    playbackMode:value=>{
      if(locked())return;
      playbackMode=value;
      try{localStorage.setItem(framePlaybackPreference,String(value==='sequential'));}catch{}
      if(syncNativeVideo())requestFrame();
      updateWorkspace();
    },
    setZoom:value=>{const clear=safe();changeViewport({type:'zoom',scale:fitScale()*value,anchor:{x:clear.x+clear.width/2,y:clear.y+clear.height/2},limits:viewLimits()});},fit:()=>{zoom=1;pan={x:0,y:0};fit();updateWorkspace();},hand:()=>{hand=!hand;if(hand&&view3dActive)exitView3D();pointMode=false;fit();updateWorkspace();},
    toggleView3D:()=>{if(view3dActive)exitView3D();else enterView3D();},
    resetView3D:exitView3D,
    toggleView3DTrajectory:()=>{view3dShowTrajectory=!view3dShowTrajectory;updateWorkspace();},
    snapView3DAxis:(axis:View3DAxis)=>{if(!view3dActive||!view3dPose)return;view3dPose=snapAxisPose(view3dPose,axis);updateWorkspace();requestFrame();},
    moveView3D:(forward:number,right:number,up:number)=>{if(!view3dActive||!view3dPose)return;view3dPose=movePose(view3dPose,forward,right,up);updateWorkspace();requestFrame();},
    setView3DPose:(pose:Viewport3DPose)=>{if(!view3dActive)return;view3dPose=pose;updateWorkspace();requestFrame();},
    fail:failure,
  },{playback,displayed,displayedAt});
  main=workspace.element;
  const readView:ProjectView['read']=()=>({revision:playback.read().revision,buildId:state.buildId,documentRevision:state.document.revision,generation:state.generation,projectType:'standard',locked:locked(),playback:playback.read().view,preview:{displayed:nativeVideoPlaying||exactFramePending ? undefined : displayed.current,error:main.dataset.previewError},standardView:{zoom,pan,monitorMuted}});
  const detachView=project.attachView({clientId:client,read:readView,cancelPlayback:pause,playbackFailed:error=>playback.failed(error),dispatch:async command=>{
    const op=command.operation;
    if(op.type==='project-transition'){
      if(op.phase==='prepare'){
        flushSync(()=>{(document.activeElement as HTMLElement|null)?.blur();});
        await workspace!.prepareProjectReopen();
        if(closed)return;
        if(locked())throw new Error(t('当前操作进行中，请完成后再切换工程。'));
        projectTransition=true;
      }else projectTransition=false;
      refresh();return;
    }
    if(locked()&&(op.type==='playback'||op.type==='timeline'))throw new Error('Studio controls are locked');
    if(op.type==='playback')controlPlayback(op.operation);
    else if(op.type==='timeline')workspace!.timelineOperation(op.operation);
    else throw new Error('This control requires Pro');
  }});
  refresh();requestFrame();
  const view3dKeys=new Set<string>();
  let view3dFlyFrame=0;
  const stopView3dFly=()=>{view3dKeys.clear();if(view3dFlyFrame){cancelAnimationFrame(view3dFlyFrame);view3dFlyFrame=0;}};
  const stepView3dFly=()=>{
    view3dFlyFrame=0;
    if(closed||!view3dActive||!view3dPose||!view3dKeys.size||locked())return;
    const boost=view3dKeys.has('shift')?2.4:1;
    const f=(view3dKeys.has('w')?1:0)-(view3dKeys.has('s')?1:0);
    const r=(view3dKeys.has('d')?1:0)-(view3dKeys.has('a')?1:0);
    const u=(view3dKeys.has('e')?1:0)-(view3dKeys.has('q')?1:0);
    if(f||r||u){
      view3dPose=movePose(view3dPose,f*0.35*boost,r*0.35*boost,u*0.35*boost);
      updateWorkspace();requestFrame();
    }
    view3dFlyFrame=requestAnimationFrame(stepView3dFly);
  };
  const keydown=(event:KeyboardEvent)=>{
    if(event.defaultPrevented||event.isComposing||event.altKey||locked()||closed||!main.isConnected)return;
    if(event.target instanceof Element&&event.target.closest('dialog,[role="dialog"],[role="menu"],[role="listbox"],input,textarea,[contenteditable="true"]'))return;
    if(event.ctrlKey||event.metaKey||workspace?.dialogsOpen())return;
    if(event.key==='Escape'){
      if(currentParameterDraft()){clearParameterDraft(true);return;}
      if(view3dActive){stopView3dFly();exitView3D();return;}
      if(markerPicker){markerPicker.cancel();if(proMode)return;if(pointMode){pointMode=false;updateWorkspace();}else workspace?.cancelPending();return;}
    }
    if(view3dActive&&view3dPose){
      const key=event.key.toLowerCase();
      if(key==='w'||key==='a'||key==='s'||key==='d'||key==='q'||key==='e'){
        event.preventDefault();
        view3dKeys.add(key);
        if(event.shiftKey)view3dKeys.add('shift');
        if(!view3dFlyFrame)view3dFlyFrame=requestAnimationFrame(stepView3dFly);
      }else if(key==='shift'){
        view3dKeys.add('shift');
      }
    }
  };
  const keyup=(event:KeyboardEvent)=>{
    const key=event.key.toLowerCase();
    if(view3dKeys.delete(key)&&!view3dKeys.size&&view3dFlyFrame){cancelAnimationFrame(view3dFlyFrame);view3dFlyFrame=0;}
  };
  addEventListener('keydown',keydown);
  addEventListener('keyup',keyup);
  addEventListener('blur',stopView3dFly);
  return {dispose(){
    if(closed)return;
    closed=true;stopView3dFly();local?.stopTelemetry();viewGestures?.dispose();recovery?.dispose();unsubscribeRecovery?.();cancelPoint();removeEventListener('blur',blurPoint);removeEventListener('keydown',onSpaceDown,true);removeEventListener('keyup',onSpaceUp,true);removeEventListener('blur',onSpaceBlur);removeEventListener('keydown',keydown);removeEventListener('keyup',keyup);removeEventListener('blur',stopView3dFly);removeEventListener('resize',displayChanged);resolution?.removeEventListener('change',displayChanged);pause();audioCancellation.abort();detachView();unsubscribeProject();unsubscribePlayback();
    if(local)project.dispose();
    workspace?.dispose();playback.dispose();void player.dispose();resize.disconnect();css.remove();retire(activePreview);activePreview=undefined;
  }};
}
