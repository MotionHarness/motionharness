// @vitest-environment jsdom
import {Activity} from 'react';
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import {useStandardTimelineAudio} from '../src/standard/useTimelineAudio.js';
import {StandardAudioWaveform} from '../src/standard/audio-waveform.js';
import {createTimelineState} from '../src/studio/timeline.js';

const mocks=vi.hoisted(()=>({decode:vi.fn(),metadata:vi.fn(),dispose:vi.fn(),samples:vi.fn()}));
vi.mock('../src/standard/audio-data.js',async importOriginal=>{
 const original=await importOriginal<typeof import('../src/standard/audio-data.js')>();
 return {...original,createStandardAudioCache:()=>{
  const cache=original.createStandardAudioCache({decode:mocks.decode,metadata:mocks.metadata});
  const mapped=new WeakMap<object,Awaited<ReturnType<typeof cache.peaks>>>();
  return {...cache,async peaks(track:StandardAudioTrack){
   const data=await cache.peaks(track);let result=mapped.get(data);
   if(!result){result={...data,bins:new Proxy(data.bins,{get(target,key){if(typeof key==='string'&&/^\d+$/.test(key))mocks.samples();return Reflect.get(target,key,target);}})};mapped.set(data,result);}
   return result;
  },dispose(){mocks.dispose();cache.dispose();}};
 }};
});

const buffer=()=>({sampleRate:200,duration:1,length:200,numberOfChannels:1,getChannelData:()=>new Float32Array(200).fill(.5)}) as unknown as AudioBuffer;
beforeEach(()=>{
 vi.clearAllMocks();mocks.decode.mockReset().mockResolvedValue(buffer());mocks.metadata.mockReset().mockResolvedValue(1);
 vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(1)})));
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),0));vi.stubGlobal('cancelAnimationFrame',clearTimeout);
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({setTransform(){},beginPath(){},moveTo(){},lineTo(){},quadraticCurveTo(){},createLinearGradient:()=>({addColorStop(){}}),stroke(){}} as unknown as CanvasRenderingContext2D);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
const view=createTimelineState({duration:4,fps:30,width:300,pixelsPerSecond:100});
function Harness({tracks,generation='first',visible=true,audioKey}:{tracks:()=>Promise<readonly StandardAudioTrack[]>;generation?:string;visible?:boolean;audioKey?:string}){
 const audio=useStandardTimelineAudio(tracks,generation,audioKey);
 return <Activity mode={visible?'visible':'hidden'}><div data-loaded={audio.durations.size} data-audio-start={audio.tracks[0]?.start}>{audio.cache&&audio.tracks.map((track,index)=>audio.durations.has(index)&&<StandardAudioWaveform key={index} {...{track,index,view}} cache={audio.cache!} start={track.start??0} end={(track.start??0)+1}/>)}</div></Activity>;
}
const first={src:'http://localhost/session/build/1/assets/hit-A1B2C3D4.wav'};
const ready=(ui:ReturnType<typeof render>)=>waitFor(()=>expect(ui.container.querySelector('[data-waveform-status="ready"]')).toBeTruthy());

it('refreshes same-build audio timing without discarding waveform data or remounting the canvas',async()=>{
 let current:readonly StandardAudioTrack[]=[{...first,start:0}];
 const tracks=vi.fn(async()=>current),ui=render(<Harness tracks={tracks} audioKey="initial"/>);await ready(ui);
 const canvas=ui.container.querySelector('canvas');
 current=[{...first,start:1,offset:.25,volume:-6}];ui.rerender(<Harness tracks={tracks} audioKey="edited"/>);
 await waitFor(()=>expect(ui.container.querySelector('[data-audio-start]')?.getAttribute('data-audio-start')).toBe('1'));
 await ready(ui);expect(ui.container.querySelector('canvas')).toBe(canvas);
 expect(tracks).toHaveBeenCalledTimes(2);expect(mocks.metadata).toHaveBeenCalledOnce();expect(mocks.decode).toHaveBeenCalledOnce();expect(fetch).toHaveBeenCalledOnce();
});

it('keeps metadata, decoded peaks and sampled envelopes through repeated Activity reconnects',async()=>{
 const tracks=vi.fn(async()=>[first]),ui=render(<Harness tracks={tracks}/>);await ready(ui);
 const canvas=ui.container.querySelector('canvas'),samples=mocks.samples.mock.calls.length;expect(samples).toBeGreaterThan(0);
 const signal=mocks.decode.mock.calls[0][2] as AbortSignal;
 for(let i=0;i<4;i++){
  ui.rerender(<Harness tracks={tracks} visible={false}/>);expect(signal.aborted).toBe(false);expect(mocks.dispose).not.toHaveBeenCalled();
  ui.rerender(<Harness tracks={tracks}/>);await ready(ui);expect(ui.container.querySelector('canvas')).toBe(canvas);
 }
 expect(tracks).toHaveBeenCalledOnce();expect(mocks.metadata).toHaveBeenCalledOnce();expect(mocks.decode).toHaveBeenCalledOnce();expect(fetch).toHaveBeenCalledOnce();expect(mocks.samples).toHaveBeenCalledTimes(samples);
 ui.unmount();expect(mocks.dispose).toHaveBeenCalledOnce();
});
it('finishes an in-flight source once while folded and reuses it on expansion',async()=>{
 let finish!:(value:AudioBuffer)=>void;mocks.decode.mockImplementationOnce(()=>new Promise<AudioBuffer>(resolve=>{finish=resolve;}));
 const tracks=vi.fn(async()=>[first]),ui=render(<Harness tracks={tracks}/>);await waitFor(()=>expect(mocks.decode).toHaveBeenCalledOnce());
 ui.rerender(<Harness tracks={tracks} visible={false}/>);
 await act(async()=>{finish(buffer());for(let i=0;i<12;i++)await Promise.resolve();});
 ui.rerender(<Harness tracks={tracks}/>);await ready(ui);
 expect(tracks).toHaveBeenCalledOnce();expect(mocks.decode).toHaveBeenCalledOnce();expect(fetch).toHaveBeenCalledOnce();
});
it('cancels pending decode work when the workspace closes',async()=>{
 mocks.decode.mockImplementationOnce(()=>new Promise<AudioBuffer>(()=>{}));
 const tracks=vi.fn(async()=>[first]),ui=render(<Harness tracks={tracks}/>);await waitFor(()=>expect(mocks.decode).toHaveBeenCalledOnce());
 const signal=mocks.decode.mock.calls[0][2] as AbortSignal;expect(signal.aborted).toBe(false);
 ui.unmount();expect(mocks.dispose).toHaveBeenCalledOnce();expect(signal.aborted).toBe(true);
});
it('reuses originals for hidden configuration updates but decodes changed source content',async()=>{
 let current:readonly StandardAudioTrack[]=[first];const tracks=vi.fn(async()=>current),ui=render(<Harness tracks={tracks}/>);await ready(ui);
 ui.rerender(<Harness tracks={tracks} visible={false}/>);
 current=[{...first,src:first.src.replace('/build/1/','/build/2/'),volume:-6}];ui.rerender(<Harness tracks={tracks} visible={false} generation="second"/>);
 await waitFor(()=>expect(tracks).toHaveBeenCalledTimes(2));ui.rerender(<Harness tracks={tracks} generation="second"/>);await ready(ui);
 expect(mocks.decode).toHaveBeenCalledOnce();expect(mocks.metadata).toHaveBeenCalledOnce();
 current=[{src:first.src.replace('A1B2C3D4','Z9Y8X7W6')}];ui.rerender(<Harness tracks={tracks} generation="third"/>);
 await waitFor(()=>expect(mocks.decode).toHaveBeenCalledTimes(2));await ready(ui);expect(mocks.metadata).toHaveBeenCalledTimes(2);
});
