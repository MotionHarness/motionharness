import type {TimeMarker,MarkerUpdate,MarkerCompletion,MarkerContext,CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument,ProjectTimeInterval} from './document.js';
import {kernelCall,kernelEdit} from './edit-kernel.js';
import type {StandardState} from '../standard/viewport.js';
export type {TimeMarker,MarkerUpdate,MarkerTarget,MarkerCompletion,MarkerAnchor,MarkerSketch,MarkerSketchItem,MarkerSketchPoint} from '@motionharness/sdk';
export * from './marker-sketch.js';
export type ListedTimeMarker=TimeMarker&{stale:boolean;occurrences:ProjectTimeInterval[];projectionError?:string;targetStatus?:'valid'|'missing';targetInfo?:MarkerContext;targetError?:string};
export type MarkerHistoryEntry=Pick<TimeMarker,'label'|'notes'|'kind'|'anchor'|'sketch'|'attachments'|'screenshot'>&{
 markerId:string;
 requestVersion:number;
 number:number;
 color:string;
 completedAt:number;
 summary?:string;
 position?:ProjectTimeInterval;
 targetName?:string;
 instanceId?:string;
 canvasSize?:{width:number;height:number};
};
export type MarkerHistoryDocument={recordMarkerHistory?:boolean;markerHistory?:Record<string,MarkerHistoryEntry>};
export type CompositionMarkerData={markers:ListedTimeMarker[];types:Record<string,string>};
export function listStandardMarkerData(document:StandardState['document'],schema:StandardState['schema']):CompositionMarkerData{
 return kernelCall<CompositionMarkerData>({operation:'markers',document,schema,request:{}});
}
export function editStandardMarkers(document:StandardState['document'],schema:StandardState['schema'],markers:MarkerUpdate[]):StandardState['document']{
 return kernelCall({operation:'mutate',command:'markers',document,schema,request:{operation:'upsert',markers,expectedRevision:document.revision}});
}
export function editCompositionMarkers(document:CompositionDocument,schema:CompositionSchema,request:{expectedRevision:number;types?:Record<string,string|null>}&(
 {operation:'upsert';markers:readonly MarkerUpdate[]}|{operation:'remove';ids:readonly string[]}|{operation:'replace';ids:readonly string[];markers:readonly MarkerUpdate[]}|{operation:'complete';completions:readonly MarkerCompletion[]}
)):CompositionDocument{return kernelEdit('markers',document,schema,request);}
export function listCompositionMarkers(document:CompositionDocument,schema:CompositionSchema,request:{instanceId?:string;kind?:string}={}):ListedTimeMarker[]{
 return listCompositionMarkerData(document,schema,request).markers;
}
export function listCompositionMarkerData(document:CompositionDocument,schema:CompositionSchema,request:{instanceId?:string;kind?:string}={}):CompositionMarkerData{
 return kernelCall<CompositionMarkerData>({operation:'markers',document,schema,request});
}
export function listCompositionMarkerTypes(document:CompositionDocument,schema:CompositionSchema):Record<string,string>{return listCompositionMarkerData(document,schema).types;}
