import {expect,it} from 'vitest';
import {keepAudioLanes,packAudioClips,type AudioLaneHint} from '../src/studio/audio-timeline-layout.js';

// Music, voice and effects as an agent places them: a deletion near the start
// frees a row that from-scratch packing would refill with every later clip.
const input=[
 {index:0,label:'Music A',start:0,end:10},{index:1,label:'Voice 1',start:1,end:4},{index:2,label:'Hit',start:2,end:2.5},
 {index:3,label:'Music B',start:10,end:20},{index:4,label:'Voice 2',start:11,end:14},{index:5,label:'Whoosh',start:12,end:12.5},
 {index:6,label:'Music C',start:20,end:30},{index:7,label:'Voice 3',start:21,end:24},
];
const lanes=(result:{clips:{label:string;lane:number}[]})=>Object.fromEntries(result.clips.map(clip=>[clip.label,clip.lane]));
const hintsFor=(previous:{clips:(AudioLaneHint&{label:string})[]},clips:readonly {label:string}[])=>clips.map(clip=>previous.clips.find(item=>item.label===clip.label));
const reindex=<T extends {index:number}>(clips:readonly T[])=>clips.map((clip,index)=>({...clip,index}));

it('keeps every remaining clip on its row when one sound is deleted',()=>{
 const before=packAudioClips(input);
 const remaining=reindex(input.filter(clip=>clip.label!=='Music A'));
 // The regression: repacking from scratch moves later clips to other rows.
 expect(lanes(packAudioClips(remaining))).not.toEqual(Object.fromEntries(Object.entries(lanes(before)).filter(([label])=>label!=='Music A')));
 const after=keepAudioLanes(remaining,hintsFor(before,remaining));
 const {['Music A']:_removed,...expected}=lanes(before);
 expect(lanes(after)).toEqual(expected);
 expect(after.lanes).toBe(before.lanes);
});

it('relocates only the moved clip when its new range collides, and places new clips in the first free row',()=>{
 const before=packAudioClips(input),hit=before.clips.find(clip=>clip.label==='Hit')!,voice=before.clips.find(clip=>clip.label==='Voice 1')!;
 expect(hit.lane).not.toBe(voice.lane);
 // Move the hit onto the voice's row; the voice keeps its row, the hit moves away.
 const moved=input.map(clip=>clip.label==='Hit'?{...clip,start:3,end:3.5}:clip);
 const hints=hintsFor(before,moved);hints[2]={...hints[2]!,lane:voice.lane};
 const after=keepAudioLanes(moved,hints);
 expect(lanes(after)['Voice 1']).toBe(voice.lane);
 expect(lanes(after)['Hit']).not.toBe(voice.lane);
 for(const label of ['Music A','Music B','Voice 2','Whoosh','Music C','Voice 3'])expect(lanes(after)[label]).toBe(lanes(before)[label]);
 const added=[...input,{index:8,label:'New',start:25,end:26}];
 const withNew=keepAudioLanes(added,hintsFor(before,added));
 const free=Array.from({length:withNew.lanes+1},(_,lane)=>lane).find(lane=>!withNew.clips.some(clip=>clip.label!=='New'&&clip.lane===lane&&clip.start<26&&25<clip.end));
 expect(lanes(withNew)['New']).toBe(free);
 for(const a of withNew.clips)for(const b of withNew.clips)if(a.index!==b.index&&a.lane===b.lane)expect(a.end<=b.start||b.end<=a.start).toBe(true);
});

it('packs from scratch when nothing has been displayed yet',()=>{
 expect(keepAudioLanes(input,[])).toEqual(packAudioClips(input));
});
