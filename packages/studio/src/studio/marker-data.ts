import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import {listCompositionMarkerData,type CompositionMarkerData,type ListedTimeMarker} from '@motionharness/core/composition-markers';

export function markerLayerInstanceId(marker:ListedTimeMarker):string|undefined{
 return marker.timeSpace==='source'?marker.source.instanceId:marker.target&&marker.target.kind!=='component'?marker.target.instanceId:undefined;
}

/** Layer copies use the same owner for rendering and hit-testing. */
export function markerTimelineLane(document:CompositionDocument,marker:ListedTimeMarker,hidden:readonly string[]=[],visible?:ReadonlySet<string>):string|undefined{
 if(marker.timeSpace==='object')return;
 const id=markerLayerInstanceId(marker);
 return id&&id!==document.rootInstanceId&&document.instances[id]&&!hidden.includes(id)&&(!visible||visible.has(id))?id:undefined;
}

// A saved document (or an immutable drag draft) has one annotation projection.
// Share it between lanes, selection and the editor instead of repeatedly
// serializing the complete composition into the editing kernel.
const cache=new WeakMap<CompositionDocument,WeakMap<CompositionSchema,{revision:number;data:CompositionMarkerData}>>();
export function studioMarkerData(document:CompositionDocument,schema:CompositionSchema):CompositionMarkerData{
 let schemas=cache.get(document);
 if(!schemas){schemas=new WeakMap();cache.set(document,schemas);}
 const hit=schemas.get(schema);
 if(hit?.revision===document.revision)return hit.data;
 const data=listCompositionMarkerData(document,schema);
 schemas.set(schema,{revision:document.revision,data});
 return data;
}
