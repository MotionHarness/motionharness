import {useMemo} from 'react';
import type {AuthorComputed} from './work-runtime.js';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers} from '@motionharness/core/composition-markers';
import {studioMarkerData,markerTimelineLane,markerLayerInstanceId} from './marker-data.js';
import {instanceTree} from './instance-tree.js';
import type {ProDestination} from './pro-navigation.js';
import {TimeMarkerLane} from '../components/markers/deferred.js';
import type {TimelineGeometry} from '../components/timeline/TimelineRanges.js';
import type {TimelineViewSource} from './TimelineView.js';
import type {createStudioSession,MarkerSelection} from './session.js';
import {createMarkerDragModel} from './marker-drag.js';
import type {AiMarkerServices} from './ai-markers.js';
import {useMarkerInteraction} from './useMarkerInteraction.js';

type Options = {
  contextKey?:string; document:CompositionDocument; schema:CompositionSchema;
  hiddenTimelineInstances?:readonly string[];
  composition?:AuthorComputed;
  session:ReturnType<typeof createStudioSession>; selected:readonly MarkerSelection[];
  locked:boolean; label:string; enabled?:boolean;
  reveal?(target:ProDestination,time?:number):void;
  pause():void; seek(time:number):void; error(message:string):void;
  command(body:Record<string,unknown>):Promise<{document:CompositionDocument}>;
  draft?:{time:number;number?:number;color?:string};
  pendingMarkers?:readonly import('@motionharness/core/composition-markers').ListedTimeMarker[];
  open?:AiMarkerServices['open'];
};
const noHiddenInstances:readonly string[]=[];
const noPendingMarkers:NonNullable<Options['pendingMarkers']>=[];
export function useProMarkerInteraction({contextKey,document,schema,composition,session,selected,locked,label,pause,seek,error,command,reveal,enabled=true}:Omit<Options,'draft'|'pendingMarkers'|'open'|'hiddenTimelineInstances'>) {
  return useMarkerInteraction({document,buildId:session.read().buildId,contextKey:contextKey??document.rootInstanceId,
    model:{list:document=>studioMarkerData(document,schema),
      update:(document,markers)=>editCompositionMarkers(document,schema,{operation:'upsert',markers,expectedRevision:document.revision}),
      drag:(document,selection,mode)=>createMarkerDragModel(document,schema,selection,composition,mode)},
    selection:{read:()=>session.read().selection.markers,write:markers=>{const selection=session.read().selection;session.dispatch({type:'select',instances:[...selection.instances],keyframes:{keys:selection.keys},markers});}},
    selected,locked,enabled,label,pause,seek,getTime:()=>session.read().playback.time,error,command,
    onCreate:(marker,location,at)=>{if(marker.intent?.kind==='pro-edit')return;const instanceId=markerLayerInstanceId(marker);if(instanceId&&document.instances[instanceId])reveal?.({instanceId,...(location.target?.kind==='parameter'?{parameter:location.target.parameter}:{})},at);},
  });
}

export function useTimeMarkerLanes(marker:ReturnType<typeof useProMarkerInteraction>,{draft,pendingMarkers=noPendingMarkers,open,contextKey,document,schema,session,locked,pause,seek,command,reveal,enabled=true,hiddenTimelineInstances=noHiddenInstances}:Pick<Options,'draft'|'pendingMarkers'|'open'|'contextKey'|'document'|'schema'|'session'|'locked'|'pause'|'seek'|'command'|'reveal'|'enabled'|'hiddenTimelineInstances'>) {
  const {displaySelection,showTimeline,selectMarker,showMarker,leaveMarker,drag,moving,markerCreation}=marker;
  const timeMarkers=useMemo(()=>pendingMarkers.length?[...marker.timeMarkers,...pendingMarkers.filter(item=>!document.timeMarkers?.[item.id])]:marker.timeMarkers,[marker.timeMarkers,pendingMarkers,document]);
  const displayMarkers=useMemo(()=>pendingMarkers.length?[...marker.displayMarkers,...pendingMarkers.filter(item=>!document.timeMarkers?.[item.id])]:marker.displayMarkers,[marker.displayMarkers,pendingMarkers,document]);
  const markerLanes=useMemo(()=>{
    const lanes=new Map<string|undefined,typeof timeMarkers>(),ruler:typeof timeMarkers=[];
    for(const item of displayMarkers){if(item.start===undefined)continue;ruler.push(item);const id=markerTimelineLane(document,item);if(id){const lane=lanes.get(id)??[];lane.push(item);lanes.set(id,lane);}}
    lanes.set(undefined,ruler);return lanes;
  },[displayMarkers,document.rootInstanceId,document.instances]);
  const layerNames=useMemo(()=>{const names=new Map<string,string>();const visit=(node:ReturnType<typeof instanceTree>)=>{names.set(node.id,node.label);node.children.forEach(visit);};if(enabled)visit(instanceTree(document,schema));return names;},[enabled,document,schema]);
  const emptyLane=useMemo(()=>[] as typeof timeMarkers,[]);
  const compactMarkers=useMemo(()=>displayMarkers.filter(marker=>marker.start!==undefined&&marker.origin!=='agent'),[displayMarkers]);
  const addFocusedMarker=()=>{const {markerInstanceId,playback}=session.read();return marker.addMarker({time:playback.time,...(markerInstanceId?{target:{kind:'instance' as const,instanceId:markerInstanceId}}:{})});};
  const timelineSource=useMemo<Pick<TimelineViewSource,'read'|'dispatch'>>(()=>({
    read:()=>session.read().timeline,
    dispatch:operation=>{session.dispatch({type:'timeline',operation});},
  }),[session]);
  const nextDraftNumber=Math.max(Number((document as {markerSequence?:number}).markerSequence??0),...timeMarkers.map(item=>item.number??0))+1;
  const resolvedDraft=draft?{...draft,number:draft.number??nextDraftNumber,color:draft.color??marker.creationColor}:undefined;
  const renderMarkers=(markers:typeof timeMarkers,view:TimelineGeometry,resolveOverlaps:boolean,timeline?:typeof timelineSource)=>
    enabled?<TimeMarkerLane visible={showTimeline} draft={resolveOverlaps?resolvedDraft:undefined} fps={document.settings.fps} markers={markers} view={view} selected={displaySelection}
      layerNames={layerNames} revealLayer={reveal} timeline={timeline}
      select={selectMarker} open={open??showMarker} leave={leaveMarker} drag={drag} locked={locked||moving||Boolean(markerCreation)} resolveOverlaps={resolveOverlaps}
      revision={document.revision} contextKey={contextKey} types={marker.data.types} command={command} seek={at=>{pause();seek(at);}}/>:null;
  const renderMarkerLane = (view:TimelineGeometry, instanceId?:string,visible?:ReadonlySet<string>,includeHidden=false) =>{
    if(!showTimeline)return <></>;
    const hidden=instanceId!==undefined&&((visible&&!visible.has(instanceId))||!includeHidden&&hiddenTimelineInstances.includes(instanceId));
    return renderMarkers(hidden?emptyLane:markerLanes.get(instanceId)??emptyLane,view,instanceId===undefined,timelineSource);
  };
  const renderCompactMarkers=(view:TimelineGeometry)=>renderMarkers(compactMarkers,view,true);
  return {...marker,timeMarkers,displayMarkers,addFocusedMarker,renderMarkerLane,renderCompactMarkers,
    renderProjectMarkers:showTimeline&&(draft||timeMarkers.some(marker=>marker.start!==undefined))?(view:TimelineGeometry,visible?:ReadonlySet<string>)=>renderMarkerLane(view,undefined,visible):undefined};
}

export function useTimeMarkers(options:Options) {
  return useTimeMarkerLanes(useProMarkerInteraction(options),options);
}
