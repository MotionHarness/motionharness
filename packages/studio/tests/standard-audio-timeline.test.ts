import {expect,it} from 'vitest';
import {standardAudioRange} from '../src/standard/audio-timeline.js';
import {standardWaveformReader} from '../src/standard/audio-waveform.js';
import {arrangeAudioClips} from '../src/studio/audio-timeline-layout.js';

it('uses the real media end, offset and trim instead of extending a sound to the project end',()=>{
 expect(standardAudioRange({src:'hit.wav',start:5},2,120)).toEqual({start:5,end:7});
 expect(standardAudioRange({src:'hit.wav',start:5,offset:.5},2,120)).toEqual({start:5,end:6.5});
 expect(standardAudioRange({src:'hit.wav',duration:.25},2,120)).toEqual({start:0,end:.25});
 expect(standardAudioRange({src:'hit.wav',duration:10},2,120)).toEqual({start:0,end:2});
 expect(standardAudioRange({src:'hit.wav',start:-1},2,120)).toEqual({start:0,end:1});
 expect(standardAudioRange({src:'music.wav',loop:true,duration:10},2,120)).toEqual({start:0,end:10});
 expect(standardAudioRange({src:'music.wav',loop:true,offset:.5},2,120)).toEqual({start:0,end:1.5});
 expect(standardAudioRange({src:'end.wav',start:119},2,120)).toEqual({start:119,end:120});
});

it('draws the peak across a loop seam with the configured fades even when the clip is muted',()=>{
 const bins=new Float32Array(400);
 for(let i=0;i<200;i++)bins[i*2+1]=i<100?.25:.5;
 const data={bins,peak:.5,duration:1};
 const track={src:'tone.wav',start:1,offset:.75,duration:2,loop:true,fadeIn:.5,fadeOut:.5,volume:-6,muted:true};
 const read=standardWaveformReader(track,data),gain=10**(-6/20);
 expect(read(1.2,1.3,1)[1]).toBeCloseTo(.5*.5*gain,6);
 expect(read(1.4,1.5,1)[1]).toBeCloseTo(.25*.9*gain,6);
 expect(read(2.74,2.76,1)[1]).toBeCloseTo(.5*.5*gain,6);
 expect(standardWaveformReader({...track,loop:false},data)(1.4,1.5,1)[1]).toBe(0);
});

it('lays out new sounds longest first, without changing their times or overlapping in a row',()=>{
 const input=[{index:0,label:'Music',start:0,end:20},{index:1,label:'A',start:1,end:2},{index:2,label:'B',start:2,end:3},{index:3,label:'Overlap',start:2.5,end:4},{index:4,label:'C',start:5,end:6}];
 const before=structuredClone(input),result=arrangeAudioClips(input,()=>undefined);
 expect(result.lanes).toBe(3);expect(input).toEqual(before);
 expect(result.clips.find(item=>item.label==='Music')!.lane).toBe(0);
 for(const a of result.clips)for(const b of result.clips)if(a.index!==b.index&&a.lane===b.lane)expect(a.end<=b.start||b.end<=a.start).toBe(true);
 expect(result.clips.map(({lane,...clip})=>clip)).toEqual(input);
});

it('reuses a single row for a thousand non-overlapping sounds and is stable across declaration order',()=>{
 const input=Array.from({length:1000},(_,index)=>({index,label:String(index),start:index,end:index+.5}));
 expect(arrangeAudioClips(input,()=>undefined).lanes).toBe(1);
 const lanes=(clips:readonly {index:number;lane:number}[])=>[...clips].sort((a,b)=>a.index-b.index).map(clip=>clip.lane);
 expect(lanes(arrangeAudioClips([...input].reverse(),()=>undefined).clips)).toEqual(lanes(arrangeAudioClips(input,()=>undefined).clips));
});
