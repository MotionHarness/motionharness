import {expect,it} from 'vitest';
import {createElement} from 'react';
import {defineAudioComponent,defineComponent,defineComposition,defineMediaComponent,discoverComposition,field,Instance,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio,editCompositionTimeRemap} from '../src/composition/document.js';
import {audioPlaybackIntervals,createCompositionAudio} from '../src/composition/audio.js';
function fixture(){
 const sound=defineAudioComponent({id:'range-sound',asset:{$asset:'a'.repeat(64),kind:'audio',name:'hit.wav'}});
 const root=defineComponent({id:'range-root',parameters:{sound:field.component({label:'Sound',component:sound})},component:({sound})=>createElement(Instance,{value:sound})});
 const composition=defineComposition({id:'range-scene',component:root,width:100,height:100,fps:30,duration:10});
 const schema=discoverComposition(composition),document=createCompositionDocument(schema),id=(document.instances[document.rootInstanceId].values.sound as InstanceReference).$instance;
 return {document,schema,id,composition};
}
it('ends at the real source end, including offset, rate, trim and inherited windows',async()=>{
 const f=fixture();expect(await audioPlaybackIntervals(f.document,f.schema,f.id,2)).toEqual([{start:0,end:2}]);
 Object.assign(f.document.instances[f.id],{timing:{start:1,offset:.25}});Object.assign(f.document.instances[f.id].values,{startFrom:.5,playbackRate:2});
 expect(await audioPlaybackIntervals(f.document,f.schema,f.id,2)).toEqual([{start:1,end:1.5}]);
});
it('projects source availability through the real parent speed and keeps visibility separate',async()=>{
 const f=fixture(),next=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:10,value:20}]},expectedRevision:0});
 next.instances[f.id].visible=false;const before=structuredClone(next);
 expect(await audioPlaybackIntervals(next,f.schema,f.id,2)).toEqual([{start:0,end:1}]);expect(next).toEqual(before);
});
it('keeps looped clips within their inherited window and excludes frozen audio',async()=>{
 const f=fixture();f.document.instances[f.id].values.loop=true;
 const next=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:1,value:1},{time:2,value:1},{time:10,value:9}]},expectedRevision:0});
 expect(await audioPlaybackIntervals(next,f.schema,f.id,2)).toEqual([{start:0,end:1},{start:2,end:10}]);
 const samples=new Float32Array(96000).fill(.25),resources={audio:async()=>({sampleRate:48000,numberOfChannels:1,duration:2,length:samples.length,getChannelData:()=>samples} as unknown as AudioBuffer)};
 const audio=createCompositionAudio(next,f.schema,resources);
 expect((await audio.render(.5,.01)).channels[0].some(x=>x!==0)).toBe(true);
 expect((await audio.render(1.5,.01)).channels[0].every(x=>x===0)).toBe(true);
});
it('uses actual animated media parameters at playback sample resolution',async()=>{
 const f=fixture();f.document.settings.duration=.02;
 f.document.instances[f.id].tracks.startFrom={keyframes:[{id:'from',time:0,value:0,easing:'linear'},{id:'to',time:.02,value:.04,easing:'linear'}]};
 const intervals=await audioPlaybackIntervals(f.document,f.schema,f.id,.03);
 expect(intervals).toEqual([{start:0,end:.01}]);
 const samples=new Float32Array(1440).fill(.25),resources={audio:async()=>({sampleRate:48000,numberOfChannels:1,duration:.03,length:samples.length,getChannelData:()=>samples} as unknown as AudioBuffer)};
 const chunk=await createCompositionAudio(f.document,f.schema,resources).render(0,.02);
 expect(chunk.channels[0].slice(0,480).every(value=>value!==0)).toBe(true);
 expect(chunk.channels[0].slice(480).every(value=>value===0)).toBe(true);
});
it('matches the mix for linked video with a held reverse clock or a shorter audio stream',async()=>{
 const video=defineMediaComponent({id:'clip',asset:{$asset:'b'.repeat(64),kind:'video',name:'clip.mp4'}});
 const root=defineComponent({id:'root',parameters:{clip:field.component({label:'Clip',component:video})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'linked',component:root,width:100,height:100,fps:30,duration:1}));
 let document=createCompositionDocument(schema);
 const id=(document.instances[document.rootInstanceId].values.clip as InstanceReference).$instance;
 document=editCompositionAudio(document,schema,{operation:'link-video',instanceId:id,expectedRevision:document.revision});
 const sound=document.instances[id].sounds![0].$instance,params=document.instances[id].values;
 Object.assign(params,{playbackRate:-1,startFrom:.25,loop:true});
 expect(await audioPlaybackIntervals(document,schema,sound,.5)).toEqual([{start:0,end:.25}]);
 Object.assign(params,{playbackRate:1,startFrom:0});
 const samples=new Float32Array(12000).fill(.25),resources={mediaDuration:()=>.5,audio:async()=>({sampleRate:48000,numberOfChannels:1,duration:.25,length:samples.length,getChannelData:()=>samples} as unknown as AudioBuffer)};
 const ranges=await audioPlaybackIntervals(document,schema,sound,{mediaDuration:.5,audioDuration:.25});
 expect(ranges).toEqual([{start:0,end:.25},{start:.5,end:.75}]);
 const channel=(await createCompositionAudio(document,schema,resources).render(0,1)).channels[0];
 expect(channel.every((sample,i)=>(sample!==0)===ranges.some(({start,end})=>i/48000>=start&&i/48000<end))).toBe(true);
});
