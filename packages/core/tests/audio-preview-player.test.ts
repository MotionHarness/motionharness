import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createFrameAudioPlayback} from '../src/composition/audio-preview-player.js';
import type {CompositionAudio} from '../src/composition/audio.js';

let nodes: FakeNode[];
class FakeNode {
  messages: any[] = [];
  port = {onmessage: null as ((event: {data: any}) => void) | null, close: vi.fn(), postMessage: (data: any) => this.messages.push(data)};
  connect = vi.fn(); disconnect = vi.fn(); addEventListener = vi.fn(); removeEventListener = vi.fn();
  constructor() { nodes.push(this); }
}
beforeEach(() => {nodes=[];vi.useFakeTimers();vi.stubGlobal('AudioWorkletNode',FakeNode);});
afterEach(() => {vi.useRealTimers();vi.unstubAllGlobals();});
function fixture(render?: CompositionAudio['render']) {
  const context={currentTime:0,audioWorklet:{addModule:vi.fn(async()=>{})}};
  const audio:CompositionAudio={sampleRate:48000,numberOfChannels:2,instanceIds:[],prepare:async()=>{},
    render:render??vi.fn(async(_start,span)=>({sampleRate:48000,channels:[new Float32Array(Math.round(span*48000)),new Float32Array(Math.round(span*48000))]}))};
  const abort=new AbortController(),failed=vi.fn();
  return {context,audio,abort,failed,start:(once=false)=>createFrameAudioPlayback(context as unknown as AudioContext,{} as AudioNode,audio,.9,1.01,30,failed,abort.signal,once)};
}
it('bounds prefetch, crosses a non-grid loop and releases only displayed intervals',async()=>{
 const f=fixture(),player=await f.start(),node=nodes[0];
 const audio=node.messages.filter(m=>m.type==='audio');
 expect(audio[0].start).toBe(43200);expect(audio[0].channels[0].length).toBe(5280);
 expect(audio.length).toBeLessThanOrEqual(4);
 expect(node.messages.some(m=>m.type==='grant')).toBe(false);
 await vi.advanceTimersByTimeAsync(10000);
 expect(node.messages.filter(m=>m.type==='audio').length).toBe(4);
 player.followFrame(.9,.5);player.followFrame(.9,.5);
 expect(node.messages.filter(m=>m.type==='grant')).toHaveLength(1);
 player.followFrame(1,.5);expect(player.canAdvance).toBe(false);
 player.followFrame(0,.5);
 expect(node.messages.at(-1)).toEqual({type:'grant',until:50080,rate:.5});
 player.stop();await vi.advanceTimersByTimeAsync(10);
 expect(node.disconnect).toHaveBeenCalledOnce();expect(node.port.close).toHaveBeenCalledOnce();
});
it('aborts a pending PCM render without releasing stale samples or reporting an error',async()=>{
 let release!:(value:any)=>void;
 const f=fixture(async()=>await new Promise(resolve=>{release=resolve;}));
 const pending=f.start();for(let i=0;i<10&&!release;i++)await Promise.resolve();
 expect(release).toBeDefined();f.abort.abort();
 release({sampleRate:48000,channels:[new Float32Array(5280),new Float32Array(5280)]});
 await pending;await vi.advanceTimersByTimeAsync(10);
 expect(nodes[0].messages.map(m=>m.type)).toEqual(['stop']);
 expect(nodes[0].disconnect).toHaveBeenCalledOnce();expect(f.failed).not.toHaveBeenCalled();
});
it('cleans up a failed renderer and reports a genuine failure once',async()=>{
 const f=fixture(async()=>{throw new Error('decode failure');});
 await f.start();await vi.advanceTimersByTimeAsync(100);
 expect(f.failed).toHaveBeenCalledOnce();expect(nodes[0].disconnect).toHaveBeenCalledOnce();
});
it('plays the complete final partial frame once without wrapping or prefetching another cycle',async()=>{
 const f=fixture(),player=await f.start(true),node=nodes[0];
 expect(node.messages.filter(m=>m.type==='audio')).toHaveLength(1);
 player.followFrame(1,1);
 node.port.onmessage!({data:{position:48000,rate:1,moving:true,limit:48480,at:0}});
 expect(player.canAdvance).toBe(false);
 f.context.currentTime=.009;expect(player.canAdvance).toBe(false);
 f.context.currentTime=.01;expect(player.canAdvance).toBe(true);expect(player.time).toBe(1.01);
 f.context.currentTime=10;await vi.advanceTimersByTimeAsync(200);
 expect(player.time).toBe(1.01);expect(f.audio.render).toHaveBeenCalledTimes(1);
 expect(f.failed).not.toHaveBeenCalled();player.stop();
});
