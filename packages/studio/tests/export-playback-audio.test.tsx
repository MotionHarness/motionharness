import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useExportPreviewPlayback } from '../src/studio/useExportPreviewPlayback.js';
import type { ProExportPreviewSource } from '../src/studio/ExportCompositionPreview.js';
import type { Composition } from '@motionharness/sdk';
import { createDirectWorkRuntime } from '../src/studio/work-runtime-direct.js';
import { installAudioContextStub, installRafClock } from './helpers/raf-clock.js';
const testState = vi.hoisted(() => ({ gesture: false, requireGesture: false }));
vi.mock('@motionharness/core/composition-audio', async importOriginal => {
  const { createCompositionAudioPlayer } = await importOriginal<typeof import('@motionharness/core/composition-audio')>();
  return { createCompositionAudioPlayer, hasCompositionAudio: () => true, createCompositionAudio: () => ({
    sampleRate: 48000, numberOfChannels: 2, instanceIds: ['audio'], prepare: async () => {},
    render: async (_at: number, length: number) => ({ sampleRate: 48000, channels: [new Float32Array(Math.round(length * 48000)), new Float32Array(Math.round(length * 48000))] }),
  }) };
});
const composition = {} as Composition<any>;
const input = { buildId: 'one', generation: '1', runtime: createDirectWorkRuntime({ composition }), frame: { document: { revision: 0 }, schema: {}, resources: {} } } as unknown as ProExportPreviewSource;
let clock: ReturnType<typeof installRafClock>, audioStub: ReturnType<typeof installAudioContextStub>;
beforeEach(() => {
  testState.gesture = false; testState.requireGesture = false;
  clock = installRafClock();
  audioStub = installAudioContextStub({
    resume: async ctx => {
      if (testState.requireGesture && !testState.gesture && ctx.state !== 'running') throw new Error('User activation required');
      ctx.state = 'running';
    },
  });
});
const tick = () => clock.tick(0);
function mount(start: number, end: number) {
  return renderHook(() => {
    const [time, seek] = useState(start);
    return { time, ...useExportPreviewPlayback({ input, time, range: { start, end }, fps: 30, enabled: true, seek }) };
  });
}
it('stops a preview after a fractional endpoint is rounded down to an audio sample', async () => {
  const { result } = mount(0, 1.234567);
  await act(async () => { result.current.ready(0); result.current.toggle(); });
  audioStub.current.currentTime = 2;
  await tick();
  expect(result.current.playing).toBe(false);
  expect(clock.pending).toBe(0);
});
it('does not request a picture before the export start while the audio clock is priming', async () => {
  const start = .41501, { result } = mount(start, .925);
  await act(async () => { result.current.ready(start); result.current.toggle(); });
  audioStub.current.currentTime = .016;
  await tick();
  expect(result.current.time).toBe(start);
});
it('resumes during the interaction and reuses that context after waiting for the first picture',async()=>{
 testState.requireGesture=true;
 const {result}=mount(.25,1);
 act(()=>{
  testState.gesture=true;result.current.toggle();
  expect(audioStub.current.resume).toHaveBeenCalledTimes(1);expect(audioStub.scheduled).toBe(0);
  testState.gesture=false;
 });
 await tick();expect(audioStub.created).toBe(1);expect(audioStub.scheduled).toBe(0);
 act(()=>result.current.ready(.25));await tick();
 expect(audioStub.created).toBe(1);expect(audioStub.scheduled).toBeGreaterThan(0);expect(result.current.error).toBe('');
});
