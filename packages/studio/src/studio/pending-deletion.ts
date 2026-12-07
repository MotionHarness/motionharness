import type {CompositionDocument} from '@motionharness/core/composition';
import type {TimeMarker} from '@motionharness/sdk';

export function pendingLayerDeletions(document:CompositionDocument,owners:ReadonlyMap<string,string>):ReadonlyMap<string,TimeMarker> {
 const direct=new Map<string,TimeMarker>();
 for(const marker of Object.values(document.timeMarkers??{}))if(marker.intent?.kind==='delete-instance'&&marker.target?.kind==='instance')direct.set(marker.target.instanceId,marker);
 const result=new Map<string,TimeMarker>();
 if(!direct.size)return result;
 for(const id of Object.keys(document.instances))for(let at:string|undefined=id;at;at=owners.get(at)){
  const marker=direct.get(at);if(marker){result.set(id,marker);break;}
 }
 return result;
}
