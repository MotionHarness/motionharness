import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createCompositionAudioPlayer,type CompositionAudio} from '../src/composition/audio.js';

let current:Context;
const sources:{buffer:{length:number}|null;playbackRate:{value:number};start:ReturnType<typeof vi.fn>;stop:ReturnType<typeof vi.fn>}[]=[];
class Context {
 state='suspended';currentTime=0;destination={};onstatechange:(()=>void)|null=null;
 audioWorklet={addModule:vi.fn(async()=>{})};
 constructor(){current=this;}
 resume=vi.fn(async()=>{this.state='running';this.onstatechange?.();});
 suspend=vi.fn(async()=>{this.state='suspended';this.onstatechange?.();});
 close=vi.fn(async()=>{this.state='closed';});
 createGain(){return {gain:{value:1,setTargetAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};}
 createChannelSplitter(){return {connect:vi.fn(),disconnect:vi.fn()};}
 createAnalyser(){return {fftSize:2048,getFloatTimeDomainData:vi.fn(),disconnect:vi.fn()};}
 createBuffer(_:number,length:number){return {length,getChannelData:()=>new Float32Array(length)};}
 createBufferSource(){const node={buffer:null as {length:number}|null,playbackRate:{value:1},onended:null,connect:vi.fn(),disconnect:vi.fn(),start:vi.fn(),stop:vi.fn()};sources.push(node);return node;}
}
class Worklet {
 port={onmessage:null,postMessage:vi.fn(),close:vi.fn()};
 connect=vi.fn();disconnect=vi.fn();addEventListener=vi.fn();removeEventListener=vi.fn();
}
beforeEach(()=>{sources.length=0;vi.useFakeTimers();vi.stubGlobal('AudioContext',Context);vi.stubGlobal('AudioWorkletNode',Worklet);});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
const chunk=(duration:number)=>({sampleRate:48000,channels:[new Float32Array(Math.round(duration*48000)),new Float32Array(Math.round(duration*48000))]});
const modes=[undefined,{frameFps:30}];

it.each(modes)('does not restart stopped preparation or change level when suspended (%j)',async options=>{
 let release!:()=>void;const prepare=vi.fn(async()=>await new Promise<void>(resolve=>{release=resolve;}));
 const render=vi.fn(async(_:number,duration:number)=>chunk(duration));
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare,render};
 const player=createCompositionAudioPlayer(),failed=vi.fn();player.setMonitorVolume(-9);
 const pending=player.play(audio,.2,1,failed,options);
 for(let i=0;i<20&&!release;i++)await Promise.resolve();
 expect(release).toBeDefined();await player.suspend();release();await pending;
 expect(current.suspend).toHaveBeenCalledOnce();expect(current.state).toBe('suspended');expect(player.running).toBe(false);
 expect(render).not.toHaveBeenCalled();expect(sources).toHaveLength(0);expect(player.monitorVolume).toBe(-9);expect(failed).not.toHaveBeenCalled();
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});
it.each(modes)('aborts pending PCM and safely resumes at the new playhead (%j)',async options=>{
 let pendingSignal:AbortSignal|undefined;
 const render=vi.fn<CompositionAudio['render']>(async(_start,duration,signal)=>{
   if(!pendingSignal){pendingSignal=signal;await new Promise((_,reject)=>signal!.addEventListener('abort',()=>reject(signal!.reason),{once:true}));}
   return chunk(duration);
 });
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:async()=>{},render};
 const player=createCompositionAudioPlayer(),failed=vi.fn();player.setMonitorVolume(-6);
 const pending=player.play(audio,.2,1,failed,options);
 for(let i=0;i<30&&!pendingSignal;i++)await Promise.resolve();
 expect(pendingSignal).toBeDefined();await player.suspend();await pending;await vi.advanceTimersByTimeAsync(20);
 expect(pendingSignal!.aborted).toBe(true);expect(failed).not.toHaveBeenCalled();expect(player.running).toBe(false);expect(vi.getTimerCount()).toBe(0);
 await player.play(audio,.6,1,failed,options);
 expect(current.state).toBe('running');expect(player.running).toBe(true);expect(player.monitorVolume).toBe(-6);
 expect(render.mock.calls[1][0]).toBe(.6);expect(render.mock.calls[1][2]?.aborted).toBe(false);expect(failed).not.toHaveBeenCalled();
 await player.dispose();await vi.advanceTimersByTimeAsync(20);expect(vi.getTimerCount()).toBe(0);
});
it('does not prepare audio if monitoring is turned off before the device resumes',async()=>{
 let release!:()=>void;const player=createCompositionAudioPlayer(),failed=vi.fn();
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render:vi.fn(async(_,span)=>chunk(span))};
 // Instantiate once, then simulate the browser waiting for device activation.
 await player.play(audio,0,1,failed);player.stop();
 current.resume.mockImplementationOnce(async()=>await new Promise<void>(resolve=>{release=resolve;}));
 const pending=player.play(audio,.5,1,failed);await player.suspend();release();await pending;
 expect(audio.prepare).toHaveBeenCalledOnce();expect(player.running).toBe(false);expect(failed).not.toHaveBeenCalled();
 await player.dispose();
});

it('reports a blocked audio start and never schedules it after a late resume',async()=>{
 let release!:()=>void;
 class BlockedContext extends Context {resume=vi.fn(()=>new Promise<void>(resolve=>{release=()=>{this.state='running';resolve();};}));}
 vi.stubGlobal('AudioContext',BlockedContext);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render:vi.fn(async(_,span)=>chunk(span))};
 const player=createCompositionAudioPlayer(),failed=vi.fn();
 const pending=player.play(audio,0,1,failed,{once:true});
 await vi.advanceTimersByTimeAsync(2500);
 expect(failed).toHaveBeenCalledOnce();expect(String(failed.mock.calls[0][0])).toContain('点击');
 await pending;release();await Promise.resolve();
 expect(player.running).toBe(false);expect(audio.prepare).not.toHaveBeenCalled();expect(sources).toHaveLength(0);
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});
it('settles a cancelled audio start without waiting for browser activation',async()=>{
 class BlockedContext extends Context {resume=vi.fn(()=>new Promise<void>(()=>{}));}
 vi.stubGlobal('AudioContext',BlockedContext);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render:vi.fn(async(_,span)=>chunk(span))};
 const player=createCompositionAudioPlayer(),failed=vi.fn();let settled=false;
 const pending=player.play(audio,0,1,failed).then(()=>{settled=true;});player.stop();
 await vi.advanceTimersByTimeAsync(0);expect(settled).toBe(true);await pending;
 expect(failed).not.toHaveBeenCalled();expect(audio.prepare).not.toHaveBeenCalled();expect(sources).toHaveLength(0);
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('resumes the same context synchronously during an interaction before any PCM preparation',async()=>{
 let gesture=true,created=0;
 class GestureContext extends Context {
  constructor(){super();created++;}
  resume=vi.fn(async()=>{if(!gesture&&this.state!=='running')throw new Error('No user activation');this.state='running';});
 }
 vi.stubGlobal('AudioContext',GestureContext);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render:vi.fn(async(_,span)=>chunk(span))};
 const player=createCompositionAudioPlayer(),failed=vi.fn();
 const activated=player.activate();
 expect(current.resume).toHaveBeenCalledOnce();expect(created).toBe(1);expect(player.running).toBe(false);
 expect(audio.prepare).not.toHaveBeenCalled();expect(sources).toHaveLength(0);
 gesture=false;await activated;await player.play(audio,.4,1,failed,{once:true});
 expect(created).toBe(1);expect(player.running).toBe(true);expect(failed).not.toHaveBeenCalled();expect(audio.render).toHaveBeenCalled();
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('reuses an allowed but still pending activation instead of resuming again outside its interaction',async()=>{
 let gesture=true,release!:()=>void;
 class DeferredContext extends Context {
  resume=vi.fn(()=>{
   if(!gesture)return Promise.reject(new Error('No user activation'));
   return new Promise<void>(resolve=>{release=()=>{this.state='running';resolve();};});
  });
 }
 vi.stubGlobal('AudioContext',DeferredContext);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render:vi.fn(async(_,span)=>chunk(span))};
 const player=createCompositionAudioPlayer(),failed=vi.fn(),activationFailed=vi.fn();
 const activated=player.activate().catch(activationFailed);gesture=false;
 const pending=player.play(audio,.4,1,failed,{once:true});
 try{
  expect(current.resume).toHaveBeenCalledOnce();expect(current.state).toBe('suspended');expect(vi.getTimerCount()).toBe(1);
  expect(audio.prepare).not.toHaveBeenCalled();expect(sources).toHaveLength(0);
  release();await Promise.all([activated,pending]);
  expect(player.running).toBe(true);expect(failed).not.toHaveBeenCalled();expect(activationFailed).not.toHaveBeenCalled();
 }finally{release();await Promise.all([activated,pending]);await player.dispose();}
 expect(vi.getTimerCount()).toBe(0);
});

it.each([false,true])('shares repeated activation with a waiting play when running is reported early (%s)',async running=>{
 let release!:()=>void;
 class DeferredContext extends Context {resume=vi.fn(()=>new Promise<void>(resolve=>{release=()=>{this.state='running';resolve();};}));}
 vi.stubGlobal('AudioContext',DeferredContext);
 const player=createCompositionAudioPlayer(),failed=vi.fn(),activationFailed=vi.fn();
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:async()=>{},render:async(_,span)=>chunk(span)};
 const first=player.activate().catch(activationFailed),pending=player.play(audio,.2,1,failed,{once:true});
 if(running)current.state='running';
 const repeated=player.activate().catch(activationFailed);
 expect(current.resume).toHaveBeenCalledOnce();expect(sources).toHaveLength(0);
 release();await Promise.all([first,repeated,pending]);
 expect(player.running).toBe(true);expect(failed).not.toHaveBeenCalled();expect(activationFailed).not.toHaveBeenCalled();
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it.each(['stop','dispose'] as const)('cancels both play and its shared activation on %s before the device responds',async action=>{
 let release!:()=>void;
 class DeferredContext extends Context {resume=vi.fn(()=>new Promise<void>(resolve=>{release=()=>{this.state='running';resolve();};}));}
 vi.stubGlobal('AudioContext',DeferredContext);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render:vi.fn(async(_,span)=>chunk(span))};
 const player=createCompositionAudioPlayer(),failed=vi.fn(),activationFailed=vi.fn();
 const activated=player.activate().catch(activationFailed),pending=player.play(audio,.2,1,failed,{once:true});
 await player[action]();await Promise.all([activated,pending]);
 expect(activationFailed).toHaveBeenCalledOnce();expect(failed).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
 release();await Promise.resolve();expect(player.running).toBe(false);expect(audio.prepare).not.toHaveBeenCalled();expect(sources).toHaveLength(0);
 await player.dispose();
});

it('starts only the replacement play when both await the same pending device activation',async()=>{
 let release!:()=>void;
 class DeferredContext extends Context {resume=vi.fn(()=>new Promise<void>(resolve=>{release=()=>{this.state='running';resolve();};}));}
 vi.stubGlobal('AudioContext',DeferredContext);
 const render=vi.fn(async(_start:number,span:number)=>chunk(span));
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render};
 const player=createCompositionAudioPlayer(),failed=vi.fn();
 const activated=player.activate(),first=player.play(audio,.2,1,failed,{once:true}),second=player.play(audio,.6,1,failed,{once:true});
 expect(current.resume).toHaveBeenCalledOnce();release();await Promise.all([activated,first,second]);
 expect(audio.prepare).toHaveBeenCalledOnce();expect(render.mock.calls[0][0]).toBe(.6);expect(player.running).toBe(true);expect(failed).not.toHaveBeenCalled();
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('ignores a cancelled activation failure after a fresh activation and play have succeeded',async()=>{
 let rejectOld!:(error:Error)=>void,releaseNew!:()=>void;
 class DeferredContext extends Context {resume=vi.fn()
  .mockImplementationOnce(()=>new Promise<void>((_resolve,reject)=>{rejectOld=reject;}))
  .mockImplementationOnce(()=>new Promise<void>(resolve=>{releaseNew=()=>{this.state='running';resolve();};}));}
 vi.stubGlobal('AudioContext',DeferredContext);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render:vi.fn(async(_,span)=>chunk(span))};
 const player=createCompositionAudioPlayer(),failed=vi.fn();
 const oldActivation=player.activate().catch(()=>{}),oldPlay=player.play(audio,.2,1,failed,{once:true});
 player.stop();const activation=player.activate(),playing=player.play(audio,.6,1,failed,{once:true});
 releaseNew();await Promise.all([oldActivation,oldPlay,activation,playing]);
 rejectOld(new Error('Old device failure'));await Promise.resolve();
 expect(current.resume).toHaveBeenCalledTimes(2);expect(player.running).toBe(true);expect(audio.prepare).toHaveBeenCalledOnce();expect(failed).not.toHaveBeenCalled();
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('does not let a play awaiting a closed context cancel its replacement activation',async()=>{
 const releases:(()=>void)[]=[];
 class DeferredContext extends Context {resume=vi.fn(()=>this.state==='running'?Promise.resolve():new Promise<void>(resolve=>{releases.push(()=>{this.state='running';resolve();});}));}
 vi.stubGlobal('AudioContext',DeferredContext);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:async()=>{},render:async(_,span)=>chunk(span)};
 const player=createCompositionAudioPlayer(),failed=vi.fn(),activationFailed=vi.fn();
 const first=player.activate().catch(()=>{}),oldPlay=player.play(audio,.2,1,failed,{once:true});
 const closed=current;closed.state='closed';const replacement=player.activate().catch(activationFailed);
 await Promise.all([first,oldPlay]);await Promise.resolve();
 try{
  expect(current).not.toBe(closed);expect(activationFailed).not.toHaveBeenCalled();
  releases[1]();await replacement;await player.play(audio,.6,1,failed,{once:true});
  expect(player.running).toBe(true);expect(failed).not.toHaveBeenCalled();
 }finally{for(const release of releases)release();await replacement;await player.dispose();}
});

it.each(['stop','dispose'] as const)('settles a pending activation on %s without starting late audio',async action=>{
 let release!:()=>void;
 class BlockedContext extends Context {resume=vi.fn(()=>new Promise<void>(resolve=>{release=resolve;}));}
 vi.stubGlobal('AudioContext',BlockedContext);
 const player=createCompositionAudioPlayer(),rejected=vi.fn();
 const activated=player.activate().catch(rejected);
 expect(current.resume).toHaveBeenCalledOnce();await player[action]();await activated;
 expect(rejected).toHaveBeenCalledOnce();expect(vi.getTimerCount()).toBe(0);
 release();await Promise.resolve();expect(player.running).toBe(false);expect(sources).toHaveLength(0);
 await player.dispose();
});

it('bounds an activation request and does not let its late rejection interrupt a later play',async()=>{
 let rejectOld!:(error:Error)=>void;
 class RetryContext extends Context {resume=vi.fn()
  .mockImplementationOnce(()=>new Promise<void>((_resolve,reject)=>{rejectOld=reject;}))
  .mockImplementation(async()=>{this.state='running';});}
 vi.stubGlobal('AudioContext',RetryContext);
 const player=createCompositionAudioPlayer(),rejected=vi.fn(),failed=vi.fn();
 const activated=player.activate().catch(rejected);await vi.advanceTimersByTimeAsync(2000);await activated;
 expect(rejected).toHaveBeenCalledOnce();expect(player.running).toBe(false);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:async()=>{},render:async(_,span)=>chunk(span)};
 await player.activate();await player.play(audio,.3,1,failed,{once:true});
 rejectOld(new Error('Old device failure'));await Promise.resolve();
 expect(player.running).toBe(true);expect(failed).not.toHaveBeenCalled();
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('replaces a closed context for activation and preserves real device failures',async()=>{
 const player=createCompositionAudioPlayer();await player.activate();const first=current;first.state='closed';
 await player.activate();expect(current).not.toBe(first);expect(first.onstatechange).toBeNull();expect(current.resume).toHaveBeenCalledOnce();
 const failed=vi.fn(),error=new Error('Output device unavailable');
 current.state='suspended';current.resume.mockRejectedValue(error);
 await expect(player.activate()).rejects.toBe(error);
 const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:['sound'],prepare:vi.fn(async()=>{}),render:vi.fn(async(_,span)=>chunk(span))};
 await player.play(audio,0,1,failed);
 expect(failed).toHaveBeenCalledWith(error);expect(player.running).toBe(false);expect(audio.prepare).not.toHaveBeenCalled();
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it.each([0.5, 2, 3])('scales playbackRate, player.time, block length, and seamless wall-clock spacing at %sx', async rate => {
 const render = vi.fn(async (_start: number, span: number) => chunk(span));
 const audio: CompositionAudio = { sampleRate: 48000, numberOfChannels: 2, instanceIds: ['sound'], prepare: async () => {}, render };
 const player = createCompositionAudioPlayer(), failed = vi.fn();
 await player.play(audio, 0.25, 4, failed, { rate });
 expect(failed).not.toHaveBeenCalled();
 expect(sources.length).toBeGreaterThanOrEqual(2);
 expect(sources.every(node => node.playbackRate.value === rate)).toBe(true);
 const expectedBlock = Math.round(0.12 * Math.max(1, rate) * 48000);
 expect(sources[0].buffer?.length).toBe(expectedBlock);
 // Adjacent blocks meet exactly on the device timeline: start[i] = start[i-1] + (length / sampleRate) / rate.
 for (let i = 1; i < sources.length; i++) {
  const prevStart = sources[i - 1].start.mock.calls[0][0] as number;
  const nextStart = sources[i].start.mock.calls[0][0] as number;
  expect(nextStart).toBeCloseTo(prevStart + sources[i - 1].buffer!.length / (48000 * rate), 9);
 }
 // Before the 40ms priming offset expires, player.time stays at initial.
 expect(player.time).toBeCloseTo(0.25, 6);
 current.currentTime = 0.04 + 0.5;
 expect(player.time).toBeCloseTo(0.25 + 0.5 * rate, 6);
 player.stop();
 expect(player.time).toBeCloseTo(0.25 + 0.5 * rate, 6);
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('truncates short loops cleanly at 3x and keeps scheduling across cycles', async () => {
 const render = vi.fn(async (_start: number, span: number) => chunk(span));
 const audio: CompositionAudio = { sampleRate: 48000, numberOfChannels: 2, instanceIds: ['sound'], prepare: async () => {}, render };
 const player = createCompositionAudioPlayer(), failed = vi.fn();
 await player.play(audio, 0.04, 0.1, failed, { rate: 3 });
 for (let i = 0; i < 6; i++) { current.currentTime += 0.04; await vi.advanceTimersByTimeAsync(40); }
 expect(failed).not.toHaveBeenCalled();
 // First block truncated to remaining 0.06s, subsequent blocks truncated to full 0.1s loop span.
 expect(render.mock.calls[0][0]).toBeCloseTo(0.04, 6);
 expect(render.mock.calls[0][1]).toBeCloseTo(0.06, 6);
 expect(render.mock.calls[1][0]).toBeCloseTo(0, 6);
 expect(render.mock.calls[1][1]).toBeCloseTo(0.1, 6);
 expect(sources.every(node => node.playbackRate.value === 3)).toBe(true);
 for (let i = 1; i < sources.length; i++) {
  const prevStart = sources[i - 1].start.mock.calls[0][0] as number;
  const nextStart = sources[i].start.mock.calls[0][0] as number;
  expect(nextStart).toBeCloseTo(prevStart + sources[i - 1].buffer!.length / (48000 * 3), 9);
 }
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('handles late-render sample trimming and underrun recovery in rate-scaled coordinates', async () => {
 let call = 0;
 const render = vi.fn(async (_start: number, span: number) => {
  // Block 0 is prefetched (before base is set); block 1 renders 60ms late at 2x so skipped samples trim cleanly.
  if (call++ === 1) current.currentTime = 0.20;
  return chunk(span);
 });
 const audio: CompositionAudio = { sampleRate: 48000, numberOfChannels: 2, instanceIds: ['sound'], prepare: async () => {}, render };
 const player = createCompositionAudioPlayer(), failed = vi.fn();
 await player.play(audio, 0, 5, failed, { rate: 2 });
 expect(failed).not.toHaveBeenCalled();
 // Block 0 scheduled at 0.04 (0.12s wall -> ends at 0.16). Block 1 scheduled at 0.16, but render finished at 0.20 (+0.005 safety -> 0.045s trimmed).
 const trimmed = sources[1];
 expect(trimmed.playbackRate.value).toBe(2);
 expect(trimmed.start.mock.calls[0][0]).toBeCloseTo(0.205, 3);
 expect(trimmed.buffer!.length).toBeLessThan(sources[0].buffer!.length);
 // Simulate an underrun well ahead of the last scheduled block.
 current.currentTime = 1.5;
 const countBefore = sources.length;
 await vi.advanceTimersByTimeAsync(40);
 expect(sources.length).toBeGreaterThan(countBefore);
 const recovered = sources[countBefore];
 expect(recovered.start.mock.calls[0][0]).toBeGreaterThanOrEqual(1.54 - 1e-6);
 expect(render.mock.calls.at(-1)![0]).toBeGreaterThanOrEqual((1.54 - 0.04) * 2 - 1e-3);
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('stops scheduling at the exact end of a one-shot 2x preview and rejects invalid rates', async () => {
 const render = vi.fn(async (_start: number, span: number) => chunk(span));
 const audio: CompositionAudio = { sampleRate: 48000, numberOfChannels: 2, instanceIds: ['sound'], prepare: async () => {}, render };
 const player = createCompositionAudioPlayer(), failed = vi.fn();
 await player.play(audio, 0.2, 0.7, failed, { once: true, rate: 2 });
 for (let i = 0; i < 10; i++) { current.currentTime += 0.04; await vi.advanceTimersByTimeAsync(40); }
 expect(failed).not.toHaveBeenCalled();
 expect(render.mock.calls.reduce((sum, [, span]) => sum + span, 0)).toBeCloseTo(0.5, 6);
 expect(player.time).toBe(0.7);
 expect(vi.getTimerCount()).toBe(0);
 for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
  const err = vi.fn();
  await player.play(audio, 0, 1, err, { rate: bad });
  expect(err).toHaveBeenCalledOnce();
  expect(player.running).toBe(false);
 }
 // Reject conflicting sequential frameFps and real-time rate options at compile time and runtime.
 const conflictErr = vi.fn();
 // @ts-expect-error frameFps and rate are mutually exclusive
 await player.play(audio, 0, 1, conflictErr, { frameFps: 30, rate: -1 });
 expect(conflictErr).toHaveBeenCalledOnce();
 expect(player.running).toBe(false);
 await player.dispose();
});

it('keeps 20ms short loops gapless at 3x across scheduling ticks', async () => {
 const render = vi.fn(async (_start: number, span: number) => chunk(span));
 const audio: CompositionAudio = { sampleRate: 48000, numberOfChannels: 2, instanceIds: ['sound'], prepare: async () => {}, render };
 const player = createCompositionAudioPlayer(), failed = vi.fn();
 await player.play(audio, 0, 0.02, failed, { rate: 3 });
 for (let i = 0; i < 8; i++) { current.currentTime += 0.04; await vi.advanceTimersByTimeAsync(40); }
 expect(failed).not.toHaveBeenCalled();
 expect(sources.length).toBeGreaterThan(20);
 for (let i = 1; i < sources.length; i++) {
  const prevStart = sources[i - 1].start.mock.calls[0][0] as number;
  const prevEnd = prevStart + sources[i - 1].buffer!.length / (48000 * 3);
  const nextStart = sources[i].start.mock.calls[0][0] as number;
  expect(nextStart).toBeCloseTo(prevEnd, 9);
 }
 await player.dispose();expect(vi.getTimerCount()).toBe(0);
});

it('yields to the next timer tick at 3x after discarding an expired block or exceeding the per-tick wall budget', async () => {
 // Case 1: an expired block (skipped >= frames) breaks instead of burning 4 blocks synchronously.
 let expiredCall = 0;
 const expiredRender = vi.fn(async (_start: number, span: number) => {
  if (expiredCall++ === 1) current.currentTime = 0.50;
  return chunk(span);
 });
 const audio1: CompositionAudio = { sampleRate: 48000, numberOfChannels: 2, instanceIds: ['sound'], prepare: async () => {}, render: expiredRender };
 const player1 = createCompositionAudioPlayer(), failed1 = vi.fn();
 await player1.play(audio1, 0, 5, failed1, { rate: 3 });
 expect(failed1).not.toHaveBeenCalled();
 // Only prefetch (block 0) + the one late block (block 1) ran in the initial tick.
 expect(expiredRender).toHaveBeenCalledTimes(2);
 expect(sources).toHaveLength(1);
 // Next timer tick recovers ahead of currentTime cleanly.
 await vi.advanceTimersByTimeAsync(40);
 expect(sources.length).toBeGreaterThan(1);
 expect(sources[1].start.mock.calls[0][0]).toBeGreaterThanOrEqual(0.54 - 1e-6);
 await player1.dispose();

 // Case 2: a slow but on-time render hitting the 24ms wall-clock budget yields before prefilling all 4 blocks.
 sources.length = 0;
 let wallMs = 1000;
 const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
 try {
  let slowCall = 0;
  const slowRender = vi.fn(async (_start: number, span: number) => {
   if (slowCall++ >= 1) wallMs += 30;
   return chunk(span);
  });
  const audio2: CompositionAudio = { sampleRate: 48000, numberOfChannels: 2, instanceIds: ['sound'], prepare: async () => {}, render: slowRender };
  const player2 = createCompositionAudioPlayer(), failed2 = vi.fn();
  await player2.play(audio2, 0, 5, failed2, { rate: 3 });
  expect(failed2).not.toHaveBeenCalled();
  // Block 0 (prefetched) + block 1 (30ms >= 24ms budget) scheduled, then yielded instead of running blocks 2-3.
  expect(slowRender).toHaveBeenCalledTimes(2);
  expect(sources).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(40);
  expect(sources.length).toBeGreaterThan(2);
  await player2.dispose();expect(vi.getTimerCount()).toBe(0);
 } finally { nowSpy.mockRestore(); }
});
