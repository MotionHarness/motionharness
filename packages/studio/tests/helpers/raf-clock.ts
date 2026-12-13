import { act } from '@testing-library/react';
import { vi, type Mock } from 'vitest';

export function installRafClock() {
  let now = 0;
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    const id = ++nextId;
    callbacks.set(id, fn);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    callbacks.delete(id);
  });
  return {
    get now() { return now; },
    set now(ms: number) { now = ms; },
    get pending() { return callbacks.size; },
    reset() { now = 0; nextId = 0; callbacks.clear(); },
    flush(ms = now) {
      now = ms;
      const work = [...callbacks.values()];
      callbacks.clear();
      for (const fn of work) fn(now);
    },
    async tick(ms = now) {
      await act(async () => {
        now = ms;
        const work = [...callbacks.values()];
        callbacks.clear();
        for (const fn of work) fn(now);
      });
    },
  };
}

export interface StubAudioContextInstance {
  state: string;
  currentTime: number;
  destination: object;
  onstatechange: (() => void) | null;
  resume: Mock<() => Promise<void>>;
  close(): Promise<void>;
}

export interface AudioContextStubHandle {
  Context: new () => StubAudioContextInstance;
  contexts: StubAudioContextInstance[];
  readonly current: StubAudioContextInstance;
  readonly created: number;
  readonly scheduled: number;
  reset(): void;
}

export function installAudioContextStub(options: {
  initialState?: string;
  getCurrentTime?: () => number;
  resume?: (ctx: StubAudioContextInstance) => Promise<void>;
  onStart?: (rate: number) => void;
} = {}): AudioContextStubHandle {
  const contexts: StubAudioContextInstance[] = [];
  let scheduled = 0;
  class StubAudioContext implements StubAudioContextInstance {
    state = options.initialState ?? 'suspended';
    #time = 0;
    destination = {};
    onstatechange: (() => void) | null = null;
    constructor() { contexts.push(this); }
    get currentTime() { return options.getCurrentTime ? options.getCurrentTime() : this.#time; }
    set currentTime(value: number) { this.#time = value; }
    resume = vi.fn(async (): Promise<void> => {
      if (options.resume) return await options.resume(this);
      this.state = 'running';
    });
    suspend = async () => {};
    async close() { this.state = 'closed'; }
    addEventListener() {}
    removeEventListener() {}
    createGain() { return { gain: { value: 1, setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() }; }
    createChannelSplitter() { return { connect: vi.fn(), disconnect: vi.fn() }; }
    createAnalyser() { return { fftSize: 2048, getFloatTimeDomainData: vi.fn(), disconnect: vi.fn() }; }
    createBuffer(_: number, length: number, sampleRate = 48000) { return { length, sampleRate, getChannelData: () => new Float32Array(length) }; }
    createBufferSource() {
      const node = {
        buffer: null as unknown,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: () => { scheduled++; options.onStart?.(node.playbackRate.value); },
        stop: vi.fn(),
      };
      return node;
    }
  }
  vi.stubGlobal('AudioContext', StubAudioContext);
  return {
    Context: StubAudioContext,
    contexts,
    get current() { return contexts.at(-1)!; },
    get created() { return contexts.length; },
    get scheduled() { return scheduled; },
    reset() { contexts.length = 0; scheduled = 0; },
  };
}
