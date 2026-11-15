import {expect,it} from 'vitest';import {createPlaybackState,advancePlayback,applyPlaybackOperation,createPlaybackController} from '../src/studio/playback.js';
it('repeats the whole composition by default at the exact end and across multiple cycles',()=>{
 let state=applyPlaybackOperation(createPlaybackState({duration:3}),{type:'play'});
 expect(advancePlayback(state,3)).toMatchObject({time:0,playing:true});
 expect(advancePlayback(state,7.5)).toMatchObject({time:1.5,playing:true});
 state=advancePlayback(createPlaybackState({duration:1,time:.8,playing:true}),.2);
 expect(state.time).toBe(0);expect(state.playing).toBe(true);
 const paused=applyPlaybackOperation(state,{type:'pause'});expect(advancePlayback(paused,30)).toBe(paused);
});
it('supports paused end-frame inspection, resumes from the beginning and clamps duration changes',()=>{
 let state=createPlaybackState({duration:10,time:10});expect(state.time).toBe(10);expect(advancePlayback(state,4)).toBe(state);
 expect(applyPlaybackOperation(state,{type:'play'}).time).toBe(0);
 state=applyPlaybackOperation(state,{type:'configure',duration:6});expect(state.time).toBe(6);
 state=applyPlaybackOperation(state,{type:'configure',duration:12});expect(applyPlaybackOperation(state,{type:'play'}).time).toBe(6);
 expect(()=>advancePlayback(state,-1)).toThrow();
 for(const operation of [{type:'range',range:{start:1,end:2}},{type:'loop',enabled:false}])expect(()=>applyPlaybackOperation(state,operation as any)).toThrow(/Unknown playback/);
});
it('isolates viewer state, rejects stale commands and closes cleanly',()=>{
 const one=createPlaybackController({duration:3}),two=createPlaybackController({duration:3});let observed=0;one.subscribe(()=>observed++);one.dispatch({type:'play'});one.dispatch({type:'advance',seconds:3.75});expect(one.read().view.time).toBe(.75);expect(two.read().view.time).toBe(0);expect(observed).toBe(2);
 expect(()=>one.dispatch({type:'pause'},0)).toThrow(/changed/);one.dispose();expect(()=>one.read()).toThrow(/closed/);two.dispose();
});

it('keeps the last playback failure through navigation and cancelled retries until playback actually starts',()=>{
 const playback=createPlaybackController({duration:3,time:1});
 playback.dispatch({type:'play'});playback.preparing();playback.failed(new Error('resume timed out; click Play to retry'));
 const failure=playback.read().view.lastFailure!;
 expect(failure).toMatchObject({operation:'play',time:1,message:'resume timed out; click Play to retry'});
 expect(failure.occurredAt).toBeGreaterThan(0);
 playback.dispatch({type:'seek',time:2});playback.dispatch({type:'configure',duration:4});
 expect(playback.read().view).toMatchObject({time:2,playing:false,error:failure.message,lastFailure:failure});
 playback.dispatch({type:'play'});playback.preparing();
 expect(playback.read().view).toMatchObject({starting:true,error:failure.message});
 playback.dispatch({type:'pause'});
 expect(playback.read().view.starting).toBeUndefined();expect(playback.read().view.error).toBe(failure.message);
 playback.dispatch({type:'play'});playback.started(false);
 expect(playback.read().view.error).toBe(failure.message);
 playback.preparing();playback.started();
 expect(playback.read().view.error).toBeUndefined();expect(playback.read().view.starting).toBeUndefined();
 expect(playback.read().view.lastFailure).toBe(failure);
 playback.failed(new Error('decode failed'));
 expect(playback.read().view).toMatchObject({playing:false,error:'decode failed',lastFailure:{time:2,message:'decode failed'}});
 expect(playback.read().view.lastFailure).not.toBe(failure);
});

it('publishes preparing synchronously on play intent before audio effects run',()=>{
 const playback=createPlaybackController({duration:3});
 expect(playback.dispatch({type:'play'}).view).toMatchObject({playing:true,starting:true});
 playback.started();expect(playback.read().view.starting).toBeUndefined();
 playback.dispatch({type:'play'});expect(playback.read().view.starting).toBeUndefined();
 playback.dispatch({type:'pause'});expect(playback.read().view.starting).toBeUndefined();
});
