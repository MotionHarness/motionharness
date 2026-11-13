import {expect,it,vi} from 'vitest';
import {defineAudioComponent,defineComponent,defineComposition,defineMediaComponent,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio,editCompositionVisibility} from '../src/composition/document.js';
import {createCompositionAudio,hasCompositionAudio} from '../src/composition/audio.js';

const asset={$asset:'a'.repeat(64),kind:'audio' as const,name:'voice.wav'};
function resources(){
 const samples=new Float32Array(48000).fill(.25);
 const buffer={sampleRate:48000,numberOfChannels:1,length:samples.length,duration:1,getChannelData:()=>samples} as unknown as AudioBuffer;
 return {audio:vi.fn(async()=>buffer)};
}
function nested(){
 const Sound=defineAudioComponent({id:'sound',asset});
 const Inner=defineComponent({id:'inner',parameters:{sound:field.component({label:'Voice',component:Sound})},component:()=>null});
 const Group=defineComponent({id:'group',parameters:{inner:field.component({label:'Inner',component:Inner})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{group:field.component({label:'Group',component:Group}),other:field.component({label:'Other',component:Sound})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'visibility',component:Root,width:100,height:100,fps:30,duration:1}));
 let document=createCompositionDocument(schema);
 const child=(owner:string,key:string)=>(document.instances[owner].values[key] as InstanceReference).$instance;
 const group=child(document.rootInstanceId,'group'),inner=child(group,'inner'),sound=child(inner,'sound'),other=child(document.rootInstanceId,'other');
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:inner,asset,expectedRevision:document.revision});
 return {schema,document,group,inner,sound,other,native:document.instances[inner].sounds![0].$instance};
}

it('mixes the same samples in the selected range without loading sounds outside their parent window',async()=>{
 const f=nested(),selected=resources();
 f.document.instances[f.group].timing.start=.2;
 const expected=await createCompositionAudio(f.document,f.schema,resources()).render(.1,.1);
 const mix=createCompositionAudio(f.document,f.schema,selected,{range:{start:.1,duration:.1}});
 expect(mix.instanceIds).toEqual([f.other]);
 expect((await mix.render(.1,.1)).channels).toEqual(expected.channels);
 expect(selected.audio).toHaveBeenCalledTimes(1);
});

it('uses the mixer clock at fractional clip edges and skips clips between two sample instants',async()=>{
 const f=nested(),rate=48000;
 f.document.instances[f.group].visible=false;
 const check=async(start:number,count:number,expectedReads:number)=>{
  const r=resources(),duration=count/rate,scope=createCompositionAudio(f.document,f.schema,r,{range:{start,duration}});
  const reference=await createCompositionAudio(f.document,f.schema,resources()).render(start,duration);
  expect((await scope.render(start,duration)).channels).toEqual(reference.channels);
  expect(r.audio).toHaveBeenCalledTimes(expectedReads);
 };
 f.document.instances[f.other].timing={start:.34,offset:0,duration:.58};
 // At this sum, (time - start) is still below the duration in the mixer.
 await check(.34+.58,3,1);
 f.document.instances[f.other].timing={start:.5,offset:0,duration:.25};
 await check(.75,3,0);
 f.document.instances[f.other].timing={start:.2+.25/rate,offset:0,duration:.25/rate};
 await check(.2,2,0);
});

it('keeps the final audible sample when a fractional selection spans multiple PCM blocks',async()=>{
 const f=nested(),r=resources(),rate=48000,start=.15,last=48266;
 f.document.settings.duration=2;
 f.document.instances[f.group].visible=false;
 f.document.instances[f.other].timing={start:(start+1)+(last-rate)/rate,offset:0,duration:.5};
 const reference=createCompositionAudio(f.document,f.schema,resources());
 const scoped=createCompositionAudio(f.document,f.schema,r,{range:{start,duration:(last+1)/rate,blockSamples:rate}});
 const secondBlock=(last-rate+1)/rate,expected=await reference.render(start+1,secondBlock);
 expect(expected.channels[0].at(-1)).toBeGreaterThan(0);
 expect((await scoped.render(start+1,secondBlock)).channels).toEqual(expected.channels);
 expect(r.audio).toHaveBeenCalledTimes(1);
});

it('hides declared and native sounds throughout a nested group while preserving sibling audio',async()=>{
 const f=nested(),r=resources(),before=structuredClone(f.document);
 const sibling=await createCompositionAudio(f.document,f.schema,r,{solo:new Set([f.other])}).render(.1,.01);
 const hidden=editCompositionVisibility(f.document,f.schema,{instanceId:f.group,visible:false,expectedRevision:f.document.revision});
 r.audio.mockClear();
 const output=createCompositionAudio(hidden,f.schema,r);
 expect(output.instanceIds).toEqual([f.other]);
 expect((await output.render(.1,.01)).channels).toEqual(sibling.channels);
 expect(r.audio).toHaveBeenCalledTimes(1);
 expect(f.document).toEqual(before);
 expect(hidden.instances[f.sound]).toEqual(before.instances[f.sound]);
 expect(hidden.instances[f.native]).toEqual(before.instances[f.native]);
});

it('skips decoding hidden sounds even when soloed and restores exact PCM when the group is shown',async()=>{
 const f=nested(),r=resources();
 f.document.instances[f.sound].values.muted=true;
 const original=await createCompositionAudio(f.document,f.schema,r).render(.1,.01);
 const hidden=editCompositionVisibility(f.document,f.schema,{instanceId:f.document.rootInstanceId,visible:false,expectedRevision:f.document.revision});
 r.audio.mockClear();expect(hasCompositionAudio(hidden,f.schema)).toBe(false);
 const output=createCompositionAudio(hidden,f.schema,r,{solo:new Set([f.native])});
 expect(output.instanceIds).toEqual([]);
 expect((await output.render(.1,.01)).channels.every(channel=>channel.every(value=>value===0))).toBe(true);
 expect(r.audio).not.toHaveBeenCalled();
 const shown=editCompositionVisibility(hidden,f.schema,{instanceId:hidden.rootInstanceId,visible:true,expectedRevision:hidden.revision});
 expect(hasCompositionAudio(shown,f.schema)).toBe(true);
 expect((await createCompositionAudio(shown,f.schema,r).render(.1,.01)).channels).toEqual(original.channels);
 expect(shown.instances[f.sound].values.muted).toBe(true);
});

it('hides linked video sound with its visual owner but keeps a detached sound under its new owner',async()=>{
 const Video=defineMediaComponent({id:'video',asset:{$asset:'b'.repeat(64),kind:'video',name:'clip.mp4'}});
 const Root=defineComponent({id:'root',parameters:{video:field.component({label:'Video',component:Video})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'linked-visibility',component:Root,width:100,height:100,fps:30,duration:1}));
 let document=createCompositionDocument(schema);
 const video=(document.instances[document.rootInstanceId].values.video as InstanceReference).$instance;
 document=editCompositionAudio(document,schema,{operation:'link-video',instanceId:video,expectedRevision:document.revision});
 const sound=document.instances[video].sounds![0].$instance,r=resources();
 const original=await createCompositionAudio(document,schema,r).render(.1,.01);
 expect(original.channels[0].some(value=>value!==0)).toBe(true);
 const hidden=editCompositionVisibility(document,schema,{instanceId:video,visible:false,expectedRevision:document.revision});
 r.audio.mockClear();
 expect(hasCompositionAudio(hidden,schema)).toBe(false);
 expect((await createCompositionAudio(hidden,schema,r).render(.1,.01)).channels[0].every(value=>value===0)).toBe(true);
 expect(r.audio).not.toHaveBeenCalled();
 const detached=editCompositionAudio(hidden,schema,{operation:'unlink-video',instanceId:sound,expectedRevision:hidden.revision});
 expect(hasCompositionAudio(detached,schema)).toBe(true);
 expect((await createCompositionAudio(detached,schema,r).render(.1,.01)).channels).toEqual(original.channels);
});
