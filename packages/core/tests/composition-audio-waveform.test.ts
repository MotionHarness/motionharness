import {expect,it,vi} from 'vitest';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio,editCompositionTimeRemap} from '../src/composition/document.js';
import {mappedAudioPeaks,audioWaveformLevels,readAudioWaveform,audioSourceWaveform,canReadAudioSourceWaveform,createAudioWaveformReader} from '../src/composition/audio-waveform.js';
function fixture(computed=false){
 const asset={$asset:'a'.repeat(64),kind:'audio' as const,name:'test.wav'},Base=defineAudioComponent({id:'sound',asset});
 const Sound=defineComponent({id:'wave',parameters:Base.definition.parameters,audio:Base.definition.audio,...(computed?{computed:{speed:{parameter:'playbackRate',evaluate:(_values:unknown,{time}:{time:number})=>1-time}}}:{}),component:()=>null});
 const composition=defineComposition({id:'waveform',component:Sound,width:100,height:100,duration:1,fps:30}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const samples=new Float32Array(48000),buffer={sampleRate:48000,numberOfChannels:1,length:samples.length,duration:1,getChannelData:()=>samples} as unknown as AudioBuffer;
 return {samples,document,schema,composition,id:document.rootInstanceId,resources:{audio:async()=>buffer,prepare:async()=>{}}};
}
it('keeps shared original peaks available when one consumer cancels',async()=>{
 const f=fixture(),buffer=await f.resources.audio(),controller=new AbortController();
 let resume!:()=>void,now=0;
 const clock=vi.spyOn(performance,'now').mockImplementation(()=>now+=5);
 const postTask=vi.fn().mockImplementationOnce(()=>new Promise<void>(resolve=>{resume=resolve;})).mockResolvedValue(undefined);
 vi.stubGlobal('scheduler',{postTask});
 try{
  const cancelled=audioSourceWaveform(buffer,controller.signal),remaining=audioSourceWaveform(buffer);
  const rejection=expect(cancelled).rejects.toMatchObject({name:'AbortError'});
  controller.abort();resume();
  await rejection;
  const waveform=await remaining;
  expect(waveform.length).toBe(buffer.length);
  expect((await audioSourceWaveform(buffer)).levels).toBe(waveform.levels);
 }finally{clock.mockRestore();vi.unstubAllGlobals();}
});
it('aggregates cached sample peaks at different zooms without leaking neighboring transients',async()=>{
 const peaks=new Float32Array(1024*2);peaks[100*2]=-.8;peaks[100*2+1]=.6;peaks[511*2+1]=1;
 const data=await audioWaveformLevels(peaks,0,1);
 expect([...readAudioWaveform(data,0,1,1)]).toEqual([expect.closeTo(-.8,6),1]);
 expect([...readAudioWaveform(data,101/1024,110/1024,1)]).toEqual([0,0]);
 expect([...readAudioWaveform(data,100/1024,101/1024,1)]).toEqual([expect.closeTo(-.8,6),expect.closeTo(.6,6)]);
 expect([...readAudioWaveform(data,1,2,20)]).toEqual(new Array(40).fill(0));
});
it('queries original peaks with exact edges through cuts, volume, reverse rate and looping',async()=>{
 const f=fixture(),buffer=await f.resources.audio();
 f.samples[100]=.8;f.samples[9000]=-.7;f.samples[26000]=.9;
 const original=buffer,waveform=await audioSourceWaveform(original);
 const instance=f.document.instances[f.id];instance.timing={start:.2,offset:.1,duration:.7};instance.values.startFrom=.8;instance.values.playbackRate=-1;instance.values.loop=true;instance.values.volumeDb=-6;
 expect(canReadAudioSourceWaveform(f.document,f.schema,f.id)).toBe(true);
 const read=createAudioWaveformReader(f.document,f.schema,f.id,waveform,original,f.composition);
 for(const [start,end,width] of [[0,1,100],[.31,.32,1],[.7,.8,500]]){
  const reference=await mappedAudioPeaks(f.document,f.schema,f.id,{prepare:async()=>{},audio:async()=>original},start,end,width,f.composition);
  expect([...read(start,end,width)]).toEqual([...reference]);
 }
 const straight=fixture(),plain=await audioSourceWaveform(original),plainRead=createAudioWaveformReader(straight.document,straight.schema,straight.id,plain,original,straight.composition);
 expect(plainRead(101/48000,110/48000,1)).toEqual(new Float32Array(2));
 expect(plainRead(100/48000,101/48000,1)[1]).toBeCloseTo(.8,6);
 expect((await audioSourceWaveform(original)).levels).toBe(waveform.levels);
});
it('keeps computed gain, authored fades, automation and ancestor time maps on the exact path',()=>{
 const f=fixture();expect(canReadAudioSourceWaveform(f.document,f.schema,f.id)).toBe(true);
 f.document.instances[f.id].values.fadeIn=.2;expect(canReadAudioSourceWaveform(f.document,f.schema,f.id)).toBe(false);
 f.document.instances[f.id].values.fadeIn=0;f.document.instances[f.id].tracks.volumeDb={keyframes:[{id:'gain',time:0,value:-6,easing:'linear'}]};
 expect(canReadAudioSourceWaveform(f.document,f.schema,f.id)).toBe(false);
 delete f.document.instances[f.id].tracks.volumeDb;f.document.instances[f.id].timeRemap={keyframes:[{id:'hold',time:0,value:0,easing:'linear'}]};
 expect(canReadAudioSourceWaveform(f.document,f.schema,f.id)).toBe(false);
 const computed=fixture(true);expect(canReadAudioSourceWaveform(computed.document,computed.schema,computed.id)).toBe(false);
});
it('keeps cached data consistent with authored volume automation and reverse clocks',async()=>{
 const f=fixture();f.samples.fill(.5);
 f.document.instances[f.id].tracks.volumeDb={keyframes:[{id:'quiet',time:0,value:-6,easing:'linear'},{id:'loud',time:1,value:0,easing:'linear'}]};
 const doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.id,expectedRevision:0,remap:{keyframes:[{time:0,value:1},{time:1,value:0}]}});
 const whole=await mappedAudioPeaks(doc,f.schema,f.id,f.resources,0,1,48000,f.composition),cached=await audioWaveformLevels(whole,0,1);
 for(const at of [.1,.3,.7]){
  const exact=await mappedAudioPeaks(doc,f.schema,f.id,f.resources,at,at+1/48000,1,f.composition);
  const reused=readAudioWaveform(cached,at,at+1/48000,1);expect(reused[1]).toBeCloseTo(exact[1],5);
 }
});
it('provides provisional feedback for gain automation and media reversals while exact peaks retain sample semantics',async()=>{
 const f=fixture();f.samples.fill(.5);
 const instance=f.document.instances[f.id];instance.tracks.volumeDb={keyframes:[{id:'a',time:0,value:-6,easing:'linear'},{id:'b',time:1,value:0,easing:'linear'}]};
 instance.tracks.playbackRate={keyframes:[{id:'a',time:0,value:1.2,easing:'linear'},{id:'b',time:1,value:.2,easing:'linear'}]};
 const coarse=await mappedAudioPeaks(f.document,f.schema,f.id,f.resources,0,1,100,f.composition,undefined,{feedback:true});
 const exact=await mappedAudioPeaks(f.document,f.schema,f.id,f.resources,0,1,100,f.composition);
 expect(coarse[1]).toBeCloseTo(exact[1],2);expect(coarse[199]).toBeCloseTo(exact[199],2);expect(coarse[1]).toBeLessThan(coarse[199]);
});
it('preserves loop tail source position without painting unrelated middle transients',async()=>{
 const f=fixture();f.document.instances[f.id].values.loop=true;f.samples[24000]=.5;
 expect([...await mappedAudioPeaks(f.document,f.schema,f.id,f.resources,.99,1,1,f.composition)]).toEqual([0,0]);
});
it('finds an internal source reversal for authored numeric rate tracks and computed rate',async()=>{
 for(const computed of [false,true]){const f=fixture(computed);
  if(!computed)f.document.instances[f.id].tracks.playbackRate={keyframes:[{id:'a',time:0,value:1.2,easing:'linear'},{id:'b',time:1,value:.2,easing:'linear'}]};
  f.samples.fill(.5,Math.floor((computed?.249:.3595)*48000),Math.ceil((computed?.251:.3601)*48000));
  // The endpoints stay below the transient; only the interior reversal reaches
  // it. Sample that boundary at full PCM rate without scanning unrelated time.
  const turn=computed?.5:.6;
  const peaks=await mappedAudioPeaks(f.document,f.schema,f.id,f.resources,turn-.1,turn+.1,1,f.composition);expect(peaks[1]).toBe(.5);
 }
});
it('shows reverse source peaks and leaves held sections silent',async()=>{
 const f=fixture();f.samples.fill(.5,10000,11000);
 const doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.id,expectedRevision:0,remap:{keyframes:[{time:0,value:.5},{time:.5,value:0},{time:1,value:0}]}});
 const peaks=await mappedAudioPeaks(doc,f.schema,f.id,f.resources,0,1,20,f.composition);
 expect(peaks.some(x=>x===.5)).toBe(true);expect([...peaks.slice(20)]).toEqual(new Array(20).fill(0));
});

it('agrees with audible PCM for a reversal halfway through a dynamic sample',async()=>{
 const {createCompositionAudio}=await import('../src/composition/audio.js');
 const f=fixture();f.samples.fill(1);
 f.document.instances[f.id].tracks.playbackRate={keyframes:[{id:'rate',time:0,value:1,easing:'linear'}]};
 const turn=12000.5/48000;
 const doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.id,expectedRevision:0,remap:{keyframes:[{time:0,value:0},{time:turn,value:turn},{time:2*turn,value:0}]}});
 const peaks=await mappedAudioPeaks(doc,f.schema,f.id,f.resources,.25,.25+.9/48000,1,f.composition);
 const pcm=await createCompositionAudio(doc,f.schema,f.resources).render(.25,1/48000);
 expect(peaks[1]).toBe(1);expect(pcm.channels[0][0]).toBeCloseTo(Math.SQRT1_2,6);
 const held=await mappedAudioPeaks(doc,f.schema,f.id,f.resources,.75,.75+.9/48000,1,f.composition);
 expect([...held]).toEqual([0,0]);
});

it('scales both polarities with clip dB without normalizing away gain changes',async()=>{
 const f=fixture();f.samples.fill(.4,0,24000);f.samples.fill(-.6,24000);
 for(const db of [0,-6,6,0]){
  f.document.instances[f.id].values.volumeDb=db;
  const peaks=await mappedAudioPeaks(f.document,f.schema,f.id,f.resources,0,1,1,f.composition);
  expect(peaks[0]).toBeCloseTo(-.6*10**(db/20),6);expect(peaks[1]).toBeCloseTo(.4*10**(db/20),6);
 }
 f.document.instances[f.id].values.muted=true;
 expect([...await mappedAudioPeaks(f.document,f.schema,f.id,f.resources,0,1,1,f.composition)]).toEqual([0,0]);
});

it('matches PCM gain automation and fades at each visible sample',async()=>{
 const {createCompositionAudio}=await import('../src/composition/audio.js');
 const f=fixture();f.samples.fill(.5);
 const instance=f.document.instances[f.id];instance.values.fadeIn=.4;instance.values.fadeOut=.3;
 instance.tracks.volumeDb={keyframes:[{id:'quiet',time:0,value:-18,easing:'linear'},{id:'loud',time:1,value:6,easing:'linear'}]};
 const audio=createCompositionAudio(f.document,f.schema,f.resources,{composition:f.composition});
 for(const at of [.05,.2,.5,.8,.95]){
  const peaks=await mappedAudioPeaks(f.document,f.schema,f.id,f.resources,at,at+.9/48000,1,f.composition);
  const pcm=await audio.render(at,1/48000);
  expect(peaks[1]*Math.SQRT1_2).toBeCloseTo(pcm.channels[0][0],6);
 }
});

it('evaluates authored gain and media rate together, including computed volume',async()=>{
 const f=fixture(true),Root=f.composition.component;
 const Wave=defineComponent({id:'computed-gain',parameters:Root.definition.parameters,audio:Root.definition.audio,
  computed:{gain:{parameter:'volumeDb',evaluate:(_values:unknown,{time}:{time:number})=>time<.5?-6:0}},component:()=>null});
 const composition=defineComposition({id:'computed-gain',component:Wave,width:100,height:100,fps:30,duration:1});
 const schema=discoverComposition(composition),document=createCompositionDocument(schema);f.samples.fill(.5);
 const peaks=await mappedAudioPeaks(document,schema,document.rootInstanceId,f.resources,.49,.51,2,composition);
 expect(peaks[1]).toBeCloseTo(.5*10**(-6/20),6);expect(peaks[3]).toBeCloseTo(.5,6);
});

it('reads the inherited fade envelope of a legacy cut sound',async()=>{
 const Root=defineComponent({id:'root',parameters:{},component:()=>null});
 const composition=defineComposition({id:'split-wave',component:Root,width:100,height:100,fps:30,duration:1}),schema=discoverComposition(composition);
 let document=createCompositionDocument(schema);const f=fixture();f.samples.fill(.5);
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:document.rootInstanceId,asset:{$asset:'a'.repeat(64),kind:'audio',name:'test.wav'},duration:1,expectedRevision:0});
 const id=document.instances[document.rootInstanceId].sounds![0].$instance;document.instances[id].values.fadeIn=1;
 const before=await mappedAudioPeaks(document,schema,id,f.resources,.5,.5+.9/48000,1,composition);
 document.instances[id].timing={start:.5,offset:.5,duration:.5};
 document.instances[id].fadeWindow={start:-.5,end:.5};
 const right=id;
 expect([...await mappedAudioPeaks(document,schema,right,f.resources,.5,.5+.9/48000,1,composition)]).toEqual([...before]);
 expect(before[1]).toBeCloseTo(.25,6);
});
