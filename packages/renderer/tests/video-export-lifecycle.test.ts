// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportMhDomVideo, type MhCaptureLayout } from "../src/dom-video-export";
import { createElementCaptureRenderer, createElementCaptureScene } from "../src/element-capture-renderer.js";
import { createMhMp4Encoder } from "../src/mp4-encoder";
import { createScreenshotRenderer } from '../src/screenshot-renderer.js';

const transport = vi.hoisted(() => ({
  events: [] as string[],
  frames: [] as number[],
  startError: null as Error | null,
  supported: ["avc"] as string[],
  requestedCodecs: [] as string[][],
  layout: null as { frameWidth: number; frameHeight: number } | null,
}));

vi.mock("mediabunny", () => ({
  BufferTarget: class { buffer = new ArrayBuffer(8); },
  Mp4OutputFormat: class {},
  Quality: class {},
  Output: class {
    state = "pending";
    constructor() { transport.events.push("encoder-created"); }
    addVideoTrack() {}
    async start() {
      if (transport.startError) throw transport.startError;
      this.state = "started";
    }
    async finalize() {
      transport.events.push("finalize");
      this.state = "finalized";
    }
    async cancel() {
      transport.events.push("cancel");
      this.state = "canceled";
    }
  },
  VideoSample: class {
    timestamp: number;
    constructor(_source: unknown, init: { timestamp: number }) { this.timestamp = init.timestamp; transport.events.push('sample-created'); }
    close() { transport.events.push('sample-close'); }
  },
  VideoSampleSource: class {
    async add(sample: {timestamp: number}) { transport.frames.push(sample.timestamp); }
    close() { transport.events.push('source-close'); }
  },
  CanvasSource: class {
    async add(timestamp: number) { transport.frames.push(timestamp); }
    close() { transport.events.push("source-close"); }
  },
  getFirstEncodableVideoCodec: async (codecs: string[]) => {
    transport.requestedCodecs.push(codecs);
    return codecs.find((codec) => transport.supported.includes(codec)) ?? null;
  },
}));

vi.mock("../src/capture-session", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/capture-session")>(),
  waitForCaptureReacquire: async () => false,
  stableCaptureViewport: async () => ({ width: 1024, height: 768 }),
  createFrameReader: () => ({ dispose: async () => { transport.events.push("reader-dispose"); } }),
}));

vi.mock("../src/capture-frames", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/capture-frames")>(),
  createCapturedMarkerTokenReader: () => () => null,
  captureTileWithRecovery: async () => ({
    displayWidth: transport.layout!.frameWidth,
    displayHeight: transport.layout!.frameHeight,
    codedWidth: transport.layout!.frameWidth,
    codedHeight: transport.layout!.frameHeight,
    close() {},
  }),
}));

beforeEach(() => {
  transport.events = [];
  transport.frames = [];
  transport.startError = null;
  transport.supported = ["avc"];
  transport.requestedCodecs = [];
  const track = {
    readyState: "live",
    restrictTo: async (target: unknown) => {
      if (target === null) transport.events.push("unrestrict");
    },
    stop: () => { transport.events.push("track-stop"); },
    applyConstraints: async () => {},
    getSettings: () => ({}),
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.stubGlobal("VideoEncoder", class {});
  vi.stubGlobal("RestrictionTarget", { fromElement: async () => ({}) });
  vi.stubGlobal("MediaStreamTrackProcessor", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: async () => stream } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect() {}, save() {}, restore() {}, drawImage() {},
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function captureOptions(controller = new AbortController()) {
  return {
    width: 320, height: 320, fps: 10, start: 1, length: .2,
    quality: "high" as const,
    signal: controller.signal,
    surface: {
      element: document.createElement("div"),
      captureViewport: () => ({ width: 1024, height: 768 }),
      fit: (layout: MhCaptureLayout) => { transport.layout = layout; },
      renderFrame: async (time: number) => { transport.events.push(`render-${time}`); },
      pulseCapture() {},
      renderTile: () => 0,
      commitTile: () => 1,
      dispose: async () => { transport.events.push("surface-dispose"); },
    },
  };
}

describe('host screenshots share encoding without display capture', () => {
  const request = { format: 'mp4', width: 1920, height: 1080, fps: 10, start: 2, duration: .2, quality: 'high' as const };
  function scene() {
    return {
      prepareFrame: vi.fn(async (_time: number) => {}),
      captureFrame: vi.fn(async (_frame: number) => new Blob(['png'], { type: 'image/png' })),
      dispose: vi.fn(async () => {}),
    };
  }
  it('encodes one complete host frame per timestamp without capture permissions or foreground state', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1920, height: 1080, close })));
    const capture = vi.spyOn(navigator.mediaDevices, 'getDisplayMedia');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const source = scene(), renderer = createScreenshotRenderer(), job = renderer.createJob(source, request);
    job.start();
    expect((await job.done).status).toBe('completed');
    expect(source.prepareFrame.mock.calls.map(args => args[0])).toEqual([2, 2.1]);
    expect(source.captureFrame.mock.calls.map(args => args[0])).toEqual([0, 1]);
    expect(transport.frames).toEqual([0, .1]);
    expect(close).toHaveBeenCalledTimes(2);
    expect(capture).not.toHaveBeenCalled();
    expect(source.dispose).toHaveBeenCalledTimes(1);
    expect(renderer.capabilities()).toMatchObject({ requiresUserAction: false, requiresForeground: false });
  });
  it('preserves the host PNG without re-encoding it', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1920, height: 1080, close })));
    const source = scene(), blob = new Blob(['original png'], { type: 'image/png' });
    source.captureFrame.mockResolvedValue(blob);
    const job = createScreenshotRenderer().createJob(source, { ...request, format: 'png' });
    job.start();
    expect(await job.done).toMatchObject({ status: 'completed', artifact: { blob } });
    expect(transport.frames).toEqual([]);
    expect(source.captureFrame).toHaveBeenCalledTimes(1);
    expect(source.dispose).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledOnce();
  });
  it.each(['png', 'mp4'])('rejects a %s screenshot with the wrong dimensions', async format => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 960, height: 540, close })));
    const source = scene(), job = createScreenshotRenderer().createJob(source, { ...request, format });
    job.start();
    expect(await job.done).toMatchObject({ status: 'failed', failure: { message: expect.stringContaining('dimensions differ') } });
    expect(transport.frames).toEqual([]);
    expect(close).toHaveBeenCalledOnce();
    if (format === 'mp4') expect(transport.events).toContain('cancel');
    expect(source.dispose).toHaveBeenCalledOnce();
  });
  it('bounds speculative frames and releases every created sample when cancelled', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1920, height: 1080, close() {} })));
    const source = scene(), job = createScreenshotRenderer().createJob(source, request);
    job.subscribe(event => { if (event.type === 'state' && event.state.progress?.completed === 1) job.cancel(); });
    job.start();
    expect(await job.done).toEqual({ status: 'cancelled' });
    expect(source.captureFrame.mock.calls.length).toBeLessThanOrEqual(2);
    expect(transport.events.filter(event => event === 'sample-close')).toHaveLength(transport.events.filter(event => event === 'sample-created').length);
    expect(source.dispose).toHaveBeenCalledOnce();
    expect(transport.events).not.toContain('finalize');
  });
});

describe("MP4 export resource ownership", () => {
  it("reports foreground recovery until the next output frame is captured", async () => {
    const states: string[] = [], statuses: string[] = [];
    await exportMhDomVideo({
      ...captureOptions(),
      onStatus: status => statuses.push(status),
      onForegroundState: state => {
        states.push(state);
        if (state === "paused") queueMicrotask(() => window.dispatchEvent(new Event("focus")));
      },
      onProgress: done => { if (done === 1) window.dispatchEvent(new Event("blur")); },
    });
    expect(states).toEqual(["active", "paused", "resuming", "active", "active"]);
    expect(transport.frames).toEqual([0, .1]);
    expect(statuses.join(" ")).not.toMatch(/分块|块\/帧|观察边缘/);
  });

  it("releases capture before flushing the encoder and keeps virtual timestamps", async () => {
    const blob = await exportMhDomVideo(captureOptions());
    expect(blob.type).toBe("video/mp4");
    expect(transport.frames).toEqual([0, .1]);
    expect(transport.requestedCodecs).toEqual([["avc"]]);
    expect(transport.events).toEqual([
      "render-1", "encoder-created", "render-1", "render-1.1",
      "unrestrict", "track-stop", "reader-dispose", "surface-dispose",
      "source-close", "finalize",
    ]);
  });

  it("cancels the encoder and disposes capture when the export is aborted between frames", async () => {
    const controller = new AbortController();
    await expect(exportMhDomVideo({
      ...captureOptions(controller),
      onProgress: () => controller.abort(),
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(transport.frames).toEqual([0]);
    expect(transport.events.slice(-5)).toEqual([
      "cancel", "unrestrict", "track-stop", "reader-dispose", "surface-dispose",
    ]);
    expect(transport.events).not.toContain("finalize");
  });

  it("cleans an encoder that fails during initialization, then releases capture", async () => {
    transport.startError = new Error("encoder initialization failed");
    await expect(exportMhDomVideo(captureOptions())).rejects.toBe(transport.startError);
    expect(transport.events.slice(-5)).toEqual([
      "cancel", "unrestrict", "track-stop", "reader-dispose", "surface-dispose",
    ]);
    expect(transport.events).not.toContain("finalize");
    expect(transport.frames).toEqual([]);
  });

  it("allows the fixed transport codec fallback without widening Element Capture support", async () => {
    transport.supported = ["vp9"];
    await expect(exportMhDomVideo(captureOptions())).rejects.toThrow("当前浏览器无法以 H.264 编码该尺寸");
    expect(transport.events).not.toContain("encoder-created");
    const encoder = await createMhMp4Encoder(document.createElement("canvas"), {
      fps: 30, quality: "high", codecs: ["avc", "hevc", "vp9", "av1"],
      unsupportedMessage: "no available video codec",
    });
    expect(encoder.codec).toBe("vp9");
    await encoder.output.cancel();
  });
});


describe("Element Capture Renderer Job delegates to the existing transport", () => {
  const request = { format: "mp4", width: 320, height: 320, fps: 10, start: 1, duration: .2, quality: "high" as const };
  it("uses a real action gate and releases capture before encoder finalize and Scene release", async () => {
    const options = captureOptions(), scene = createElementCaptureScene(options.surface, { logicalWidth: 320, logicalHeight: 320, release: () => { transport.events.push("scene-release"); } });
    const renderer = createElementCaptureRenderer(), job = renderer.createJob(scene, request);
    const native = navigator.mediaDevices.getDisplayMedia;
    let inClick = false;
    const acquisition = vi.spyOn(navigator.mediaDevices, "getDisplayMedia").mockImplementation(options => { expect(inClick).toBe(true); return native(options); });
    job.start(); await vi.waitFor(() => expect(job.read().phase).toBe("awaiting-action"));
    expect(acquisition).not.toHaveBeenCalled(); inClick = true; job.performAction(job.read().action!.id); inClick = false;
    const result = await job.done; expect(result.status).toBe("completed");
    if (result.status === "completed") { expect(result.artifact.mimeType).toBe("video/mp4"); expect(result.artifact.blob.size).toBe(8); }
    expect(transport.frames).toEqual([0, .1]);
    expect(transport.events.slice(-7)).toEqual(["unrestrict", "track-stop", "reader-dispose", "surface-dispose", "source-close", "finalize", "scene-release"]);
    expect(transport.events.filter(value => value === "surface-dispose")).toHaveLength(1);
  });
  it("takes the original PNG path without allocating an encoder", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["png bytes"], { type: "image/png" })));
    const options = captureOptions(), scene = createElementCaptureScene(options.surface, { logicalWidth: 320, logicalHeight: 320 });
    const job = createElementCaptureRenderer().createJob(scene, { ...request, format: "png" });
    const reports: unknown[] = []; job.subscribe(event => { if (event.type === "diagnostic") reports.push(event.data); });
    job.start(); await vi.waitFor(() => expect(job.read().action).toBeDefined()); job.performAction(job.read().action!.id);
    const result = await job.done; expect(result.status).toBe("completed");
    if (result.status === "completed") expect(result.artifact.mimeType).toBe("image/png");
    expect(reports).toHaveLength(1); expect(transport.events).not.toContain("encoder-created");
    expect(transport.events.filter(value => value === "surface-dispose")).toHaveLength(1);
  });
  it("cancels after one encoded frame with no finalization or completed artifact", async () => {
    const options = captureOptions(), scene = createElementCaptureScene(options.surface, { logicalWidth: 320, logicalHeight: 320 });
    const job = createElementCaptureRenderer().createJob(scene, request);
    job.subscribe(event => { if (event.type === "state" && event.state.progress?.completed === 1 && event.state.phase === "rendering") job.cancel(); });
    job.start(); await vi.waitFor(() => expect(job.read().action).toBeDefined()); job.performAction(job.read().action!.id);
    expect(await job.done).toEqual({ status: "cancelled" }); expect(transport.frames).toEqual([0]);
    expect(transport.events).not.toContain("finalize"); expect(transport.events).toContain("cancel");
    expect(transport.events.filter(value => value === "surface-dispose")).toHaveLength(1);
  });
  it("stops every late native track after cancellation during the permission prompt", async () => {
    let grant!: (stream: MediaStream) => void;
    vi.spyOn(navigator.mediaDevices, "getDisplayMedia").mockImplementation(() => new Promise(resolve => { grant = resolve; }));
    const options = captureOptions(), scene = createElementCaptureScene(options.surface, { logicalWidth: 320, logicalHeight: 320 });
    const job = createElementCaptureRenderer().createJob(scene, request);
    let finished = false; void job.done.then(() => { finished = true; });
    job.start(); await vi.waitFor(() => expect(job.read().action).toBeDefined()); job.performAction(job.read().action!.id); job.cancel();
    await new Promise(resolve => setTimeout(resolve, 0)); expect(finished).toBe(false); expect(job.read().phase).toBe("cancelling");
    const secondScene = createElementCaptureScene(captureOptions().surface, { logicalWidth: 320, logicalHeight: 320 });
    expect(() => createElementCaptureRenderer().createJob(secondScene, request)).toThrow(/one Element Capture job/);
    const first = { stop: vi.fn() }, second = { stop: vi.fn() }; grant({ getTracks: () => [first, second] } as unknown as MediaStream);
    expect(await job.done).toEqual({ status: "cancelled" }); expect(first.stop).toHaveBeenCalledTimes(1); expect(second.stop).toHaveBeenCalledTimes(1);
    const subsequent = createElementCaptureRenderer().createJob(secondScene, request); subsequent.cancel(); await subsequent.done;
    expect(transport.events).not.toContain("encoder-created"); expect(job.read().phase).toBe("cancelled");
  });
  it("owns a single Scene per task, snapshots request values and rejects overlapping jobs", async () => {
    const options = captureOptions(), scene = createElementCaptureScene(options.surface, { logicalWidth: 320, logicalHeight: 320 });
    const mutable = { ...request }, renderer = createElementCaptureRenderer(), job = renderer.createJob(scene, mutable);
    expect(() => createElementCaptureRenderer().createJob(scene, request)).toThrow(/one Element Capture job/);
    mutable.start = 100; mutable.duration = 100;
    job.start(); await vi.waitFor(() => expect(job.read().action).toBeDefined()); job.performAction(job.read().action!.id); await job.done;
    expect(transport.frames).toEqual([0, .1]); expect(transport.events[0]).toBe("render-1");
    expect(() => renderer.createJob(scene, request)).toThrow(/fresh Scene/);
  });
  it("does not reserve the realm or consume a Scene when a synchronous method getter throws", async () => {
    const options = captureOptions(), renderer = createElementCaptureRenderer(), dispose = vi.fn();
    const broken = { surface: options.surface, logicalWidth: 320, logicalHeight: 320, get prepareFrame(): never { throw new Error("scene not ready"); }, dispose };
    expect(() => renderer.createJob(broken, request)).toThrow("scene not ready");
    expect(dispose).not.toHaveBeenCalled();
    const next = renderer.createJob(createElementCaptureScene(options.surface, { logicalWidth: 320, logicalHeight: 320 }), request);
    next.cancel(); expect(await next.done).toEqual({ status: "cancelled" });
  });
  it("reports missing capabilities and still releases the accepted Scene", async () => {
    vi.stubGlobal("navigator", {});
    const options = captureOptions(), release = vi.fn(), scene = createElementCaptureScene(options.surface, { logicalWidth: 320, logicalHeight: 320, release });
    const renderer = createElementCaptureRenderer(); expect(renderer.capabilities().available).toBe(false);
    const job = renderer.createJob(scene, request); job.start();
    expect(await job.done).toMatchObject({ status: "failed", failure: { code: "renderer_unavailable" } }); expect(release).toHaveBeenCalledTimes(1);
  });
});


describe("Scene closing boundary", () => {
  it("closes synchronously when dispose is requested and shares the asynchronous cleanup promise", async () => {
    const options = captureOptions(), render = vi.spyOn(options.surface, "renderFrame"), release = vi.fn();
    const scene = createElementCaptureScene(options.surface, { logicalWidth: 320, logicalHeight: 320, release });
    const cleanup = scene.dispose();
    await expect(scene.prepareFrame(1, { signal: new AbortController().signal })).rejects.toMatchObject({ code: "scene_disposed" });
    expect(scene.dispose()).toBe(cleanup); await cleanup;
    expect(render).not.toHaveBeenCalled(); expect(release).toHaveBeenCalledTimes(1);
    expect(transport.events.filter(value => value === "surface-dispose")).toHaveLength(1);
  });
});

it('bounds two render workers and encodes out-of-order completions in frame order', async () => {
  let first!: (blob: Blob) => void;
  const blocked = new Promise<Blob>(resolve => { first = resolve; });
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 320, height: 180, close() {} })));
  const captured: number[] = [];
  const job = createScreenshotRenderer().createJob({
    concurrentFrames: 2,
    async prepareFrame() {},
    async captureFrame(index) { captured.push(index); return index === 0 ? blocked : new Blob(['png'], { type: 'image/png' }); },
    async dispose() {},
  }, { format: 'mp4', width: 320, height: 180, fps: 10, start: 1, duration: .4, quality: 'high' });
  job.start();
  await vi.waitFor(() => expect(captured).toEqual([0, 1]));
  expect(transport.frames).toEqual([]);
  first(new Blob(['png'], { type: 'image/png' }));
  expect((await job.done).status).toBe('completed');
  expect(transport.frames).toEqual([0, .1, .2, .3]);
  expect(transport.events.filter(event => event === 'sample-close')).toHaveLength(4);
});

it('cancels speculative worker requests when another frame fails', async () => {
  const dispose = vi.fn(async () => {}), aborted = vi.fn();
  const job = createScreenshotRenderer().createJob({
    concurrentFrames: 2, async prepareFrame() {}, dispose,
    async captureFrame(index, signal) {
      if (index === 0) throw new Error('failed frame');
      return new Promise<Blob>((_resolve, reject) => {
        signal.addEventListener('abort', () => { aborted(); reject(signal.reason); }, { once: true });
      });
    },
  }, { format: 'mp4', width: 320, height: 180, fps: 10, start: 1, duration: .4, quality: 'high' });
  job.start();
  expect(await job.done).toMatchObject({ status: 'failed', failure: { message: 'failed frame' } });
  expect(aborted).toHaveBeenCalledOnce(); expect(dispose).toHaveBeenCalledOnce();
});
