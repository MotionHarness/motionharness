import {afterEach,expect,it,vi} from 'vitest';
import {decodeAudioOriginal} from '../src/composition/audio-media.js';
import {createStandardAudio,standardAudioPlayback,standardAudioTiming,resolveStandardAudioTracks} from '../src/standard/audio.js';

vi.mock('../src/composition/audio-media.js',()=>({decodeAudioOriginal:vi.fn()}));
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});

it('keeps the trimmed source clock and gain used by the waveform in step with the mixed samples',async()=>{
 const samples=new Float32Array(48000).fill(.25);samples.fill(.5,24000);
 vi.mocked(decodeAudioOriginal).mockResolvedValue({sampleRate:48000,numberOfChannels:1,duration:1,getChannelData:()=>samples} as unknown as AudioBuffer);
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array([1]))));
 const track={src:'tone.wav',start:.25,offset:.75,duration:1,loop:true,volume:-6,fadeIn:.25,fadeOut:.25,pan:-1};
 const clip=standardAudioPlayback(track,1),audio=createStandardAudio([track],new AbortController().signal);
 for(const [time,source,envelope] of [[.375,.875,.5],[.5,0,1],[1.125,.625,.5]]){
  const gain=10**(-6/20)*envelope;
  expect(clip.sourceTime(time)).toBe(source);
  expect(clip.gain(time-clip.start)).toBeCloseTo(gain,12);
  expect((await audio.render(time,1/48000)).channels[0][0]).toBeCloseTo(samples[source*48000]*gain,6);
 }
 expect((await audio.render(1.25,1/48000)).channels[0][0]).toBe(0);
 expect(standardAudioTiming({...track,loop:false,muted:true},1)).toMatchObject({duration:1,remaining:.25,playable:.25});
});

it('mixes each saved document with immutable compiled sources, including an older export snapshot',async()=>{
 const samples=new Float32Array(48000).fill(.25);
 vi.mocked(decodeAudioOriginal).mockResolvedValue({sampleRate:48000,numberOfChannels:1,duration:1,getChannelData:()=>samples} as unknown as AudioBuffer);
 const fetch=vi.fn(async()=>new Response(new Uint8Array([1])));vi.stubGlobal('fetch',fetch);
 const sources=[{src:'/build/1/assets/tone-A1B2C3D4.wav',start:0,duration:1}];
 const saved=[{src:'assets/tone.wav',start:0,duration:1,pan:-1}];
 const edited=[{...saved[0],start:2,offset:.25,duration:.5,volume:-6}];
 const before=createStandardAudio(resolveStandardAudioTracks(saved,sources),new AbortController().signal);
 const after=createStandardAudio(resolveStandardAudioTracks(edited,sources),new AbortController().signal);
 expect((await after.render(.2,1/48000)).channels[0][0]).toBe(0);
 expect((await after.render(2.2,1/48000)).channels[0][0]).toBeCloseTo(.25*10**(-6/20),6);
 expect((await before.render(.2,1/48000)).channels[0][0]).toBe(.25);
 expect(fetch.mock.calls.map(call=>(call as unknown[])[0])).toEqual([sources[0].src,sources[0].src]);
 expect(()=>resolveStandardAudioTracks([{...saved[0],stream:1}],sources)).toThrow(/sources changed/);
});
