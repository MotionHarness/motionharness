// @vitest-environment jsdom
import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createPlaybackController} from '../src/studio/playback.js';
import {usePreviewPlayback} from '../src/studio/usePreviewPlayback.js';
import {framePlaybackPreference} from '../src/studio/preview-playback.js';
import type {PreviewPlaybackMode} from '../src/studio/preview-settings.js';
import type {DisplayedFrame} from '../src/studio/CompositionPreview.js';
import {createCompositionAudioPlayer} from '@motionharness/core/composition-audio-player';
import type {AudioChunk, CompositionAudio} from '@motionharness/core/composition-audio';

let now=0, id=0;
const callbacks=new Map<number,FrameRequestCallback>();
beforeEach(()=>{
 now=0;id=0;callbacks.clear();localStorage.clear();
 vi.spyOn(performance,'now').mockImplementation(()=>now);
 vi.stubGlobal('requestAnimationFrame',(fn:FrameRequestCallback)=>{callbacks.set(++id,fn);return id;});
 vi.stubGlobal('cancelAnimationFrame',(key:number)=>callbacks.delete(key));
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
async function tick(ms:number){await act(async()=>{now=ms;const work=[...callbacks.values()];callbacks.clear();work.forEach(fn=>fn(now));});}
function setup(withAudio=true,once=false,duration=1.01){
 const playback=createPlaybackController({duration,playing:true});
 const displayed={current:undefined as DisplayedFrame|undefined},displayedAt={current:0};
 let audioTime=0,canAdvance=true;
 const player={running:true,play:vi.fn<ReturnType<typeof createCompositionAudioPlayer>['play']>(async()=>{}),stop:vi.fn(),stopPlayback:vi.fn(),followFrame:vi.fn(),get time(){return audioTime;},get canAdvanceFrame(){return canAdvance;}};
 const audio={sampleRate:48000} as CompositionAudio;
 const options:{
  playing:boolean;playback:ReturnType<typeof createPlaybackController>;
  audio:CompositionAudio|undefined;audioPlayer:ReturnType<typeof createCompositionAudioPlayer>;
  fps:number;buildId:string;generation:string;revision:number;
  displayed:typeof displayed;displayedAt:typeof displayedAt;
  failed:(error:unknown)=>void;once:boolean;framePlayback?:boolean;
  mode?:PreviewPlaybackMode;onModeChange?:(next:PreviewPlaybackMode)=>void;
 }={playing:true,playback,audio:withAudio?audio:undefined,audioPlayer:player as unknown as ReturnType<typeof createCompositionAudioPlayer>,fps:30,buildId:'b',generation:'g',revision:1,displayed,displayedAt,failed:vi.fn<(error:unknown)=>void>(),once};
 const hook=renderHook(()=>usePreviewPlayback(options));
 const ready=(time=playback.read().view.time)=>{displayed.current={time,buildId:'b',generation:'g',revision:1,draft:false};displayedAt.current=now;};
 return {hook,playback,player,audio,ready,failed:options.failed,setFps:(fps:number)=>{options.fps=fps;hook.rerender();},setAudioTime:(time:number)=>{audioTime=time;},setCanAdvance:(value:boolean)=>{canAdvance=value;},setAudio:(enabled:boolean)=>{options.audio=enabled?audio:undefined;hook.rerender();},setControlledMode:(mode:PreviewPlaybackMode|undefined,onModeChange?:(next:PreviewPlaybackMode)=>void)=>{options.mode=mode;options.onModeChange=onModeChange;hook.rerender();}};
}
it('defaults to real-time playback and limits preview updates to 8 fps while retaining wall-clock speed',async()=>{
 const f=setup(false);expect(f.hook.result.current.sequential).toBe(false);
 await act(async()=>f.setFps(8));
 await tick(100);expect(f.playback.read().view.time).toBe(0);
 await tick(125);expect(f.playback.read().view.time).toBe(.125);
 await tick(190);expect(f.playback.read().view.time).toBe(.125);
 await tick(875);expect(f.playback.read().view.time).toBe(.875);
 expect(f.playback.read().view.duration).toBe(1.01);
});
it('reconfigures sequential sound and picture together when the preview frame rate changes',async()=>{
 localStorage.setItem(framePlaybackPreference,'true');
 const f=setup();await tick(10);f.ready();await tick(16);
 const at=f.playback.read().view.time;
 await act(async()=>f.setFps(8));
 expect(f.player.play).toHaveBeenLastCalledWith(f.audio,at,1.01,expect.any(Function),{frameFps:8});
 expect(f.playback.read().view.time).toBe(at);
 f.ready();await tick(150);expect(f.playback.read().view.time).toBe(.125);
 await tick(500);expect(f.playback.read().view.time).toBe(.125);
 f.ready();await tick(516);expect(f.playback.read().view.time).toBe(.25);
 expect(f.player.followFrame).toHaveBeenLastCalledWith(.125,expect.any(Number));
});
it('does not jump backwards when lowering the preview rate at an off-grid playhead, and still loops',async()=>{
 localStorage.setItem(framePlaybackPreference,'false');const f=setup(false);
 await act(async()=>f.playback.dispatch({type:'seek',time:.7}));
 await act(async()=>f.setFps(8));
 await tick(10);expect(f.playback.read().view.time).toBe(.7);
 await tick(100);expect(f.playback.read().view.time).toBe(.75);
 await tick(320);expect(f.playback.read().view.time).toBe(0);
});
it('does not mistake a rounded audio sample for a loop when lowering preview FPS',async()=>{
 localStorage.setItem(framePlaybackPreference,'false');const f=setup();
 f.setAudioTime(.7);
 await act(async()=>f.playback.dispatch({type:'seek',time:.70001}));
 await act(async()=>f.setFps(8));
 await tick(10);expect(f.playback.read().view.time).toBe(.70001);
 f.setAudioTime(.8);await tick(100);expect(f.playback.read().view.time).toBe(.75);
 f.setAudioTime(.02);await tick(330);expect(f.playback.read().view.time).toBe(0);
});
it('uses complete sequential frames even with audio, and waits through slow preparation',async()=>{
 localStorage.setItem(framePlaybackPreference,'true');
 const f=setup();await tick(10);
 expect(f.player.play).toHaveBeenCalledWith(f.audio,0,1.01,expect.any(Function),{frameFps:30});
 expect(f.playback.read().view.time).toBe(0);
 f.ready();await tick(16);expect(f.playback.read().view.time).toBeCloseTo(1/30);
 await tick(250);expect(f.playback.read().view.time).toBeCloseTo(1/30);expect(f.hook.result.current.slow).toBe(true);
 f.ready();await tick(266);expect(f.playback.read().view.time).toBeCloseTo(2/30);
 expect(f.player.followFrame.mock.calls.at(-1)![1]).toBeLessThan(.4);
});
it('does not repeatedly grant a frame while waiting for the bounded audio cursor',async()=>{
 localStorage.setItem(framePlaybackPreference,'true');
 const f=setup();await tick(10);f.ready();f.setCanAdvance(false);
 await tick(16);await tick(32);await tick(48);
 expect(f.player.followFrame).toHaveBeenCalledTimes(1);expect(f.playback.read().view.time).toBe(0);
 f.setCanAdvance(true);await tick(64);expect(f.playback.read().view.time).toBeCloseTo(1/30);
});
it('combines one-shot playback with sequential audio and waits for its final grant before stopping',async()=>{
 localStorage.setItem(framePlaybackPreference,'true');
 const f=setup(true,true);await tick(10);
 expect(f.player.play).toHaveBeenLastCalledWith(f.audio,0,1.01,expect.any(Function),{once:true,frameFps:30});
 await act(async()=>f.playback.dispatch({type:'seek',time:1}));f.ready();f.setCanAdvance(false);
 await tick(30);expect(f.playback.read().view).toMatchObject({time:1,playing:true});
 expect(f.player.followFrame).toHaveBeenLastCalledWith(1,expect.any(Number));
 f.setCanAdvance(true);await tick(60);
 expect(f.playback.read().view).toMatchObject({time:1.01,playing:false});
 await tick(1000);expect(f.playback.read().view.time).toBe(1.01);
});
it('paces a one-shot silent preview at the selected rate and stops at its exact end',async()=>{
 localStorage.setItem(framePlaybackPreference,'true');
 const f=setup(false,true);await act(async()=>f.setFps(8));f.ready();
 await tick(125);expect(f.playback.read().view.time).toBe(.125);
 await tick(500);expect(f.playback.read().view.time).toBe(.125);
 await act(async()=>f.playback.dispatch({type:'seek',time:1}));f.ready();await tick(750);
 expect(f.playback.read().view).toMatchObject({time:1.01,playing:false});
});
it('restarts audio on a seek from any transport path and cancels stale work',async()=>{
 localStorage.setItem(framePlaybackPreference,'true');
 const f=setup();await tick(10);f.ready();await tick(16);
 await act(async()=>{f.playback.dispatch({type:'seek',time:.7});});
 expect(f.player.stop).toHaveBeenCalled();
 expect(f.player.play).toHaveBeenLastCalledWith(f.audio,.7,1.01,expect.any(Function),{frameFps:30});
 await tick(500);expect(f.playback.read().view.time).toBe(.7);
});
it('allows real-time skipping with or without audio and detects load while the switch is off',async()=>{
 localStorage.setItem(framePlaybackPreference,'false');
 const f=setup(false);await tick(100);expect(f.playback.read().view.time).toBeCloseTo(.1);
 await tick(300);expect(f.playback.read().view.time).toBeCloseTo(.3);expect(f.hook.result.current.slow).toBe(true);
 await act(async()=>f.hook.result.current.changeSequential(true));
 expect(localStorage.getItem(framePlaybackPreference)).toBe('true');
 await tick(600);expect(f.playback.read().view.time).toBeCloseTo(.3);
 f.ready();await tick(616);expect(f.playback.read().view.time).toBeCloseTo(1/3);
});
it('retains the real-time audio clock when disabled and stops it on pause',async()=>{
 localStorage.setItem(framePlaybackPreference,'false');const f=setup();await tick(10);
 f.setAudioTime(.8);await tick(30);expect(f.playback.read().view.time).toBeCloseTo(.8);
 expect(f.player.play.mock.calls[0][4]).toBeUndefined();
 await act(async()=>{f.playback.dispatch({type:'pause'});});
 expect(f.player.stop).toHaveBeenCalled();expect(callbacks.size).toBe(0);
});
it('hides the load shortcut after recovery despite normal display-refresh jitter',async()=>{
 localStorage.setItem(framePlaybackPreference,'false');const f=setup(false);
 await tick(0);f.ready();await tick(200);expect(f.hook.result.current.slow).toBe(true);
 let elapsed=200;
 for(let i=0;i<120;i++){f.ready();elapsed+=[25,42,33][i%3];await tick(elapsed);}
 expect(f.hook.result.current.slow).toBe(false);
});
it.each([true,false])('continues picture playback while monitoring is off and resumes sound at the playhead (sequential=%s)',async sequential=>{
 localStorage.setItem(framePlaybackPreference,String(sequential));const f=setup();await tick(10);
 if(sequential){f.ready();await tick(16);}else{f.setAudioTime(.4);await tick(16);}
 const before=f.playback.read().view.time;
 await act(async()=>f.setAudio(false));const plays=f.player.play.mock.calls.length,grants=f.player.followFrame.mock.calls.length;
 expect(f.player.stopPlayback).toHaveBeenCalled();expect(f.playback.read().view.playing).toBe(true);expect(f.playback.read().view.time).toBe(before);
 await tick(100);expect(f.player.play).toHaveBeenCalledTimes(plays);expect(f.player.followFrame).toHaveBeenCalledTimes(grants);
 if(sequential){expect(f.playback.read().view.time).toBe(before);f.ready();await tick(116);}
 expect(f.playback.read().view.time).toBeGreaterThan(before);
 const resume=f.playback.read().view.time;await act(async()=>f.setAudio(true));
 expect(f.player.play).toHaveBeenLastCalledWith(f.audio,resume,1.01,expect.any(Function),sequential?{frameFps:30}:undefined);
 expect(f.playback.read().view.time).toBe(resume);expect(f.playback.read().view.playing).toBe(true);
});

it('pauses Pro playback and reports audio activation failure without a late clock advance',async()=>{
 const f=setup();await tick(10);
 const failed=f.player.play.mock.calls[0][3],error=new Error('请在 Studio 点击播放');
 await act(async()=>failed(error));
 expect(f.playback.read().view.playing).toBe(false);expect(f.failed).toHaveBeenCalledWith(error);
 const at=f.playback.read().view.time;await tick(5000);expect(f.playback.read().view.time).toBe(at);
});

it('keeps the play intent when muting during asynchronous audio preparation and ignores its late completion',async()=>{
 const playback=createPlaybackController({duration:1.01,playing:true});
 let release!:(audio:CompositionAudio)=>void;
 const load=vi.fn(()=>new Promise<CompositionAudio>(resolve=>{release=resolve;}));
 const player={running:false,play:vi.fn(),stop:vi.fn(),stopPlayback:vi.fn(),time:0};
 const options={playing:true,playback,audio:load as (()=>Promise<CompositionAudio>)|undefined,audioPlayer:player as unknown as ReturnType<typeof createCompositionAudioPlayer>,fps:30,buildId:'b',generation:'1',revision:1,displayed:{current:undefined},displayedAt:{current:0},failed:vi.fn(),once:true,framePlayback:false};
 const hook=renderHook(()=>usePreviewPlayback(options));
 expect(playback.read().view.starting).toBe(true);
 await act(async()=>{options.audio=undefined;hook.rerender();});
 expect(playback.read().view.playing).toBe(true);expect(playback.read().view.starting).toBeUndefined();
 await tick(500);expect(playback.read().view.time).toBe(.5);
 await act(async()=>release({sampleRate:48000} as CompositionAudio));
 expect(player.play).not.toHaveBeenCalled();expect(options.failed).not.toHaveBeenCalled();
 await tick(1011);expect(playback.read().view).toMatchObject({time:1.01,playing:false});
 await tick(1500);expect(playback.read().view.time).toBe(1.01);
});
it('does not start asynchronously loaded audio after a pause or renderer replacement',async()=>{
 const playback=createPlaybackController({duration:3,playing:true});
 let release!:(audio:CompositionAudio)=>void;
 const player={running:false,play:vi.fn(),stop:vi.fn(),stopPlayback:vi.fn(),time:0};
 const hook=renderHook(()=>usePreviewPlayback({playing:true,playback,audio:()=>new Promise<CompositionAudio>(resolve=>{release=resolve;}),audioPlayer:player as unknown as ReturnType<typeof createCompositionAudioPlayer>,fps:30,buildId:'b',generation:'1',revision:1,displayed:{current:undefined},displayedAt:{current:0},failed:vi.fn(),once:true,framePlayback:false}));
 await act(async()=>{playback.dispatch({type:'pause'});});hook.unmount();
 await act(async()=>release({sampleRate:48000} as CompositionAudio));
 expect(player.play).not.toHaveBeenCalled();expect(playback.read().view.time).toBe(0);
});

it('keeps the requested playhead when loading an asynchronous audio source fails',async()=>{
 const playback=createPlaybackController({duration:4,time:1.25,playing:true});
 const player={running:false,play:vi.fn(),stop:vi.fn(),stopPlayback:vi.fn(),time:.1};
 const failed=vi.fn(),error=new Error('Audio module failed to load');
 renderHook(()=>usePreviewPlayback({playing:true,playback,audio:async()=>{throw error;},audioPlayer:player as unknown as ReturnType<typeof createCompositionAudioPlayer>,fps:30,buildId:'b',generation:'1',revision:1,displayed:{current:undefined},displayedAt:{current:0},failed,once:true,framePlayback:false}));
 await act(async()=>{});
 expect(playback.read().view).toMatchObject({playing:false,time:1.25,error:error.message,lastFailure:{time:1.25}});
 expect(player.play).not.toHaveBeenCalled();expect(failed).toHaveBeenCalledWith(error);
});

it.each([0.5, 2, 3] as const)('advances silent and audio playback at %sx and forwards rate options to audioPlayer', async rate => {
 const silent = setup(false, false, 10);
 await act(async () => silent.hook.result.current.setMode(rate));
 expect(silent.hook.result.current.mode).toBe(rate);
 expect(silent.hook.result.current.sequential).toBe(false);
 expect(localStorage.getItem(framePlaybackPreference)).toBe('false');
 await tick(500);
 expect(silent.playback.read().view.time).toBeCloseTo(Math.floor(0.5 * rate * 30) / 30, 5);
 silent.hook.unmount();

 now = 0; callbacks.clear();
 const withAudio = setup(true, true, 10);
 await act(async () => withAudio.hook.result.current.setMode(rate));
 expect(withAudio.player.play).toHaveBeenLastCalledWith(withAudio.audio, 0, 10, expect.any(Function), { once: true, rate });
 withAudio.setAudioTime(0.5 * rate);
 await tick(500);
 expect(withAudio.playback.read().view.time).toBeCloseTo(Math.floor(0.5 * rate * 30) / 30, 5);
});

it.each([8, 30])('caps automatic picture updates at %s fps while advancing 3 seconds of project time in 1 second at 3x', async previewFps => {
 const f = setup(false, false, 10);
 await act(async () => { f.setFps(previewFps); f.hook.result.current.setMode(3); });
 const times: number[] = [];
 const unsub = f.playback.subscribe(() => { times.push(f.playback.read().view.time); });
 for (let ms = 16; ms <= 1000; ms += 16) await tick(ms);
 await tick(1000);
 unsub();
 expect(times.length).toBeLessThanOrEqual(previewFps);
 expect(f.playback.read().view.time).toBeCloseTo(3, 5);
});

it.each([true, false])('continues from the exact unquantized clock without rewinding when switching speed mid-playback (withAudio=%s)', async withAudio => {
 const f = setup(withAudio, false, 10);
 await act(async () => f.setFps(8));
 if (withAudio) {
  f.setAudioTime(1.125); await tick(1125);
  expect(f.playback.read().view.time).toBe(1.125);
  f.setAudioTime(1.240); await tick(1240);
  expect(f.playback.read().view.time).toBe(1.125);
 } else {
  await tick(1125); expect(f.playback.read().view.time).toBe(1.125);
  await tick(1240); expect(f.playback.read().view.time).toBe(1.125);
 }
 await act(async () => f.hook.result.current.setMode(2));
 if (withAudio) {
  expect(f.player.play).toHaveBeenLastCalledWith(f.audio, 1.240, 10, expect.any(Function), { rate: 2 });
 } else {
  // At 1240 + 125 = 1365ms at 2x from 1.240 -> 1.490s -> quantized at 8fps to 1.375s (never rewinding to 1.125s + 0.25 = 1.375? Wait check 1240 + 100ms = 1.44s vs 1.325s; check 1240 + 125ms -> 1.490 vs 1.375 -> 1.375; check 1240 + 150ms -> 1.540 -> 1.5s whereas rewound 1.125 + 0.3 = 1.425 -> 1.375s!)
  await tick(1390);
  expect(f.playback.read().view.time).toBe(1.5);
 }
 // Switching from 2x into sequential mode must align startTime to view.time so frame grants never deadlock.
 if (withAudio) {
  await act(async () => f.hook.result.current.setMode('sequential'));
  expect(f.player.play).toHaveBeenLastCalledWith(f.audio, 1.125, 10, expect.any(Function), { frameFps: 8 });
  f.ready(1.125);
  await tick(1300);
  expect(f.player.followFrame).toHaveBeenCalledWith(1.125, expect.any(Number));
  expect(f.playback.read().view.time).toBe(1.25);
 }
});

it('preserves unquantized resume time across rapid double speed switches while audio is preparing and clears it on external seek', async () => {
 const playback = createPlaybackController({ duration: 10, playing: true });
 const displayed = { current: undefined as DisplayedFrame | undefined }, displayedAt = { current: 0 };
 let audioTime = 0, releaseSecond!: () => void;
 let playCount = 0;
 const player = {
  running: true,
  play: vi.fn<ReturnType<typeof createCompositionAudioPlayer>['play']>(async () => {
   if (++playCount === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
  }),
  stop: vi.fn(), stopPlayback: vi.fn(), followFrame: vi.fn(),
  get time() { return audioTime; }, get canAdvanceFrame() { return true; },
 };
 const audio = { sampleRate: 48000 } as CompositionAudio;
 const hook = renderHook(() => usePreviewPlayback({
  playing: true, playback, audio, audioPlayer: player as unknown as ReturnType<typeof createCompositionAudioPlayer>,
  fps: 8, buildId: 'b', generation: 'g', revision: 1, displayed, displayedAt,
 }));
 audioTime = 1.125; await tick(1125);
 audioTime = 1.240; await tick(1240);
 await act(async () => hook.result.current.setMode(2));
 expect(player.play).toHaveBeenLastCalledWith(audio, 1.240, 10, expect.any(Function), { rate: 2 });
 // Switch again to 3x before the 2x audio start has resolved.
 await act(async () => hook.result.current.setMode(3));
 expect(player.play).toHaveBeenLastCalledWith(audio, 1.240, 10, expect.any(Function), { rate: 3 });
 releaseSecond();
 // External seek discards any pending resume and restarts from the explicit seek target.
 await act(async () => playback.dispatch({ type: 'seek', time: 4.5 }));
 expect(player.play).toHaveBeenLastCalledWith(audio, 4.5, 10, expect.any(Function), { rate: 3 });
});

it.each([0.5, 3] as const)('does not falsely flag slow playback at %sx under normal preview cadence', async rate => {
 const f = setup(false, false, 20);
 await act(async () => { f.setFps(8); f.hook.result.current.setMode(rate); });
 let elapsed = 0;
 f.ready();
 for (let i = 0; i < 20; i++) {
  elapsed += 125;
  await tick(elapsed);
  f.ready();
 }
 expect(f.hook.result.current.slow).toBe(false);
});

it('keeps sequential and numeric playback rates mutually exclusive, syncs localStorage, and locks sequential off when framePlayback is false', async () => {
 const f = setup(false, false, 10);
 await act(async () => f.hook.result.current.setMode('sequential'));
 expect(f.hook.result.current.mode).toBe('sequential');
 expect(f.hook.result.current.sequential).toBe(true);
 expect(localStorage.getItem(framePlaybackPreference)).toBe('true');
 await act(async () => f.hook.result.current.setMode(1.5));
 expect(f.hook.result.current.mode).toBe(1.5);
 expect(f.hook.result.current.sequential).toBe(false);
 expect(localStorage.getItem(framePlaybackPreference)).toBe('false');
 await act(async () => f.hook.result.current.changeSequential(true));
 expect(f.hook.result.current.mode).toBe('sequential');
 expect(localStorage.getItem(framePlaybackPreference)).toBe('true');
 await act(async () => f.hook.result.current.changeSequential(false));
 expect(f.hook.result.current.mode).toBe(1);
 expect(localStorage.getItem(framePlaybackPreference)).toBe('false');

 // Locked to real-time (StudioViewer): framePlayback=false rejects 'sequential' while still applying rate.
 const playback = createPlaybackController({ duration: 10, playing: true });
 const viewer = renderHook(({ mode }: { mode: PreviewPlaybackMode }) => usePreviewPlayback({
  playing: true, playback, audio: undefined,
  audioPlayer: { running: false, play: vi.fn(), stop: vi.fn(), stopPlayback: vi.fn(), time: 0 } as unknown as ReturnType<typeof createCompositionAudioPlayer>,
  fps: 30, buildId: 'b', generation: 'g', revision: 1,
  displayed: { current: undefined }, displayedAt: { current: 0 }, framePlayback: false, mode,
 }), { initialProps: { mode: 2 as PreviewPlaybackMode } });
 expect(viewer.result.current.mode).toBe(2);
 expect(viewer.result.current.sequential).toBe(false);
 viewer.rerender({ mode: 'sequential' });
 expect(viewer.result.current.mode).toBe(1);
 expect(viewer.result.current.sequential).toBe(false);
});

it('hands off live audio cursor when switching speed while initial multi-block prefetch is still pending', async () => {
 let deviceTime = 0;
 class StubAudioContext {
  state: AudioContextState = 'running';
  get currentTime() { return deviceTime; }
  resume = async () => {};
  suspend = async () => {};
  close = async () => { this.state = 'closed'; };
  createGain = () => ({ gain: { value: 1, setTargetAtTime() {} }, connect() {}, disconnect() {} });
  createChannelSplitter = () => ({ connect() {}, disconnect() {} });
  createAnalyser = () => ({ fftSize: 2048, getFloatTimeDomainData() {}, disconnect() {} });
  createBuffer = (_ch: number, length: number, sampleRate: number) => ({
   length, sampleRate, getChannelData: () => new Float32Array(length),
  });
  createBufferSource = () => ({
   buffer: null as unknown, playbackRate: { value: 1 },
   onended: null as (() => void) | null,
   connect() {}, disconnect() {}, start() {}, stop() {},
  });
  addEventListener() {}
  removeEventListener() {}
 }
 vi.stubGlobal('AudioContext', StubAudioContext);
 const player = createCompositionAudioPlayer({ metering: false });
 const playback = createPlaybackController({ duration: 5, playing: true });
 const displayed = { current: undefined as DisplayedFrame | undefined }, displayedAt = { current: 0 };
 const makeChunk = (span: number): AudioChunk => {
  const frames = Math.round(span * 48000);
  return { sampleRate: 48000, channels: [new Float32Array(frames), new Float32Array(frames)] };
 };
 let releaseSecond!: () => void;
 let calls = 0;
 const starts: number[] = [];
 const audio: CompositionAudio = {
  sampleRate: 48000, numberOfChannels: 2, instanceIds: ['sound'], prepare: async () => {},
  render: vi.fn(async (start: number, span: number, signal?: AbortSignal) => {
   starts.push(start);
   if (++calls === 2) {
    await new Promise<void>((resolve, reject) => {
     releaseSecond = resolve;
     signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
   }
   return makeChunk(span);
  }),
 };
 const hook = renderHook(() => usePreviewPlayback({
  playing: true, playback, audio, audioPlayer: player,
  fps: 30, buildId: 'b', generation: 'g', revision: 1, displayed, displayedAt,
 }));
 // Flush microtasks so block 1 is scheduled (playing=true from 0.04s) while block 2 stays pending.
 await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
 expect(player.running).toBe(true);
 expect(calls).toBe(2);
 // Device clock advances to 105ms -> 65ms into block 1. Switching to 2x must resume from 0.065s, not 0s.
 deviceTime = 0.105;
 await act(async () => hook.result.current.setMode(2));
 await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
 expect(starts[2]).toBeCloseTo(0.065, 5);
 releaseSecond();
 hook.unmount();
 await player.dispose();
});

it('keeps short-loop 3x picture updates within preview fps and resumes smoothly when switching speed right after a loop wrap', async () => {
 // 0.5s loop at 8 fps and 3x wraps 6 times/sec, yet automatic seeks stay <= 8/sec.
 const shortLoop = setup(false, false, 0.5);
 await act(async () => { shortLoop.setFps(8); shortLoop.hook.result.current.setMode(3); });
 const seeks: number[] = [];
 const unsub = shortLoop.playback.subscribe(() => { seeks.push(shortLoop.playback.read().view.time); });
 for (let ms = 16; ms <= 1000; ms += 16) await tick(ms);
 await tick(1000);
 unsub();
 expect(seeks.length).toBeLessThanOrEqual(8);
 expect(seeks.length).toBeGreaterThanOrEqual(6);
 shortLoop.hook.unmount();

 // 2s loop at 8 fps: switch speed to 2x right after wall-clock wraps past 2.000s (at 2.005s) while view.time is 1.875s.
 now = 0; callbacks.clear();
 const wrapSwitch = setup(false, false, 2);
 await act(async () => wrapSwitch.setFps(8));
 await tick(1875);
 expect(wrapSwitch.playback.read().view.time).toBe(1.875);
 now = 2005;
 await act(async () => wrapSwitch.hook.result.current.setMode(2));
 // Next allowed 8 fps fence is 2005 + 125 = 2130ms (at = 0.005 + 0.125 * 2 = 0.255 -> target 0.25s).
 await tick(2130);
 expect(wrapSwitch.playback.read().view.time).toBe(0.25);
});

it.each([1, 2, 3] as const)('does not treat an earlier RAF timestamp than performance.now() as a loop wrap in once/waitForFrame playback (%sx)', async rate => {
 const playback = createPlaybackController({ duration: 4, time: 1, playing: true });
 const displayed = { current: { time: 1, buildId: 'b', generation: 'g', revision: 1, draft: false } as DisplayedFrame | undefined };
 const displayedAt = { current: 1000 };
 const player = { running: false, play: vi.fn(), stop: vi.fn(), stopPlayback: vi.fn(), time: 1 };
 now = 1000.6;
 renderHook(() => usePreviewPlayback({
  playing: true, playback, audio: undefined,
  audioPlayer: player as unknown as ReturnType<typeof createCompositionAudioPlayer>,
  fps: 8, buildId: 'b', generation: 'g', revision: 1,
  displayed, displayedAt, once: true, framePlayback: false, mode: rate, waitForFrame: true,
 }));
 // RAF callback timestamp (1000.0) precedes performance.now() (1000.6) by 0.6ms.
 await act(async () => {
  const work = [...callbacks.values()];
  callbacks.clear();
  work.forEach(fn => fn(1000));
 });
 expect(playback.read().view.time).toBe(1);
});

it('does not write localStorage in controlled mode when the host rejects a mode change', async () => {
 localStorage.setItem(framePlaybackPreference, 'false');
 const onModeChange = vi.fn(); // Host rejects (e.g. locked) without updating controlled mode.
 const f = setup(false, false, 10);
 await act(async () => f.setControlledMode(1, onModeChange));
 await act(async () => f.hook.result.current.setMode('sequential'));
 expect(onModeChange).toHaveBeenCalledWith('sequential');
 expect(localStorage.getItem(framePlaybackPreference)).toBe('false');
 expect(f.hook.result.current.mode).toBe(1);
});
