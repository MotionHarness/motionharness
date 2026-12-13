import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useExportPreviewPlayback } from '../src/studio/useExportPreviewPlayback.js';
import type { ExportPreviewSource } from '../src/studio/ExportCompositionPreview.js';
import type { StandardWorkRuntime } from '../src/standard/runtime.js';
import { installAudioContextStub } from './helpers/raf-clock.js';

const mocks = vi.hoisted(() => ({ created: vi.fn() }));
vi.mock('@motionharness/core/standard-audio', () => ({ createStandardAudio: (sources: unknown) => {
  mocks.created(sources);
  return { sampleRate: 48000, numberOfChannels: 2, instanceIds: ['0'], prepare: async () => {},
    render: async (_at: number, length: number) => ({ sampleRate: 48000, channels: [new Float32Array(Math.round(length * 48000)), new Float32Array(Math.round(length * 48000))] }) };
} }));
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  installAudioContextStub();
});
afterEach(() => { mocks.created.mockReset(); });

it('auditions the Standard export mix from the runtime\'s audio declarations', async () => {
  const sources = [{ src: 'https://host.invalid/build/7/assets/a.mp3', start: 0 }];
  const audioSources = vi.fn(async () => sources);
  const runtime = { mode: 'direct', capabilities: { exportPreview: true }, createPreview: vi.fn(), audioSources } as unknown as StandardWorkRuntime;
  const input = { kind: 'standard', runtime, buildId: 'b', generation: '7', state: { document: { revision: 0, audio: [{ src: 'a.mp3' }] } } } as unknown as ExportPreviewSource;
  const { result } = renderHook(() => {
    const [time, seek] = useState(0);
    return useExportPreviewPlayback({ input, time, range: { start: 0, end: 1 }, fps: 30, enabled: true, seek });
  });
  await act(async () => { result.current.ready(0); result.current.toggle(); });
  await vi.waitFor(() => expect(mocks.created).toHaveBeenCalledWith(sources));
  expect(audioSources).toHaveBeenCalledWith('7');
  expect(result.current.error).toBe('');
  act(() => result.current.pause());
});
