import {expect,it} from 'vitest';
import {stretchAudio,stretchSegment} from '../src/composition/audio-stretch.js';

it('returns only the requested PCM window with identical pitch-preserving samples',()=>{
 const sampleRate=48000,input=[Float32Array.from({length:48000},(_,i)=>Math.sin(i*2*Math.PI*220/sampleRate))];
 const full=stretchAudio(input,sampleRate,96000);
 const crop=stretchAudio(input,sampleRate,96000,undefined,{start:12000,length:24000});
 expect(crop[0]).toEqual(full[0].slice(12000,36000));
 expect(crop[0].buffer.byteLength).toBe(24000*4);
 // Check the actual preserved frequency away from startup/tail padding.
 const middle=full[0].subarray(24000,72000);
 let crossings=0;for(let i=1;i<middle.length;i++)if(middle[i-1]<=0&&middle[i]>0)crossings++;
 expect(crossings).toBeGreaterThanOrEqual(218);expect(crossings).toBeLessThanOrEqual(222);
});
it('does not retain padding buffers in the cacheable segment result',()=>{
 const sampleRate=48000,segment=stretchSegment([new Float32Array(48000).fill(.5)],sampleRate,{start:0,end:.1,sourceStart:0,sourceEnd:.05},true,true);
 expect(segment.channels[0].length).toBe(5760);
 expect(segment.channels[0].buffer.byteLength).toBe(5760*4);
 expect(segment.channels[0].every(value=>Math.abs(value-.5)<1e-5)).toBe(true);
});
it('bounds DSP work before allocating huge output or FIFO buffers',()=>{
 expect(()=>stretchSegment([new Float32Array(48000)],48000,{start:0,end:4,sourceStart:0,sourceEnd:.0004},true,true)).toThrow(/processing memory budget/);
});
