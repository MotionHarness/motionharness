// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {createStandardAudioCache} from '../src/standard/audio-data.js';

afterEach(()=>vi.unstubAllGlobals());
function buffer(){return {duration:1,length:200,sampleRate:200,numberOfChannels:1,getChannelData:()=>Float32Array.from({length:200},(_,i)=>Math.sin(i)*.5),copyFromChannel(){},copyToChannel(){}} satisfies AudioBuffer;}
function setup(){vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(1)})));}

it('reads duration without decoding PCM and shares waveform work for repeated instances of the same source',async()=>{
 setup();const decode=vi.fn(async()=>buffer()),metadata=vi.fn(async()=>1),cache=createStandardAudioCache({decode,metadata});
 const track={src:'hit.wav'};
 expect(await cache.duration(track)).toBe(1);expect(await cache.duration(track)).toBe(1);
 expect(metadata).toHaveBeenCalledOnce();expect(decode).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
 const [a,b]=await Promise.all([cache.peaks(track),cache.peaks({...track,start:3})]);
 expect(a).toBe(b);expect(a.peak).toBeGreaterThan(.4);expect(decode).toHaveBeenCalledOnce();
 cache.dispose();
});

it('limits waveform decoding to two concurrent files and cancels queued work when the project closes',async()=>{
 setup();const releases:(()=>void)[]=[],decode=vi.fn(()=>new Promise<AudioBuffer>(resolve=>releases.push(()=>resolve(buffer()))));
 const cache=createStandardAudioCache({decode,metadata:async()=>1});
 const pending=Array.from({length:6},(_,i)=>cache.peaks({src:`${i}.wav`})),settled=Promise.allSettled(pending);
 await vi.waitFor(()=>expect(decode).toHaveBeenCalledTimes(2));
 releases.shift()!();await vi.waitFor(()=>expect(decode).toHaveBeenCalledTimes(3));
 cache.dispose();for(const release of releases)release();
 const result=await settled;expect(result.filter(item=>item.status==='rejected')).toHaveLength(5);expect(decode).toHaveBeenCalledTimes(3);
});

it('evicts cached peaks under the byte budget and retries failed reads',async()=>{
 setup();const decode=vi.fn(async()=>buffer()),cache=createStandardAudioCache({decode,metadata:async()=>1,maxBytes:1600});
 await cache.peaks({src:'first.wav'});await cache.peaks({src:'second.wav'});await cache.peaks({src:'first.wav'});
 expect(decode).toHaveBeenCalledTimes(3);cache.dispose();
 const failing=vi.fn().mockRejectedValueOnce(new Error('decode failed')).mockResolvedValueOnce(buffer()),retry=createStandardAudioCache({decode:failing,metadata:async()=>1});
 await expect(retry.peaks({src:'retry.wav'})).rejects.toThrow('decode failed');
 expect((await retry.peaks({src:'retry.wav'})).duration).toBe(1);retry.dispose();
});


it('reuses content-fingerprinted media across configuration builds but invalidates changed originals',async()=>{
 setup();const decode=vi.fn(async()=>buffer()),metadata=vi.fn(async()=>1),cache=createStandardAudioCache({decode,metadata});
 const first={src:'http://localhost/session/build/1/assets/hit-A1B2C3D4.wav'};
 const a=await cache.peaks(first);await cache.duration(first);
 expect(await cache.peaks({src:'http://localhost/session/build/2/assets/hit-A1B2C3D4.wav',start:5,volume:-6})).toBe(a);
 await cache.duration({src:'http://localhost/session/build/2/assets/hit-A1B2C3D4.wav'});expect(metadata).toHaveBeenCalledOnce();expect(decode).toHaveBeenCalledOnce();
 await cache.peaks({src:'http://localhost/session/build/2/assets/hit-Z9Y8X7W6.wav'});expect(decode).toHaveBeenCalledTimes(2);cache.dispose();
});
