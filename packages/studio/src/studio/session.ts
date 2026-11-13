import {containsProjectTime} from './project-time-interval.js';
import {studioMarkerData} from './marker-data.js';
import {reconcileSelectedOccurrences,type AcceptedEdit} from './selection-occurrences.js';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import {resolveCompositionKeyframeSelection,type KeyframeSelection,type KeyframeReference} from '@motionharness/core/composition-keyframes';
import {createPlaybackController,type PlaybackOperation} from './playback.js';
import {createViewportState,applyViewportOperation,type ViewportOperation} from './viewport.js';
import {createTimelineState,applyTimelineOperation,type TimelineOperation} from './timeline.js';
export type MarkerSelection = {id:string;occurrenceTime?:number};
export type StudioOperation=
 |{type:'playback';operation:Exclude<PlaybackOperation,{type:'advance'|'configure'}>}
 |{type:'viewport';operation:ViewportOperation}
 |{type:'timeline';operation:Exclude<TimelineOperation,{type:'configure'}>}
 |{type:'layer-display';instanceId:string;visible:boolean}
 |{type:'marker-focus';instanceId?:string}
 |{type:'select';instances?:string[];keyframes?:KeyframeSelection;markers?:MarkerSelection[]};
export function createStudioSession(document:CompositionDocument,schema:CompositionSchema,buildId:string,playback:ReturnType<typeof createPlaybackController>){
 let viewport=createViewportState(),timeline=createTimelineState({...document.settings,width:document.settings.width});
 let hiddenTimelineInstances:string[]=[];
 let selection:{instances:string[];keys:KeyframeReference[];markers:MarkerSelection[]}={instances:[],keys:[],markers:[]},revision=0,closed=false;
 // Annotation intent is independent of the selection retained for editing.
 let markerInstanceId:string|undefined;
 const listeners=new Set<()=>void>();
 const occurrenceMemory=new Map<string,number>();let accepted:{revision:number;edit:AcceptedEdit}|undefined;let previousDocument=document;
 // Keep the timeline snapshot stable when only selection or viewport changes.
 let timelineSource=timeline,timelineSnapshot={...timeline,time:playback.read().view.time};
 const make=()=>{
  const view=playback.read().view;
  if(timelineSource!==timeline||timelineSnapshot.time!==view.time){timelineSource=timeline;timelineSnapshot={...timeline,time:view.time};}
  return {revision,buildId,documentRevision:document.revision,playback:view,viewport,timeline:timelineSnapshot,selection,hiddenTimelineInstances,markerInstanceId};
 };
 const freeze=<T,>(value:T):T=>{if(value&&typeof value==='object'&&!Object.isFrozen(value)){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
 let snapshot=freeze(make());
 let editorSnapshot=snapshot;
 const publish=(editor=true)=>{revision++;snapshot=freeze(make());if(editor)editorSnapshot=snapshot;for(const callback of listeners){try{callback();}catch{/* Observers cannot invalidate an applied command. */}}};
 const unsubscribe=playback.subscribe(()=>publish());
 return {
  read(){if(closed)throw new Error('Studio session is closed');return snapshot;},
  readEditor(){if(closed)throw new Error('Studio session is closed');return editorSnapshot;},
  subscribe(callback:()=>void){listeners.add(callback);return()=>{listeners.delete(callback);};},
  acceptEdit(revision:number,edit:AcceptedEdit){
   if(edit.body.expectedBuildId!==undefined&&edit.body.expectedBuildId!==buildId)return;
   if(document.revision===revision){selection={...selection,keys:reconcileSelectedOccurrences(previousDocument,document,schema,selection.keys,occurrenceMemory,edit)};publish();}
   else accepted={revision,edit};
  },
  sync(next:CompositionDocument,nextSchema:CompositionSchema,nextBuild:string){
   if(document===next&&schema===nextSchema&&buildId===nextBuild)return;
   const keys=buildId===nextBuild?reconcileSelectedOccurrences(document,next,schema,selection.keys,occurrenceMemory,accepted?.revision===next.revision?accepted.edit:undefined):selection.keys.map(({occurrenceTime,...key})=>key);accepted=undefined;
   if(buildId!==nextBuild)occurrenceMemory.clear();
   if(buildId!==nextBuild||markerInstanceId&&!next.instances[markerInstanceId])markerInstanceId=undefined;
   previousDocument=buildId===nextBuild?document:next;document=next;schema=nextSchema;buildId=nextBuild;hiddenTimelineInstances=hiddenTimelineInstances.filter(id=>Boolean(document.instances[id]));
   timeline=createTimelineState({...timeline,...document.settings,width:timeline.width});
   const {markers}=studioMarkerData(document,schema);
   const selectedMarkers=selection.markers.flatMap(ref=>{const marker=markers.find(m=>m.id===ref.id);return marker?[ref.occurrenceTime!==undefined&&marker.occurrences.some(hit=>containsProjectTime(hit,ref.occurrenceTime!))?ref:{id:ref.id}]:[];});
   selection={markers:selectedMarkers,instances:selection.instances.filter(id=>Boolean(document.instances[id])),keys:keys.filter(ref=>{try{resolveCompositionKeyframeSelection(document,{keys:[ref]},schema);return true;}catch{return false;}})};
   playback.dispatch({type:'configure',duration:document.settings.duration});publish();
  },
  dispatch(command:StudioOperation,expectedRevision?:number){
   if(closed)throw new Error('Studio session is closed');
   if(expectedRevision!==undefined&&expectedRevision!==revision)throw new Error('Studio state changed; inspect before retrying');
   switch(command.type){
    case 'playback':{
     const before=snapshot;
     if(!['play','pause','seek'].includes(command.operation?.type))throw new Error('Unsupported Studio playback command');
     // Seeking is an explicit positioning operation, so stop the single playback clock.
     if(command.operation.type==='seek'){
      if(!Number.isFinite(command.operation.time))throw new Error('Seek time must be finite');
      markerInstanceId=undefined;
      playback.dispatch({type:'pause'});
     }
     markerInstanceId=undefined;
     playback.dispatch(command.operation);if(snapshot===before&&snapshot.markerInstanceId!==markerInstanceId)publish();return snapshot;
    }
    case 'viewport':viewport=applyViewportOperation(viewport,command.operation);break;
    case 'timeline':{
     if(!['seek','step','zoom','scroll','fit','resize'].includes(command.operation?.type))throw new Error('Unsupported Studio timeline command');
     const next=applyTimelineOperation({...timeline,time:playback.read().view.time},command.operation);
     timeline=next;
     if(['seek','step'].includes(command.operation.type)){markerInstanceId=undefined;playback.dispatch({type:'pause'});playback.dispatch({type:'seek',time:next.time});}
     break;
    }
    case 'marker-focus':{
     if(command.instanceId!==undefined&&!document.instances[command.instanceId])throw new Error('Unknown marker focus instance');
     if(markerInstanceId===command.instanceId)return snapshot;
     markerInstanceId=command.instanceId;break;
    }
    case 'layer-display':{
     if(!document.instances[command.instanceId])throw new Error('Unknown timeline instance');
     hiddenTimelineInstances=command.visible?hiddenTimelineInstances.filter(id=>id!==command.instanceId):[...new Set([...hiddenTimelineInstances,command.instanceId])];break;
    }
    case 'select':{
     const instances=command.instances??[];
     if(!Array.isArray(instances)||instances.length>10000||instances.some(id=>typeof id!=='string'||!document.instances[id]))throw new Error('Unknown selected instance');
     if(command.keyframes&&Object.keys(command.keyframes).some(name=>name!=='keys'))throw new Error('Unknown keyframe selection field; select explicit keys');
     if(command.keyframes!==undefined&&(!command.keyframes||!Array.isArray(command.keyframes.keys)))throw new Error('Selection keys must be an array');
     const keys=command.keyframes?.keys.length?resolveCompositionKeyframeSelection(document,command.keyframes,schema):[];
     const markers=command.markers??[];
     if(!Array.isArray(markers))throw new Error('Selected markers must be an array');
     const available=markers.length?studioMarkerData(document,schema).markers:[];
     for(const ref of markers){const marker=available.find(m=>m.id===ref.id);if(!marker)throw new Error('Unknown selected marker');if(ref.occurrenceTime!==undefined&&(!Number.isFinite(ref.occurrenceTime)||!marker.occurrences.some(hit=>containsProjectTime(hit,ref.occurrenceTime!))))throw new Error('Choose a current marker occurrence');}
     selection={instances:[...new Set(instances)],keys,markers:markers.filter((ref,index)=>markers.findIndex(other=>other.id===ref.id&&other.occurrenceTime===ref.occurrenceTime)===index).map(ref=>({...ref}))};
     // Marker selection and save acknowledgements preserve the current intent.
     if(!markers.length){const owners=[...new Set(keys.length?keys.map(key=>key.instanceId):instances)];markerInstanceId=owners.length===1?owners[0]:undefined;}
     break;
    }
    default:throw new Error('Unknown Studio operation');
   }
   const geometryOnly=command.type==='timeline'&&['zoom','scroll','fit','resize'].includes(command.operation.type);
   publish(!geometryOnly);return snapshot;
  },
  dispose(){closed=true;unsubscribe();listeners.clear();},
 };
}
