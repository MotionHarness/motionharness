import {afterEach,expect,it,vi} from 'vitest';
import {AudioSample,AudioSampleSource,BufferTarget,MkvOutputFormat,Output} from 'mediabunny';
import {decodeAudioOriginal,inspectAudioOriginal} from '../src/composition/audio-media.js';
class BufferMock {
 readonly numberOfChannels:number;readonly sampleRate:number;readonly length:number;readonly duration:number;private channels:Float32Array[];
 constructor(options:{numberOfChannels:number;sampleRate:number;length:number}){this.numberOfChannels=options.numberOfChannels;this.sampleRate=options.sampleRate;this.length=options.length;this.duration=options.length/options.sampleRate;this.channels=Array.from({length:options.numberOfChannels},()=>new Float32Array(options.length));}
 getChannelData(channel:number){return this.channels[channel];}
}
afterEach(()=>vi.unstubAllGlobals());
it('retains decoded tails when container packets omit their duration, and selects streams independently',async()=>{
 vi.stubGlobal('AudioBuffer',BufferMock);const target=new BufferTarget(),output=new Output({format:new MkvOutputFormat(),target});
 const sources=[new AudioSampleSource({codec:'pcm-s16'}),new AudioSampleSource({codec:'pcm-s16'})];sources.forEach(source=>output.addAudioTrack(source));await output.start();
 for(let stream=0;stream<2;stream++){
  const sampleRate=stream===0?44100:32000,length=sampleRate/10;
  for(let at=0;at<length;at+=2048){const sample=new AudioSample({format:'f32-planar',data:new Float32Array(Math.min(2048,length-at)).fill(stream===0?.25:-.5),numberOfChannels:1,sampleRate,timestamp:at/sampleRate});try{await sources[stream].add(sample);}finally{sample.close();}}
  sources[stream].close();
 }
 await output.finalize();const info=await inspectAudioOriginal(target.buffer!);expect(info.map(s=>s.sampleRate)).toEqual([44100,32000]);
 const first=await decodeAudioOriginal(target.buffer!,0),second=await decodeAudioOriginal(target.buffer!,1);
 expect(first.length).toBe(4410);expect(second.length).toBe(3200);expect(first.getChannelData(0).at(-1)).toBeCloseTo(.25,4);expect(second.getChannelData(0).at(-1)).toBeCloseTo(-.5,4);
 await expect(decodeAudioOriginal(target.buffer!,2)).rejects.toThrow('stream 2');
});
it.each([0,.563])('preserves explicit packet gaps from %s seconds',async(start)=>{
 vi.stubGlobal('AudioBuffer',BufferMock);const target=new BufferTarget(),output=new Output({format:new MkvOutputFormat(),target});
 const source=new AudioSampleSource({codec:'pcm-s16'});output.addAudioTrack(source);await output.start();
 for(let packet=0;packet<3;packet++){const sample=new AudioSample({format:'f32-planar',data:new Float32Array(24).fill(.5),numberOfChannels:1,sampleRate:48000,timestamp:start+packet/1000});try{await source.add(sample);}finally{sample.close();}}
 source.close();await output.finalize();const decoded=await decodeAudioOriginal(target.buffer!);
 expect(decoded.length).toBe(Math.round(start*48000)+120);const pcm=decoded.getChannelData(0).subarray(Math.round(start*48000));
 for(let i=0;i<120;i++)expect(pcm[i]).toBeCloseTo(i%48<24?.5:0,4);
});
it('identifies actual ISO audio/video tracks independently of generic brands and misleading mdat text',async()=>{
 const {identifyCompositionAsset}=await import('../src/composition/assets.js');
 const box=(type:string,...parts:Uint8Array[])=>{const data=new Uint8Array(8+parts.reduce((size,p)=>size+p.length,0));new DataView(data.buffer).setUint32(0,data.length);data.set(new TextEncoder().encode(type),4);let at=8;for(const part of parts){data.set(part,at);at+=part.length;}return data;};
 const bytes=(...parts:Uint8Array[])=>new Uint8Array(parts.flatMap(part=>[...part]));
 const ftyp=box('ftyp',new TextEncoder().encode('isom\0\0\0\0isom'));
 const handler=(type:string)=>box('trak',box('mdia',box('hdlr',new Uint8Array(8),new TextEncoder().encode(type))));
 expect(identifyCompositionAsset(bytes(ftyp,box('moov',handler('soun')),box('mdat',new TextEncoder().encode('vide'))))).toEqual({kind:'audio',mime:'audio/mp4'});
 expect(identifyCompositionAsset(bytes(ftyp,box('moov',handler('soun'),handler('vide'))))).toEqual({kind:'video',mime:'video/mp4'});
 const truncated=bytes(ftyp,box('moov',handler('soun'))).subarray(0,-1);expect(()=>identifyCompositionAsset(truncated)).toThrow('box size');
});
it('reads Apple gapless metadata only from a single audio track without an edit list',async()=>{
 const {appleAudioWindow}=await import('../src/composition/audio-gapless.js');
 const text=(value:string)=>new TextEncoder().encode(value),join=(...parts:Uint8Array[])=>new Uint8Array(parts.flatMap(part=>[...part]));
 const box=(type:string,...parts:Uint8Array[])=>{const data=join(new Uint8Array(8),...parts);new DataView(data.buffer).setUint32(0,data.length);data.set(text(type),4);return data;};
 const track=(edit=false)=>box('trak',box('mdia',box('hdlr',new Uint8Array(8),text('soun'))),...(edit?[box('edts',box('elst',new Uint8Array(8)))]:[]));
 const tag=box('udta',box('meta',new Uint8Array(4),box('ilst',box('----',box('mean',new Uint8Array(4),text('com.apple.iTunes')),box('name',new Uint8Array(4),text('iTunSMPB')),box('data',new Uint8Array(8),text(' 00000000 00000840 00000140 0000000000023280'))))));
 const file=(...parts:Uint8Array[])=>join(box('ftyp',text('M4A '),new Uint8Array(4)),box('moov',...parts)).buffer;
 expect(appleAudioWindow(file(track(),tag))).toEqual({start:2112,length:144000,total:146432});
 expect(appleAudioWindow(file(track(true),tag))).toBeUndefined();expect(appleAudioWindow(file(track(),track(),tag))).toBeUndefined();expect(appleAudioWindow(file(track(),box('mdat',tag)))).toBeUndefined();
});
