import {expect,it} from 'vitest';
import {createElement} from 'react';
import {defineAudioComponent,defineMediaComponent,defineComponent,defineComposition,discoverComposition,field,Instance,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio,editCompositionTimeRemap,compositionTimeRanges} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {audioReparentOperation,audioReparentReason,audioOwnerChoices} from '../src/studio/audio-ownership.js';
function fixture(){
 const sound=defineAudioComponent({id:'owner-sound',asset:{$asset:'a'.repeat(64),kind:'audio',name:'hit.wav'}});
 const group=defineComponent({id:'owner-group',parameters:{voice:field.component({label:'Code sound',component:sound})},component:({voice})=>createElement(Instance,{value:voice})});
 const root=defineComponent({id:'owner-root',parameters:{group:field.component({label:'Scene',component:group})},component:({group})=>createElement(Instance,{value:group})});
 const composition=defineComposition({id:'owner-scene',component:root,width:100,height:100,fps:30,duration:10}),schema=discoverComposition(composition);
 let document=createCompositionDocument(schema);const owner=(document.instances[document.rootInstanceId].values.group as InstanceReference).$instance,code=(document.instances[owner].values.voice as InstanceReference).$instance;
 document.instances[owner].timing={start:2,offset:.5};
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:owner,asset:{$asset:'a'.repeat(64),kind:'audio',name:'hit.wav'},timeSpace:'parent',start:1,duration:2,expectedRevision:document.revision});
 const id=document.instances[owner].sounds![0].$instance;return {document,schema,id,owner,code};
}
it('uses the same project-preserving reparent command and retains source clock/keyframes',()=>{
 const f=fixture(),before=compositionTimeRanges(f.document,f.schema).get(f.id)!;
 expect(audioReparentReason(f.document,f.schema,f.id,f.document.rootInstanceId)).toBeUndefined();
 const next=applyCompositionBatch(f.document,f.schema,{operations:[audioReparentOperation(f.id,f.document.rootInstanceId)],expectedRevision:f.document.revision});
 expect(compositionTimeRanges(next,f.schema).get(f.id)!.start).toBe(before.start);
 expect(next.instances[f.id].values).toEqual(f.document.instances[f.id].values);
 expect(next.instances[f.owner].sounds??[]).toEqual([]);
});
it('explains code-defined, video-bound and unsupported parent-clock moves without altering the document',()=>{
 const f=fixture(),before=structuredClone(f.document);
 expect(audioReparentReason(f.document,f.schema,f.code)).toContain('创作代码');
 const retimed=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.owner,remap:{keyframes:[{time:0,value:0},{time:8,value:16}]},expectedRevision:f.document.revision});
 expect(audioReparentReason(retimed,f.schema,f.id,retimed.rootInstanceId)).toContain('时间关系');
 expect(audioOwnerChoices(retimed,f.schema,f.id).find(item=>item.id===retimed.rootInstanceId)?.reason).toContain('时间关系');
 expect(f.document).toEqual(before);
});

it('keeps actual video-bound sound owned by the video and explains disabled movement',()=>{
 const video=defineMediaComponent({id:'video-owner',asset:{$asset:'b'.repeat(64),kind:'video',name:'video.mp4'}});
 const root=defineComponent({id:'video-root',parameters:{clip:field.component({label:'Clip',component:video,timing:{start:1,duration:3}})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'video-scene',component:root,width:100,height:100,fps:30,duration:5}));
 let document=createCompositionDocument(schema);const owner=(document.instances[document.rootInstanceId].values.clip as InstanceReference).$instance;
 document=editCompositionAudio(document,schema,{operation:'link-video',instanceId:owner,expectedRevision:0});const id=document.instances[owner].sounds![0].$instance;
 expect(audioReparentReason(document,schema,id)).toContain('视频绑定');
 expect(audioOwnerChoices(document,schema,id).every(item=>Boolean(item.reason))).toBe(true);
});
