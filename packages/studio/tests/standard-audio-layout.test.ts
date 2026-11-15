import {expect,it,vi} from 'vitest';
import {createStandardAudioLayout,layoutStandardAudio,placeStandardAudio} from '../src/standard/audio-layout.js';
const fingerprint='a'.repeat(64),otherFingerprint='b'.repeat(64);
const audio=[{src:'same.wav',start:0,duration:2},{src:'same.wav',start:1,duration:1}];
const clips=[{index:0,label:'same.wav',start:0,end:2},{index:1,label:'same.wav',start:1,end:2}];
const metadata=(rows:(number|null)[])=>({version:1 as const,audioFingerprint:fingerprint,rows});

it('keeps an unedited sound on its row when trimming its neighbor creates a gap',async()=>{
 const original=structuredClone(audio),base=layoutStandardAudio(clips,[0,1]);
 const preview=placeStandardAudio(base.clips,0,{start:0,end:1},0);
 expect(preview.clips.map(clip=>clip.lane)).toEqual([0,1]);expect(audio).toEqual(original);
 const store=createStandardAudioLayout();store.sync(audio,fingerprint,clips,undefined,true);
 const next=[{...audio[0],duration:1},audio[1]];
 store.stage(next,preview);await expect(store.flush()).rejects.toThrow();
 store.sync(next,otherFingerprint,preview.clips,undefined,true);store.settle(true);
 expect(store.read().clips.map(clip=>clip.lane)).toEqual([0,1]);
 expect(store.metadata()?.rows).toEqual([0,1]);expect(store.read().busy).toBe(false);
});

it('recomputes each drag position from the original placement and keeps its peers fixed',()=>{
 const base=layoutStandardAudio(clips,[0,1]);
 const collision=placeStandardAudio(base.clips,1,{start:0,end:1},0);
 expect(collision.clips.map(clip=>clip.lane)).toEqual([0,1]);
 const gap=placeStandardAudio(base.clips,1,{start:2,end:3},1);
 expect(gap.clips.map(clip=>clip.lane)).toEqual([0,1]);
 expect(placeStandardAudio(base.clips,1,{start:1,end:2},1)).toEqual(base);
});

it('rejects late cache restoration after manual arrangement and keeps the author declaration untouched',()=>{
 const store=createStandardAudioLayout();store.sync(audio,fingerprint,clips,metadata([1,0]),true);
 const original=structuredClone(audio);store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 store.sync(audio,fingerprint,clips,metadata([1,0]),true);
 expect(store.metadata()?.rows).toEqual([0,1]);expect(audio).toEqual(original);
 store.sync([...audio].reverse(),otherFingerprint,[{...clips[1],index:0},{...clips[0],index:1}],metadata([1,0]),true);
 expect(store.metadata()?.audioFingerprint).toBe(otherFingerprint);
 expect(store.metadata()?.rows).toEqual([1,0]); // independently packed by time, not reusing old indices
});

it('revalidates persisted rows when the real original duration arrives',()=>{
 const store=createStandardAudioLayout(),successive=[{...clips[0],end:1},clips[1]];
 store.sync(audio,fingerprint,successive,metadata([0,0]),true);
 expect(store.read().lanes).toBe(1);
 store.sync(audio,fingerprint,clips,metadata([0,0]),true);
 expect(store.read().clips.map(clip=>clip.lane)).toEqual([0,1]);
});
it('retains one row for many successive sounds, including reverse declaration order',()=>{
 const sounds=Array.from({length:1000},(_,index)=>({index,label:'effect',start:index,end:index+.5}));
 for(const input of [sounds,[...sounds].reverse()]){
  const result=layoutStandardAudio(input,Array(1000).fill(0));expect(result.lanes).toBe(1);
  expect(result.clips).toHaveLength(1000);expect(result.clips.every(clip=>clip.lane===0)).toBe(true);
 }
});

const deferred=()=>{let resolve!:()=>void,reject!:(error:Error)=>void;const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

it('flush waits for the existing writer and the latest coalesced rows without delaying audio',async()=>{
 const first=deferred(),second=deferred();
 const persist=vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
 const store=createStandardAudioLayout(persist);store.sync(audio,fingerprint,clips,undefined,true);
 store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 let saved=false;const saving=store.flush().then(()=>{saved=true;});
 await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
 expect(store.read().busy).toBe(false);expect(store.metadata()?.rows).toEqual([1,0]);expect(saved).toBe(false);
 first.resolve();await vi.waitFor(()=>expect(persist).toHaveBeenCalledTimes(2));
 expect(persist.mock.calls[1]).toEqual([metadata([1,0])]);expect(saved).toBe(false);
 expect(store.read().clips.map(clip=>clip.lane)).toEqual([1,0]);
 second.resolve();await saving;expect(saved).toBe(true);store.dispose();
});

it('reports a failed flush and retries the same current rows only on a new explicit export',async()=>{
 const request=deferred(),persist=vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue(undefined);
 const original=structuredClone(audio),store=createStandardAudioLayout(persist);store.sync(audio,fingerprint,clips,undefined,true);
 const saving=store.flush();request.reject(new Error('disk unavailable'));
 await expect(saving).rejects.toThrow('显示行保存失败');
 expect(store.read().busy).toBe(false);expect(audio).toEqual(original);
 store.sync(audio,fingerprint,clips,undefined,true);await Promise.resolve();
 expect(persist).toHaveBeenCalledOnce();
 await store.flush();expect(persist).toHaveBeenCalledTimes(2);expect(persist.mock.calls[1]).toEqual([metadata([0,1])]);
 expect(store.read().error).toBe('');store.beginGesture();await expect(store.flush()).rejects.toThrow('请先完成');
 store.endGesture();await store.flush();expect(persist).toHaveBeenCalledTimes(2);store.dispose();
});

it('continues a queued newer value once when the older write fails',async()=>{
 const first=deferred(),second=deferred(),persist=vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
 const store=createStandardAudioLayout(persist);store.sync(audio,fingerprint,clips,undefined,true);
 store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 const saving=store.flush();first.reject(new Error('old write failed'));
 await vi.waitFor(()=>expect(persist).toHaveBeenCalledTimes(2));
 expect(persist.mock.calls[1]).toEqual([metadata([1,0])]);
 expect(store.metadata()?.rows).toEqual([1,0]);second.resolve();await saving;
 expect(store.read().error).toBe('');expect(persist).toHaveBeenCalledTimes(2);store.dispose();
});

it('stops if the queued newer value also fails, without retrying either value forever',async()=>{
 const first=deferred(),second=deferred(),persist=vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue(undefined);
 const store=createStandardAudioLayout(persist);store.sync(audio,fingerprint,clips,undefined,true);
 store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 const saving=store.flush();first.reject(new Error('old write failed'));
 await vi.waitFor(()=>expect(persist).toHaveBeenCalledTimes(2));second.reject(new Error('new write failed'));
 await expect(saving).rejects.toThrow('显示行保存失败');
 store.sync(audio,fingerprint,clips,undefined,true);await Promise.resolve();expect(persist).toHaveBeenCalledTimes(2);
 await store.flush();expect(persist.mock.calls[2]).toEqual([metadata([1,0])]);store.dispose();
});

it('does not finish a GUI flush after its workspace has been disposed',async()=>{
 const request=deferred(),store=createStandardAudioLayout(()=>request.promise);store.sync(audio,fingerprint,clips,undefined,true);
 const saving=store.flush();store.dispose();request.resolve();await expect(saving).rejects.toThrow('页面已关闭');
});

it.each(['reject','pending'] as const)('does not rewrite an unchanged saved layout when IO would %s',async outcome=>{
 const held=deferred(),persist=vi.fn(()=>outcome==='reject'?Promise.reject(new Error('unneeded IO failed')):held.promise);
 const store=createStandardAudioLayout(persist);
 try{
  store.sync(audio,fingerprint,clips,metadata([0,1]),true);await Promise.resolve();
  expect(persist).not.toHaveBeenCalled();await store.flush();expect(persist).not.toHaveBeenCalled();
 }finally{store.dispose();held.resolve();}
});

it('still saves a real row change after restoring matching saved metadata',async()=>{
 const write=deferred(),persist=vi.fn(()=>write.promise),store=createStandardAudioLayout(persist);
 store.sync(audio,fingerprint,clips,metadata([0,1]),true);
 store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
 const saving=store.flush();void saving.catch(()=>{});await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
 expect(persist.mock.calls[0]).toEqual([metadata([1,0])]);write.reject(new Error('new layout failed'));
 await expect(saving).rejects.toThrow('显示行保存失败');store.dispose();
});

it.each(['reject','pending'] as const)('exports fresh empty audio without optional sidecar IO that would %s',async outcome=>{
 const held=deferred(),persist=vi.fn(()=>outcome==='reject'?Promise.reject(new Error('unneeded IO failed')):held.promise),store=createStandardAudioLayout(persist);
 try{
  store.sync([],otherFingerprint,[],undefined,true);await Promise.resolve();
  expect(persist).not.toHaveBeenCalled();await store.flush();expect(store.read().error).toBe('');
 }finally{store.dispose();held.resolve();}
});

it('does not wait for an old write after audio is cleared or restore its late failure as dirty',async()=>{
 const old=deferred(),persist=vi.fn(()=>old.promise),store=createStandardAudioLayout(persist);
 try{
  store.sync(audio,fingerprint,clips,undefined,true);await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
  store.setRows({clips:store.read().clips.map(clip=>({...clip,lane:1-clip.lane}))});
  store.sync([],otherFingerprint,[],undefined,true);
  let done=false;const saving=store.flush().then(()=>{done=true;});void saving.catch(()=>{});await Promise.resolve();await Promise.resolve();
  expect(done).toBe(true);await saving;expect(persist).toHaveBeenCalledOnce();
  old.reject(new Error('obsolete write failed'));await new Promise(resolve=>setTimeout(resolve,0));
  expect(store.read().error).toBe('');await store.flush();expect(persist).toHaveBeenCalledOnce();
 }finally{store.dispose();old.resolve();}
});

it('does not retry an already failed old layout after audio is cleared',async()=>{
 const persist=vi.fn(async()=>{throw new Error('old layout failed');}),store=createStandardAudioLayout(persist);
 store.sync(audio,fingerprint,clips,undefined,true);await vi.waitFor(()=>expect(store.read().error).toBeTruthy());
 store.sync([],otherFingerprint,[],undefined,true);await Promise.resolve();
 expect(store.read().error).toBe('');expect(persist).toHaveBeenCalledOnce();await store.flush();store.dispose();
});

it('re-saves matching metadata if an older in-flight write could still replace it',async()=>{
 const old=deferred(),next=deferred(),persist=vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise),store=createStandardAudioLayout(persist);
 store.sync(audio,fingerprint,clips,undefined,true);await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
 const nextAudio=[{...audio[0],start:.25},audio[1]],nextSaved={...metadata([0,1]),audioFingerprint:otherFingerprint};
 store.sync(nextAudio,otherFingerprint,[{...clips[0],start:.25},clips[1]],nextSaved,true);
 let done=false;const saving=store.flush().then(()=>{done=true;});old.resolve();
 await vi.waitFor(()=>expect(persist).toHaveBeenCalledTimes(2));expect(persist.mock.calls[1]).toEqual([nextSaved]);expect(done).toBe(false);
 next.resolve();await saving;store.dispose();
});


it('releases an already waiting flush when emptying unresolved audio leaves visible clips unchanged',async()=>{
 const old=deferred(),persist=vi.fn(()=>old.promise),store=createStandardAudioLayout(persist);
 try{
  store.sync(audio,fingerprint,[],undefined,false);
  let done=false;const saving=store.flush().then(()=>{done=true;});void saving.catch(()=>{});
  await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());expect(done).toBe(false);
  expect(store.read().clips).toEqual([]);
  store.sync([],otherFingerprint,[],undefined,true);
  await vi.waitFor(()=>expect(done).toBe(true));await saving;
  expect(persist).toHaveBeenCalledOnce();old.reject(new Error('obsolete IO'));
  await new Promise(resolve=>setTimeout(resolve,0));expect(store.read().error).toBe('');
 }finally{store.dispose();old.resolve();}
});
