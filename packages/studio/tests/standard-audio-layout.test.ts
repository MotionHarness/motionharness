import {expect,it,vi} from 'vitest';
import {createStandardAudioLayout,standardAudioEntries} from '../src/standard/audio-layout.js';
import {arrangeAudioClips,placeAudioClip} from '../src/studio/audio-timeline-layout.js';
const audio=[{src:'same.wav',start:0,duration:2},{src:'same.wav',start:1,duration:1}];
const clips=[{index:0,label:'same.wav',start:0,end:2},{index:1,label:'same.wav',start:1,end:2}];
/** The layout a host would hold for `tracks` with these rows. */
const saved=(rows:number[],tracks:readonly unknown[]=audio)=>({version:2 as const,clips:standardAudioEntries(tracks).map((entry,index)=>({key:entry.key,row:rows[index],source:entry.source}))});
const rows=(store:ReturnType<typeof createStandardAudioLayout>)=>store.metadata()?.clips.map(clip=>clip.row);
const lanes=(store:ReturnType<typeof createStandardAudioLayout>)=>store.read().clips.map(clip=>clip.lane);

it('keeps an unedited sound on its row when trimming its neighbor creates a gap',async()=>{
 const original=structuredClone(audio),store=createStandardAudioLayout();store.sync(audio,clips,saved([0,1]),true);
 const preview=placeAudioClip(store.read().clips,0,{start:0,end:1},0);
 expect(preview.clips.map(clip=>clip.lane)).toEqual([0,1]);expect(audio).toEqual(original);
 const next=[{...audio[0],duration:1},audio[1]];
 store.stage(next,preview);await expect(store.flush()).rejects.toThrow();
 store.sync(next,[{...clips[0],end:1},clips[1]],undefined,true);store.settle(true);
 expect(lanes(store)).toEqual([0,1]);expect(rows(store)).toEqual([0,1]);expect(store.read().busy).toBe(false);
});

it('recomputes each drag position from the original placement and keeps its peers fixed',()=>{
 const store=createStandardAudioLayout();store.sync(audio,clips,saved([0,1]),true);const base=store.read().clips;
 const collision=placeAudioClip(base,1,{start:0,end:1},0);
 expect(collision.clips.map(clip=>clip.lane)).toEqual([0,1]);
 const gap=placeAudioClip(base,1,{start:2,end:3},1);
 expect(gap.clips.map(clip=>clip.lane)).toEqual([0,1]);
 expect(placeAudioClip(base,1,{start:1,end:2},1).clips).toEqual(base);
});

it('moves a colliding clip to the nearest free row, not back to the top',()=>{
 const input=[0,1,2,3].map(index=>({index,label:String(index),start:index*10,end:index*10+5}));
 // Rows 0..3 hold one clip each; the clip on row 3 is dragged onto row 1's clip.
 const base=arrangeAudioClips(input,clip=>({row:clip.index,changed:false})).clips;
 const moved=placeAudioClip(base,3,{start:10,end:15},1);
 expect(moved.clips.find(clip=>clip.index===3)!.lane).toBe(2);
 expect(moved.clips.filter(clip=>clip.index!==3).map(clip=>clip.lane)).toEqual([0,1,2]);
});

it('rejects late cache restoration after manual arrangement and keeps the author declaration untouched',()=>{
 const store=createStandardAudioLayout();store.sync(audio,clips,saved([1,0]),true);
 expect(lanes(store)).toEqual([1,0]);
 const original=structuredClone(audio);store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 store.sync(audio,clips,saved([1,0]),true);
 expect(rows(store)).toEqual([0,1]);expect(audio).toEqual(original);
});

it('keeps every remaining clip on its row when an outside edit removes, edits or reorders references',()=>{
 const tracks=[{src:'music.wav',start:0,duration:10},{src:'voice.wav',start:1,duration:3},{src:'hit.wav',start:2,duration:.5},{src:'music-b.wav',start:10,duration:10},{src:'voice.wav',start:11,duration:3}];
 const ranges=(list:typeof tracks)=>list.map((track,index)=>({index,label:track.src,start:track.start,end:track.start+track.duration}));
 const store=createStandardAudioLayout();store.sync(tracks,ranges(tracks),undefined,true);
 const before=new Map(store.read().clips.map(clip=>[tracks[clip.index].src+tracks[clip.index].start,clip.lane]));
 const where=(list:typeof tracks)=>new Map(store.read().clips.map(clip=>[list[clip.index].src+list[clip.index].start,clip.lane]));
 // The Agent completes a deletion: the first music reference goes away.
 const removed=tracks.slice(1);store.sync(removed,ranges(removed),undefined,true);
 for(const [clip,lane] of where(removed))expect([clip,lane]).toEqual([clip,before.get(clip)]);
 // The Agent turns one voice down: it is recognised by its original and stays.
 const edited=removed.map((track,index)=>index===0?{...track,volume:-3}:track);store.sync(edited,ranges(edited),undefined,true);
 for(const [clip,lane] of where(edited))expect([clip,lane]).toEqual([clip,before.get(clip)]);
 // A reorder of the declaration keeps rows with their clips.
 const reordered=[...edited].reverse();store.sync(reordered,ranges(reordered),undefined,true);
 for(const [clip,lane] of where(reordered))expect([clip,lane]).toEqual([clip,before.get(clip)]);
});

it('restores a removed clip to its row when the removal is undone',()=>{
 const tracks=[{src:'a.wav',start:0,duration:4},{src:'b.wav',start:1,duration:1},{src:'c.wav',start:1,duration:1}];
 const ranges=(list:typeof tracks)=>list.map((track,index)=>({index,label:track.src,start:track.start,end:track.start+track.duration}));
 const store=createStandardAudioLayout();store.sync(tracks,ranges(tracks),saved([0,2,1],tracks),true);
 const without=[tracks[0],tracks[2]];store.sync(without,ranges(without),undefined,true);
 expect(lanes(store)).toEqual([0,1]);
 store.sync(tracks,ranges(tracks),undefined,true);
 expect(lanes(store)).toEqual([0,2,1]);
});

it('migrates legacy rows saved for exactly this audio',()=>{
 const store=createStandardAudioLayout();
 store.sync(audio,clips,undefined,true,{version:1,audioFingerprint:'a'.repeat(64),rows:[1,0]});
 expect(lanes(store)).toEqual([1,0]);
 expect(store.metadata()).toEqual(saved([1,0]));
});

it('places new sounds longest first and copies below their source; tidying starts afresh',()=>{
 const tracks=[{src:'hit.wav',start:1,duration:1},{src:'music.wav',start:0,duration:20},{src:'voice.wav',start:2,duration:3}];
 const ranges=(list:typeof tracks)=>list.map((track,index)=>({index,label:track.src,start:track.start,end:track.start+track.duration}));
 const store=createStandardAudioLayout();store.sync(tracks,ranges(tracks),undefined,true);
 expect(lanes(store)).toEqual([1,0,1]);
 const copied=[...tracks,{...tracks[0],start:1.5}];store.sync(copied,ranges(copied),undefined,true);
 expect(lanes(store)).toEqual([1,0,1,2]);
 store.setRows({clips:[{index:1,lane:3}]});expect(lanes(store)[1]).toBe(3);
 store.compact();expect(lanes(store)).toEqual([1,0,1,2]);
});

it('revalidates persisted rows when the real original duration arrives',()=>{
 const store=createStandardAudioLayout(),successive=[{...clips[0],end:1},clips[1]];
 store.sync(audio,successive,saved([0,0]),true);
 expect(store.read().lanes).toBe(1);
 store.sync(audio,clips,saved([0,0]),true);
 expect(store.read().lanes).toBe(2);expect(new Set(lanes(store)).size).toBe(2);
});

it('retains one row for many successive sounds, including reverse declaration order',()=>{
 const sounds=Array.from({length:1000},(_,index)=>({index,label:'effect',start:index,end:index+.5}));
 for(const input of [sounds,[...sounds].reverse()]){
  for(const result of [arrangeAudioClips(input,()=>({row:0,changed:false})),arrangeAudioClips(input,()=>undefined)]){
   expect(result.lanes).toBe(1);expect(result.clips).toHaveLength(1000);expect(result.clips.every(clip=>clip.lane===0)).toBe(true);
  }
 }
});

const deferred=()=>{let resolve!:()=>void,reject!:(error:Error)=>void;const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

it('flush waits for the existing writer and the latest coalesced rows without delaying audio',async()=>{
 const first=deferred(),second=deferred();
 const persist=vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
 const store=createStandardAudioLayout(persist);store.sync(audio,clips,undefined,true);
 store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 let done=false;const saving=store.flush().then(()=>{done=true;});
 await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
 expect(store.read().busy).toBe(false);expect(rows(store)).toEqual([1,0]);expect(done).toBe(false);
 first.resolve();await vi.waitFor(()=>expect(persist).toHaveBeenCalledTimes(2));
 expect(persist.mock.calls[1]).toEqual([saved([1,0])]);expect(done).toBe(false);
 expect(lanes(store)).toEqual([1,0]);
 second.resolve();await saving;expect(done).toBe(true);store.dispose();
});

it('reports a failed flush and retries the same current rows only on a new explicit export',async()=>{
 const request=deferred(),persist=vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue(undefined);
 const original=structuredClone(audio),store=createStandardAudioLayout(persist);store.sync(audio,clips,undefined,true);
 const saving=store.flush();request.reject(new Error('disk unavailable'));
 await expect(saving).rejects.toThrow('显示行保存失败');
 expect(store.read().busy).toBe(false);expect(audio).toEqual(original);
 store.sync(audio,clips,undefined,true);await Promise.resolve();
 expect(persist).toHaveBeenCalledOnce();
 await store.flush();expect(persist).toHaveBeenCalledTimes(2);expect(persist.mock.calls[1]).toEqual([saved([0,1])]);
 expect(store.read().error).toBe('');store.beginGesture();await expect(store.flush()).rejects.toThrow('请先完成');
 store.endGesture();await store.flush();expect(persist).toHaveBeenCalledTimes(2);store.dispose();
});

it('continues a queued newer value once when the older write fails',async()=>{
 const first=deferred(),second=deferred(),persist=vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
 const store=createStandardAudioLayout(persist);store.sync(audio,clips,undefined,true);
 store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 const saving=store.flush();first.reject(new Error('old write failed'));
 await vi.waitFor(()=>expect(persist).toHaveBeenCalledTimes(2));
 expect(persist.mock.calls[1]).toEqual([saved([1,0])]);
 expect(rows(store)).toEqual([1,0]);second.resolve();await saving;
 expect(store.read().error).toBe('');expect(persist).toHaveBeenCalledTimes(2);store.dispose();
});

it('stops if the queued newer value also fails, without retrying either value forever',async()=>{
 const first=deferred(),second=deferred(),persist=vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue(undefined);
 const store=createStandardAudioLayout(persist);store.sync(audio,clips,undefined,true);
 store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 const saving=store.flush();first.reject(new Error('old write failed'));
 await vi.waitFor(()=>expect(persist).toHaveBeenCalledTimes(2));second.reject(new Error('new write failed'));
 await expect(saving).rejects.toThrow('显示行保存失败');
 store.sync(audio,clips,undefined,true);await Promise.resolve();expect(persist).toHaveBeenCalledTimes(2);
 await store.flush();expect(persist.mock.calls[2]).toEqual([saved([1,0])]);store.dispose();
});

it('does not finish a GUI flush after its workspace has been disposed',async()=>{
 const request=deferred(),store=createStandardAudioLayout(()=>request.promise);store.sync(audio,clips,undefined,true);
 const saving=store.flush();store.dispose();request.resolve();await expect(saving).rejects.toThrow('页面已关闭');
});

it.each(['reject','pending'] as const)('does not rewrite an unchanged saved layout when IO would %s',async outcome=>{
 const held=deferred(),persist=vi.fn(()=>outcome==='reject'?Promise.reject(new Error('unneeded IO failed')):held.promise);
 const store=createStandardAudioLayout(persist);
 try{
  store.sync(audio,clips,saved([0,1]),true);await Promise.resolve();
  expect(persist).not.toHaveBeenCalled();await store.flush();expect(persist).not.toHaveBeenCalled();
 }finally{store.dispose();held.resolve();}
});

it('still saves a real row change after restoring matching saved metadata',async()=>{
 const write=deferred(),persist=vi.fn(()=>write.promise),store=createStandardAudioLayout(persist);
 store.sync(audio,clips,saved([0,1]),true);
 store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 const saving=store.flush();void saving.catch(()=>{});await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
 expect(persist.mock.calls[0]).toEqual([saved([1,0])]);write.reject(new Error('new layout failed'));
 await expect(saving).rejects.toThrow('显示行保存失败');store.dispose();
});

it.each(['reject','pending'] as const)('exports fresh empty audio without optional sidecar IO that would %s',async outcome=>{
 const held=deferred(),persist=vi.fn(()=>outcome==='reject'?Promise.reject(new Error('unneeded IO failed')):held.promise),store=createStandardAudioLayout(persist);
 try{
  store.sync([],[],undefined,true);await Promise.resolve();
  expect(persist).not.toHaveBeenCalled();await store.flush();expect(store.read().error).toBe('');
 }finally{store.dispose();held.resolve();}
});

it('does not wait for an old write after audio is cleared or restore its late failure as dirty',async()=>{
 const old=deferred(),persist=vi.fn(()=>old.promise),store=createStandardAudioLayout(persist);
 try{
  store.sync(audio,clips,undefined,true);await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
  store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
  store.sync([],[],undefined,true);
  let done=false;const saving=store.flush().then(()=>{done=true;});void saving.catch(()=>{});await Promise.resolve();await Promise.resolve();
  expect(done).toBe(true);await saving;expect(persist).toHaveBeenCalledOnce();
  old.reject(new Error('obsolete write failed'));await new Promise(resolve=>setTimeout(resolve,0));
  expect(store.read().error).toBe('');await store.flush();expect(persist).toHaveBeenCalledOnce();
 }finally{store.dispose();old.resolve();}
});

it('does not retry an already failed old layout after audio is cleared',async()=>{
 const persist=vi.fn(async()=>{throw new Error('old layout failed');}),store=createStandardAudioLayout(persist);
 store.sync(audio,clips,undefined,true);await vi.waitFor(()=>expect(store.read().error).toBeTruthy());
 store.sync([],[],undefined,true);await Promise.resolve();
 expect(store.read().error).toBe('');expect(persist).toHaveBeenCalledOnce();await store.flush();store.dispose();
});

it('re-saves matching metadata if an older in-flight write could still replace it',async()=>{
 const old=deferred(),next=deferred(),persist=vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise),store=createStandardAudioLayout(persist);
 store.sync(audio,clips,undefined,true);await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
 const nextAudio=[{...audio[0],start:.25},audio[1]],nextSaved=saved([0,1],nextAudio);
 store.sync(nextAudio,[{...clips[0],start:.25},clips[1]],nextSaved,true);
 let done=false;const saving=store.flush().then(()=>{done=true;});old.resolve();
 await vi.waitFor(()=>expect(persist).toHaveBeenCalledTimes(2));expect(persist.mock.calls[1]).toEqual([nextSaved]);expect(done).toBe(false);
 next.resolve();await saving;store.dispose();
});


it('releases an already waiting flush when emptying unresolved audio leaves visible clips unchanged',async()=>{
 const old=deferred(),persist=vi.fn(()=>old.promise),store=createStandardAudioLayout(persist);
 try{
  store.sync(audio,[],undefined,false);
  let done=false;const saving=store.flush().then(()=>{done=true;});void saving.catch(()=>{});
  await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());expect(done).toBe(false);
  expect(store.read().clips).toEqual([]);
  store.sync([],[],undefined,true);
  await vi.waitFor(()=>expect(done).toBe(true));await saving;
  expect(persist).toHaveBeenCalledOnce();old.reject(new Error('obsolete IO'));
  await new Promise(resolve=>setTimeout(resolve,0));expect(store.read().error).toBe('');
 }finally{store.dispose();old.resolve();}
});
