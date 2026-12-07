// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useExportPreviewPlayback } from '../src/studio/useExportPreviewPlayback.js';
import type { ProExportPreviewSource } from '../src/studio/ExportCompositionPreview.js';
import type { Composition } from '@motionharness/sdk';
import { createDirectWorkRuntime } from '../src/studio/work-runtime-direct.js';
const testState = vi.hoisted(() => ({ context: { currentTime: 0 },created:0,resumed:0,scheduled:0,gesture:false,requireGesture:false }));
vi.mock('@motionharness/core/composition-audio', async importOriginal => {
  const { createCompositionAudioPlayer } = await importOriginal<typeof import('@motionharness/core/composition-audio')>();
  return { createCompositionAudioPlayer, hasCompositionAudio: () => true, createCompositionAudio: () => ({
    sampleRate: 48000, numberOfChannels: 2, instanceIds: ['audio'], prepare: async () => {},
    render: async (_at: number, length: number) => ({ sampleRate: 48000, channels: [new Float32Array(Math.round(length * 48000)), new Float32Array(Math.round(length * 48000))] }),
  }) };
});
const composition = {} as Composition<any>;
const input = { buildId: 'one', generation: '1', runtime: createDirectWorkRuntime({ composition }), frame: { document: { revision: 0 }, schema: {}, resources: {} } } as unknown as ProExportPreviewSource;
let frames: Map<number, FrameRequestCallback>, sequence: number;
beforeEach(() => {
  frames = new Map(); sequence = 0;
  testState.created=0;testState.resumed=0;testState.scheduled=0;testState.gesture=false;testState.requireGesture=false;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++sequence, fn); return sequence; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  class Context {
    state='suspended';currentTime = 0; destination = {}; constructor() { testState.context = this;testState.created++; }
    async resume() {testState.resumed++;if(testState.requireGesture&&!testState.gesture&&this.state!=='running')throw new Error('User activation required');this.state='running';}
    async close() {this.state='closed';}
    createGain() { return { gain: { value: 1, setTargetAtTime() {} }, connect() {}, disconnect() {} }; }
    createChannelSplitter() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 2048, getFloatTimeDomainData() {}, disconnect() {} }; }
    createBuffer(_: number, length: number) { return { getChannelData: () => new Float32Array(length) }; }
    createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, onended: null, connect() {}, disconnect() {}, start() {testState.scheduled++;}, stop() {} }; }
  }
  vi.stubGlobal('AudioContext', Context);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function tick() { await act(async () => { const work = [...frames.values()]; frames.clear(); for (const fn of work) fn(0); }); }
function mount(start: number, end: number) {
  return renderHook(() => {
    const [time, seek] = useState(start);
    return { time, ...useExportPreviewPlayback({ input, time, range: { start, end }, fps: 30, enabled: true, seek }) };
  });
}
it('stops a preview after a fractional endpoint is rounded down to an audio sample', async () => {
  const { result } = mount(0, 1.234567);
  await act(async () => { result.current.ready(0); result.current.toggle(); });
  testState.context.currentTime = 2;
  await tick();
  expect(result.current.playing).toBe(false);
  expect(frames.size).toBe(0);
});
it('does not request a picture before the export start while the audio clock is priming', async () => {
  const start = .41501, { result } = mount(start, .925);
  await act(async () => { result.current.ready(start); result.current.toggle(); });
  testState.context.currentTime = .016;
  await tick();
  expect(result.current.time).toBe(start);
});
it('resumes during the interaction and reuses that context after waiting for the first picture',async()=>{
 testState.requireGesture=true;
 const {result}=mount(.25,1);
 act(()=>{
  testState.gesture=true;result.current.toggle();
  expect(testState.resumed).toBe(1);expect(testState.scheduled).toBe(0);
  testState.gesture=false;
 });
 await tick();expect(testState.created).toBe(1);expect(testState.scheduled).toBe(0);
 act(()=>result.current.ready(.25));await tick();
 expect(testState.created).toBe(1);expect(testState.scheduled).toBeGreaterThan(0);expect(result.current.error).toBe('');
});
