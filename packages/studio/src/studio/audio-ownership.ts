import {compositionAudioReparentCapabilities,compositionInstanceOwners,compositionInstanceNames,type CompositionDocument} from '@motionharness/core/composition';
import {type CompositionOperation} from '@motionharness/core/composition-commands';
import type {CompositionSchema} from '@motionharness/sdk';
export function audioReparentOperation(instanceId:string,ownerId:string):CompositionOperation {
 return {type:'audio',operation:'reparent',instanceId,ownerId,preserve:'project'};
}
const capabilities=new WeakMap<CompositionDocument,{schema:CompositionSchema;items:Map<string,ReturnType<typeof compositionAudioReparentCapabilities>>}>();
function reparentCapabilities(document:CompositionDocument,schema:CompositionSchema,id:string){
 let context=capabilities.get(document);if(!context||context.schema!==schema){context={schema,items:new Map()};capabilities.set(document,context);}
 let result=context.items.get(id);if(!result){result=compositionAudioReparentCapabilities(document,schema,id);context.items.set(id,result);}return result;
}
/** Capability and commit share the kernel's project-preserving clock conversion. */
export function audioReparentReason(document:CompositionDocument,schema:CompositionSchema,id:string,ownerId?:string):string|undefined {
 const capability=reparentCapabilities(document,schema,id),reason=capability.reason??capability.destinations[ownerId??document.rootInstanceId]?.reason;
 if(reason==='video-binding')return '这段声音与视频绑定，不能单独更改所属组。';
 if(reason==='source-owned')return '这段声音的归属由创作代码定义，暂不支持在界面中移组。';
 if(reason||!capability.destinations[ownerId??document.rootInstanceId])return '当前时间关系不支持在保留工程位置的同时移组。';
 return undefined;
}
export function audioOwnerChoices(document:CompositionDocument,schema:CompositionSchema,id:string){
 const owners=compositionInstanceOwners(document,schema),names=compositionInstanceNames(document,schema),current=owners.get(id);
 return Object.keys(document.instances).filter(owner=>owner!==current&&owner!==document.cameraInstanceId&&!schema.components[document.instances[owner].componentId].audio).map(owner=>({id:owner,label:owner===document.rootInstanceId?'工程音频':names.get(owner)??owner,reason:audioReparentReason(document,schema,id,owner)}));
}
export function audioOwnerLabel(document:CompositionDocument,schema:CompositionSchema,id:string){
 const owner=compositionInstanceOwners(document,schema).get(id);
 return owner===document.rootInstanceId?'工程音频':compositionInstanceNames(document,schema).get(owner??'')??owner??'工程音频';
}
