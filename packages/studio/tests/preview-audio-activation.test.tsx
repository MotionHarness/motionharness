// @vitest-environment jsdom
import {act,cleanup,renderHook} from '@testing-library/react';
import {useSyncExternalStore} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createCompositionAudioPlayer,type CompositionAudio} from '@motionharness/core/composition-audio';
import {createPlaybackController} from '../src/studio/playback.js';
import {usePreviewPlayback} from '../src/studio/usePreviewPlayback.js';

let gesture=false,scheduled=0;
const contexts:Context[]=[],players:ReturnType<typeof createCompositionAudioPlayer>[]=[];
class Context {
 state='suspended';currentTime=0;destination={};onstatechange:(()=>void)|null=null;
 constructor(){contexts.push(this);}
 resume=vi.fn(async()=>{
  if(!gesture&&this.state!=='running')throw new DOMException('Click Play to activate audio','NotAllowedError');
  this.state='running';
 });
 async close(){this.state='closed';}
 createGain(){return {gain:{value:1,setTargetAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};}
 createChannelSplitter(){return {connect:vi.fn(),disconnect:vi.fn()};}
 createAnalyser(){return {fftSize:2048,getFloatTimeDomainData:vi.fn(),disconnect:vi.fn()};}
 createBuffer(_:number,length:number){return {getChannelData:()=>new Float32Array(length)};}
 createBufferSource(){return {buffer:null,playbackRate:{value:1},onended:null,connect:vi.fn(),disconnect:vi.fn(),start:()=>{scheduled++;},stop:vi.fn()};}
}
beforeEach(()=>{
 gesture=false;scheduled=0;contexts.length=0;players.length=0;vi.useFakeTimers();
 vi.stubGlobal('AudioContext',Context);
 vi.stubGlobal('navigator',{userActivation:{get isActive(){return gesture;},hasBeenActive:true}});
 vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));vi.stubGlobal('cancelAnimationFrame',vi.fn());
});
afterEach(async()=>{cleanup();await Promise.all(players.map(player=>player.dispose()));vi.useRealTimers();vi.unstubAllGlobals();});
function audio(prepare:()=>Promise<void>=async()=>{}):CompositionAudio{
 return {sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare,
  render:async(_at,span)=>({sampleRate:48000,channels:[new Float32Array(Math.round(span*48000)),new Float32Array(Math.round(span*48000))]})};
}
function mount(source:CompositionAudio|(()=>Promise<CompositionAudio>)|undefined){
 const playback=createPlaybackController({duration:3,time:.4}),player=createCompositionAudioPlayer(),failed=vi.fn();players.push(player);
 const displayed={current:undefined},displayedAt={current:0};
 const hook=renderHook(({source})=>{
  const {view}=useSyncExternalStore(playback.subscribe,playback.read);
  return usePreviewPlayback({playing:view.playing,playback,audio:source,audioPlayer:player,fps:30,buildId:'b',generation:'1',revision:1,displayed,displayedAt,failed,once:true,framePlayback:false});
 },{initialProps:{source}});
 return {playback,player,failed,hook};
}
it.each(['prepared','lazy'] as const)('uses a synchronous play interaction before delayed %s audio preparation',async kind=>{
 let prepare!:()=>void,load!:(audio:CompositionAudio)=>void;
 const mix=audio(()=>new Promise<void>(resolve=>{prepare=resolve;}));
 const source=kind==='lazy'?()=>new Promise<CompositionAudio>(resolve=>{load=resolve;}):mix;
 const f=mount(source);
 act(()=>{
  gesture=true;f.playback.dispatch({type:'play'});
  expect(contexts).toHaveLength(1);expect(contexts[0].resume).toHaveBeenCalledOnce();expect(scheduled).toBe(0);
  gesture=false;
 });
 if(kind==='lazy')await act(async()=>load(mix));else await act(async()=>{});
 expect(f.playback.read().view).toMatchObject({starting:true,time:.4});expect(scheduled).toBe(0);
 await act(async()=>prepare());
 expect(contexts).toHaveLength(1);expect(f.player.running).toBe(true);expect(scheduled).toBeGreaterThan(0);
 expect(f.playback.read().view.starting).toBeUndefined();expect(f.failed).not.toHaveBeenCalled();
});
it('does not preactivate a remote play and clears its failure only after a real interaction starts audio',async()=>{
 const f=mount(audio());
 await act(async()=>f.playback.dispatch({type:'play'}));
 expect(contexts[0].resume).toHaveBeenCalledOnce();expect(scheduled).toBe(0);expect(f.player.running).toBe(false);
 const failure=f.playback.read().view.lastFailure;
 expect(f.playback.read().view).toMatchObject({playing:false,error:expect.stringContaining('Click Play to activate audio'),time:.4});
 await act(async()=>{gesture=true;f.playback.dispatch({type:'play'});gesture=false;});
 expect(f.player.running).toBe(true);expect(f.playback.read().view.error).toBeUndefined();expect(f.playback.read().view.lastFailure).toEqual(failure);
});
it('does not start delayed audio after a play interaction has been cancelled',async()=>{
 let load!:(audio:CompositionAudio)=>void;
 const f=mount(()=>new Promise<CompositionAudio>(resolve=>{load=resolve;}));
 act(()=>{gesture=true;f.playback.dispatch({type:'play'});gesture=false;});
 act(()=>f.playback.dispatch({type:'pause'}));await act(async()=>load(audio()));
 expect(scheduled).toBe(0);expect(f.player.running).toBe(false);expect(f.playback.read().view.playing).toBe(false);expect(f.failed).not.toHaveBeenCalled();
});
it('does not allocate an audio device for a silent or monitor-muted play',async()=>{
 const f=mount(undefined);
 await act(async()=>{gesture=true;f.playback.dispatch({type:'play'});gesture=false;});
 expect(contexts).toHaveLength(0);expect(f.playback.read().view.playing).toBe(true);expect(f.playback.read().view.starting).toBeUndefined();
});

it('keeps a pending unmute activation through the silent playback effect cleanup',async()=>{
 let release!:()=>void;
 class DeferredContext extends Context {
  resume=vi.fn(()=>{
   if(!gesture&&this.state!=='running')return Promise.reject(new Error('No user activation'));
   return new Promise<void>(resolve=>{release=()=>{this.state='running';resolve();};});
  });
 }
 vi.stubGlobal('AudioContext',DeferredContext);
 const f=mount(undefined),activationFailed=vi.fn();let activated!:Promise<void>;
 await act(async()=>f.playback.dispatch({type:'play'}));
 act(()=>{
  gesture=true;activated=f.player.activate().catch(activationFailed);
  f.hook.rerender({source:audio()});gesture=false;
 });
 await act(async()=>{release();await activated;});
 expect(contexts[0].resume).toHaveBeenCalledOnce();expect(activationFailed).not.toHaveBeenCalled();
 expect(f.player.running).toBe(true);expect(f.playback.read().view.playing).toBe(true);expect(f.failed).not.toHaveBeenCalled();
});

it.each(['pause','unmount'] as const)('cancels pending unmute preparation on %s and ignores a late device rejection',async action=>{
 let reject!:(error:Error)=>void;
 class DeferredContext extends Context {resume=vi.fn(()=>new Promise<void>((_resolve,failed)=>{reject=failed;}));}
 vi.stubGlobal('AudioContext',DeferredContext);
 const f=mount(undefined),activationFailed=vi.fn();let activated!:Promise<void>;
 await act(async()=>f.playback.dispatch({type:'play'}));
 act(()=>{gesture=true;activated=f.player.activate().catch(activationFailed);f.hook.rerender({source:audio()});gesture=false;});
 expect(f.playback.read().view.starting).toBe(true);expect(scheduled).toBe(0);
 act(()=>{if(action==='pause')f.playback.dispatch({type:'pause'});else f.hook.unmount();});
 await act(async()=>await activated);
 expect(activationFailed).toHaveBeenCalledOnce();expect(f.player.running).toBe(false);expect(vi.getTimerCount()).toBe(0);
 await act(async()=>reject(new Error('Late device failure')));
 expect(scheduled).toBe(0);expect(f.failed).not.toHaveBeenCalled();
});

it('cancels a play interaction immediately when paused before its playback effect starts',async()=>{
 let release!:()=>void;
 class DeferredContext extends Context {resume=vi.fn(()=>new Promise<void>(resolve=>{release=()=>{this.state='running';resolve();};}));}
 vi.stubGlobal('AudioContext',DeferredContext);
 const f=mount(audio());
 act(()=>{
  gesture=true;f.playback.dispatch({type:'play'});gesture=false;
  expect(contexts[0].resume).toHaveBeenCalledOnce();f.playback.dispatch({type:'pause'});
  expect(vi.getTimerCount()).toBe(0);
 });
 await act(async()=>release());
 expect(scheduled).toBe(0);expect(f.player.running).toBe(false);expect(f.playback.read().view.playing).toBe(false);expect(f.failed).not.toHaveBeenCalled();
});

it('cancels pending unmute activation when monitoring is turned off again without pausing the picture',async()=>{
 let release!:()=>void;
 class DeferredContext extends Context {resume=vi.fn(()=>new Promise<void>(resolve=>{release=()=>{this.state='running';resolve();};}));}
 vi.stubGlobal('AudioContext',DeferredContext);
 const f=mount(undefined),activationFailed=vi.fn();let activated!:Promise<void>;
 await act(async()=>f.playback.dispatch({type:'play'}));
 act(()=>{gesture=true;activated=f.player.activate().catch(activationFailed);f.hook.rerender({source:audio()});gesture=false;});
 await act(async()=>f.hook.rerender({source:undefined}));
 expect(activationFailed).toHaveBeenCalledOnce();expect(f.playback.read().view.playing).toBe(true);expect(f.playback.read().view.starting).toBeUndefined();
 await act(async()=>{release();await activated;});
 expect(scheduled).toBe(0);expect(f.player.running).toBe(false);expect(f.failed).not.toHaveBeenCalled();
});
