import {createContext,useContext,type ReactNode} from 'react';
import type {MarkerTarget,MarkerUpdate,MarkerAnchor} from '@motionharness/sdk';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerSelection} from './session.js';
import type {StudioRequest} from './transport.js';
import type {PendingMarkerSave} from './useMarkerNotes.js';
import {AgentHookProvider} from '../components/workspace/agent-hooks.js';
import {markersEnabled,useStudioFeatures} from './studio-features.js';

export type MarkerLocation={intent?:import('@motionharness/sdk').ProEditIntent;target?:MarkerTarget;candidateTarget?:MarkerTarget;anchor?:MarkerAnchor;time?:number};
export type AiMarkerServices={
 request?:StudioRequest;
 active:boolean;locked:boolean;markers:readonly ListedTimeMarker[];selected:readonly MarkerSelection[];
 pendingSaves?:ReadonlyMap<string,PendingMarkerSave>;
 creationColor?:string;
 markerAgentDecides?:boolean;
 setMarkerAgentDecides?(enabled:boolean):Promise<void>;
 showCanvas:boolean;showTimeline:boolean;setShowCanvas(value:boolean):void;setShowTimeline(value:boolean):void;
 add(location:MarkerLocation,anchor?:DOMRect):Promise<void>;
 select(id:string,time?:number,toggle?:boolean):void;
 setSelected?(selection:MarkerSelection[]):void;
 open(id:string,anchor:DOMRect,mode?:'hover'|'pin'):void;
 leave():void;commit(updates:MarkerUpdate[],revision:number):Promise<unknown>;error(message:string):void;
 manage():void;
 editingSketchId?:string;
 editSketch?(id:string):void;
};
const Context=createContext<AiMarkerServices|null>(null);
export function AiMarkerProvider({value,projectDirectory,children,agentHook=true}:{value:AiMarkerServices;projectDirectory?:string;children:ReactNode;agentHook?:boolean}){
 const features=useStudioFeatures(),enabled=markersEnabled(features);
 return <Context.Provider value={enabled?value:null}><AgentHookProvider request={features.agent&&agentHook?value.request:undefined} projectDirectory={projectDirectory}>{children}</AgentHookProvider></Context.Provider>;
}
export function useAiMarkers(){return useContext(Context);}
export function markerTargetIdentity(target?:MarkerTarget):string{
 if(!target)return '';
 if(target.kind==='timing')return JSON.stringify(['timing',target.instanceId,target.channel]);
 return target.kind==='component'?JSON.stringify(['component',target.componentId]):target.kind==='instance'?JSON.stringify(['instance',target.instanceId]):
  JSON.stringify(['parameter',target.instanceId,target.parameter,target.effectId,target.name,target.rowId,target.column]);
}
export function sameMarkerFrame(a:number,b:number,fps:number){return Math.floor(a*fps+1e-7)===Math.floor(b*fps+1e-7);}
