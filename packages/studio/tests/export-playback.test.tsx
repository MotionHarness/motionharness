// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { useExportPreviewPlayback } from '../src/studio/useExportPreviewPlayback.js';
import type { ProExportPreviewSource as ExportPreviewSource } from '../src/studio/ExportCompositionPreview.js';
import type { Composition } from '@motionharness/sdk';
import { createDirectWorkRuntime } from '../src/studio/work-runtime-direct.js';
const audio = vi.hoisted(() => ({ at: 0, activate:vi.fn(async()=>{}), play: vi.fn(), stop: vi.fn(), dispose: vi.fn(async () => {}), mix: vi.fn() }));
vi.mock('@motionharness/core/composition-audio', () => ({
  hasCompositionAudio: () => true,
  createCompositionAudio: (...args: unknown[]) => { audio.mix(...args); return 'authored-mix'; },
  createCompositionAudioPlayer: () => ({ get time() { return audio.at; }, activate:audio.activate, play: audio.play, stop: audio.stop, dispose: audio.dispose }),
}));
const composition = {} as Composition<any>;
const input = { buildId: 'one', generation: '1', runtime: createDirectWorkRuntime({ composition }), frame: { document: { revision: 0 }, schema: {}, resources: {} } } as unknown as ExportPreviewSource;
let frames: Map<number, FrameRequestCallback>, sequence: number;
beforeEach(() => {
  vi.clearAllMocks(); frames = new Map(); sequence = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++sequence, callback); return sequence; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  audio.play.mockImplementation(async (_mix, at) => { audio.at = at; });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function tick() { await act(async () => { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(0); }); }
function setup(at = 1.315) {
  return renderHook(({ enabled }) => {
    const [time, seek] = useState(at);
    const playback = useExportPreviewPlayback({ input, time, range: { start: .415, end: 1.325 }, fps: 30, enabled, seek });
    return { time, ...playback };
  }, { initialProps: { enabled: true } });
}
it('waits for the first complete frame, plays the authored mix once and samples from a non-grid range start', async () => {
  const { result } = setup();
  act(() => result.current.toggle()); expect(result.current.time).toBe(.415);
  expect(audio.activate).toHaveBeenCalledOnce();expect(audio.play).not.toHaveBeenCalled();
  await tick(); expect(audio.play).not.toHaveBeenCalled();
  act(() => result.current.ready(.415)); await tick();
  expect(audio.play).toHaveBeenCalledWith('authored-mix', .415, 1.325, expect.any(Function), { once: true });
  expect(audio.mix).toHaveBeenCalledWith(input.frame.document, input.frame.schema, input.frame.resources, { composition });
  audio.at = .51; await tick(); expect(result.current.time).toBeCloseTo(.415 + 2 / 30);
  audio.at = .7; await tick(); expect(result.current.time).toBeCloseTo(.415 + 2 / 30); // Pending frame is not starved.
  act(() => result.current.ready(result.current.time)); await tick(); expect(result.current.time).toBeCloseTo(.415 + 8 / 30);
  audio.at = 1.8; await tick(); expect(result.current.playing).toBe(false); expect(result.current.time).toBeCloseTo(1.315);expect(frames.size).toBe(0);
});
it('resumes from a paused interior time and cancels all clocks before export or unmount', async () => {
  const view = setup(.615);
  act(() => { view.result.current.ready(.615); view.result.current.toggle(); }); await tick();
  expect(audio.play).toHaveBeenLastCalledWith('authored-mix', .615, 1.325, expect.any(Function), { once: true });
  act(() => view.result.current.pause()); expect(view.result.current.time).toBe(.615); expect(frames.size).toBe(0);
  act(() => view.result.current.toggle()); await tick();expect(view.result.current.playing).toBe(true);
  view.rerender({ enabled: false });expect(view.result.current.playing).toBe(false);expect(frames.size).toBe(0);
  act(() => view.result.current.toggle());expect(view.result.current.playing).toBe(false);
  view.unmount();expect(audio.dispose).toHaveBeenCalled();
});
it('surfaces device failures and stops the picture transport', async () => {
  const { result } = setup(.615);
  act(() => { result.current.ready(.615); result.current.toggle(); }); await tick();
  act(() => audio.play.mock.calls[0][3](new Error('Device interrupted')));
  expect(result.current.error).toBe('Device interrupted');expect(result.current.playing).toBe(false);expect(frames.size).toBe(0);
});
it('ignores an old activation rejection after a later preview starts',async()=>{
 let reject!:(error:Error)=>void;
 audio.activate.mockImplementationOnce(()=>new Promise<void>((_resolve,failed)=>{reject=failed;}));
 const {result}=setup(.615);
 act(()=>result.current.toggle());act(()=>result.current.pause());
 await act(async()=>{result.current.ready(.615);result.current.toggle();});
 await act(async()=>reject(new Error('Old activation failed')));
 expect(result.current.playing).toBe(true);expect(result.current.error).toBe('');expect(audio.play).toHaveBeenCalledOnce();
});
