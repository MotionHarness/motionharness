// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import type {StandardConfig} from '@motionharness/project-format';
import type {StandardValues} from '@motionharness/sdk/standard';
import {mountScene} from '../src/standard/scene.js';
import {mountStandardHost as mountStandardFrameHost} from '../src/standard/frame-entry.js';
import {createStandardViewport, type StandardState} from '../src/standard/viewport.js';
import {createSandboxedStandardPreview, createStandardPreview} from '../src/standard/preview-client.js';
import {mountStandardPreview} from '../src/standard/preview-host.js';
import {previewProtocol, standardStudioProtocol} from '../src/standard/preview-protocol.js';
import {mountStandardStudioRuntime} from '../src/standard/studio-runtime.js';
import {mountStandardCaptureHost} from '../src/standard/capture-host.js';

const plainConfig: StandardConfig = {
  version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'scene.js', width: 320, height: 180, duration: 4, fps: 30,
};

const paramConfig: StandardConfig = {
  ...plainConfig,
  parameters: {
    title: {kind: 'text', default: 'Default Title'},
    speed: {kind: 'number', default: 1, min: 0, max: 10, unit: 'x'},
    rows: {
      kind: 'table',
      identity: 'id',
      columns: {id: {kind: 'text', default: 'a'}, score: {kind: 'number', default: 10}},
      default: [{id: 'a', score: 10}],
    },
  },
};

Object.defineProperty(document, 'fonts', {value: {ready: Promise.resolve()}, configurable: true});

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.head.replaceChildren();
  document.body.replaceChildren();
  delete (window as unknown as Record<string, unknown>).__mhStandard;
  delete (window as unknown as Record<string, unknown>).__mhBuildId;
  delete (window as unknown as Record<string, unknown>).__mhFrameSession;
});

it('exposes frozen initial context.values and updates at the same time without remounting', async () => {
  const root = document.createElement('div');
  const seen: {initial?: StandardValues; frames: Array<{time: number; values: StandardValues}>} = {frames: []};
  let mounts = 0;
  const input = {title: 'Saved', speed: 2, rows: [{id: 'r1', score: 42}]};
  const scene = await mountScene({
    config: paramConfig,
    buildId: 'b1',
    values: input,
    createScene(context) {
      mounts++;
      seen.initial = context.values;
      return {
        prepareFrame(time, values) {
          seen.frames.push({time, values});
        },
        dispose() {},
      };
    },
  }, root);

  input.title = 'Mutated';
  input.rows[0].score = 999;
  expect(seen.initial).toEqual({title: 'Saved', speed: 2, rows: [{id: 'r1', score: 42}]});
  expect(Object.isFrozen(seen.initial)).toBe(true);
  expect(Object.isFrozen(seen.initial!.rows)).toBe(true);
  expect(Object.isFrozen((seen.initial!.rows as readonly Record<string, unknown>[])[0])).toBe(true);

  await scene.prepareFrame(1);
  await scene.prepareFrame(2);
  expect(seen.frames[0].values).toBe(seen.initial);
  expect(seen.frames[1].values).toBe(seen.initial);

  const next = {title: 'Updated', speed: 3, rows: [{id: 'r2', score: 88}]};
  await scene.prepareFrame(2, false, next);
  expect(mounts).toBe(1);
  expect(seen.frames[2]).toEqual({time: 2, values: next});
  expect(seen.frames[2].values).not.toBe(seen.initial);
  await scene.prepareFrame(2.5);
  expect(seen.frames[3].values).toBe(seen.frames[2].values);
  await scene.dispose();
});

it('falls back to config.parameters defaults and keeps plain no-param scenes empty and frozen', async () => {
  let fromDefaults: StandardValues | undefined;
  const withDefaults = await mountScene({
    config: paramConfig,
    buildId: 'b1',
    createScene(context) {
      fromDefaults = context.values;
      return {prepareFrame() {}, dispose() {}};
    },
  }, document.createElement('div'));
  expect(fromDefaults).toEqual({title: 'Default Title', speed: 1, rows: [{id: 'a', score: 10}]});
  await withDefaults.dispose();

  let plainValues: StandardValues | undefined;
  let frameValues: StandardValues | undefined;
  const plain = await mountScene({
    config: plainConfig,
    buildId: 'b1',
    createScene(context) {
      plainValues = context.values;
      return {
        prepareFrame(_time, values) { frameValues = values; },
        dispose() {},
      };
    },
  }, document.createElement('div'));
  await plain.prepareFrame(0.5);
  expect(plainValues).toEqual({});
  expect(Object.isFrozen(plainValues)).toBe(true);
  expect(frameValues).toBe(plainValues);
  await plain.dispose();
});

it('isolates queued async prepareFrame snapshots and rejects invalid values cleanly', async () => {
  let releaseFirst!: () => void;
  const barrier = new Promise<void>(resolve => { releaseFirst = resolve; });
  const observed: Array<{time: number; title: unknown; afterAwait: unknown}> = [];
  const scene = await mountScene({
    config: paramConfig,
    buildId: 'b1',
    values: {title: 'Initial', speed: 1, rows: []},
    createScene: () => ({
      async prepareFrame(time, values) {
        const before = values.title;
        if (before === 'First') await barrier;
        observed.push({time, title: before, afterAwait: values.title});
      },
      dispose() {},
    }),
  }, document.createElement('div'));

  const firstInput = {title: 'First', speed: 1, rows: []};
  const first = scene.prepareFrame(1, false, firstInput);
  firstInput.title = 'Tampered';
  const second = scene.prepareFrame(1, false, {title: 'Second', speed: 2, rows: []});
  await expect(scene.prepareFrame(1, false, {bad: Number.NaN} as unknown as StandardValues)).rejects.toThrow(/Invalid Standard parameter value/);
  releaseFirst();
  await Promise.all([first, second]);
  expect(observed).toEqual([
    {time: 1, title: 'First', afterAwait: 'First'},
    {time: 1, title: 'Second', afterAwait: 'Second'},
  ]);
  await scene.dispose();
});

it('reads the saved snapshot embedded in the native preview page', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const snapshot = document.createElement('script');
  snapshot.type = 'application/json';
  snapshot.id = 'mh-standard-values';
  snapshot.textContent = JSON.stringify({title: 'FromHost', speed: 4, rows: []});
  document.head.append(snapshot);
  let seen: StandardValues | undefined;
  await mountStandardFrameHost({
    config: paramConfig,
    buildId: 'b1',
    createScene(context) {
      seen = context.values;
      return {prepareFrame() {}, dispose() {}};
    },
  });
  expect(seen).toEqual({title: 'FromHost', speed: 4, rows: []});
  const standard = (window as unknown as {__mhStandard: {dispose(): Promise<void>}}).__mhStandard;
  await standard.dispose();
});

it('propagates values across single and double-buffered viewports without redundant copies', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const v1: StandardValues = {title: 'V1', speed: 1, rows: [{id: 'a', score: 1}]};
  const v2: StandardValues = {title: 'V2', speed: 2, rows: [{id: 'a', score: 2}]};
  const state: StandardState = {
    projectType: 'standard', schema: paramConfig, buildId: 'b1', generation: 'g1', styles: [], sourceCurrent: true,
    document: {revision: 1, settings: paramConfig, audio: [], values: v1},
  };
  const viewport = createStandardViewport(container, 'http://localhost/s', state, undefined, true);
  const buffers: Array<{element: HTMLIFrameElement & {__mhInitialValues?: StandardValues}; prepare: ReturnType<typeof vi.fn>}> = [];
  const attachLatest = () => {
    const frames = container.querySelectorAll('iframe');
    const element = frames[frames.length - 1] as HTMLIFrameElement & {__mhInitialValues?: StandardValues};
    const prepare = vi.fn().mockResolvedValue(undefined);
    Object.assign(element.contentWindow!, {__mhStandard: {prepareFrame: prepare, stopNativeVideo() {}, dispose: async () => {}}});
    element.dispatchEvent(new Event('load'));
    const entry = {element, prepare};
    buffers.push(entry);
    return entry;
  };

  const p0 = viewport.prepareFrame(0);
  const buf0 = attachLatest();
  await p0;
  expect(buf0.element.__mhInitialValues).toEqual(v1);
  expect(buf0.prepare).toHaveBeenLastCalledWith(0, false);

  const p1 = viewport.prepareFrame(0, undefined, false, v2);
  const buf1 = attachLatest();
  await p1;
  expect(buf1.element.__mhInitialValues).toEqual(v2);
  expect(buf1.prepare).toHaveBeenLastCalledWith(0, false);

  await viewport.prepareFrame(0.5, undefined, false, v2);
  expect(buf0.prepare).toHaveBeenLastCalledWith(0.5, false, v2);

  await viewport.prepareFrame(1, undefined, false, v2);
  expect(buf1.prepare).toHaveBeenLastCalledWith(1, false);

  await viewport.dispose();
});

it('elides unchanged values on PreviewTarget wire messages and strips values from receipts', async () => {
  vi.useFakeTimers();
  const ports: Array<{port1: MockPort; port2: MockPort}> = [];
  class MockPort {
    onmessage: ((event: {data: unknown}) => void) | null = null;
    messages: unknown[] = [];
    postMessage(data: unknown) { this.messages.push(data); }
    start() {}
    close = vi.fn();
  }
  vi.stubGlobal('MessageChannel', class {
    port1 = new MockPort();
    port2 = new MockPort();
    constructor() { ports.push(this); }
  });
  const v1: StandardValues = {title: 'One', speed: 1, rows: [{id: 'a', score: 1}]};
  const v2: StandardValues = {title: 'Two', speed: 2, rows: [{id: 'a', score: 2}]};
  const state: StandardState = {
    projectType: 'standard', schema: paramConfig, buildId: 'b1', generation: 'g1', styles: [], sourceCurrent: true,
    document: {revision: 1, settings: paramConfig, audio: [], values: v1},
  };
  const presented = vi.fn();
  const failed = vi.fn();
  const client = createStandardPreview(document.body, 'http://127.0.0.1:5000/s/tok', state, {presented, failed});
  const connect = vi.spyOn(client.element.contentWindow!, 'postMessage').mockImplementation(() => {});
  window.dispatchEvent(new MessageEvent('message', {
    source: client.element.contentWindow,
    origin: 'http://localhost:5000',
    data: {protocol: previewProtocol, type: 'ready'},
  }));
  expect(connect).toHaveBeenCalledWith(expect.objectContaining({type: 'connect', revision: 1, values: v1}), 'http://localhost:5000', expect.any(Array));

  const port = ports[0].port1;
  client.setTarget({time: 0, epoch: 1, revision: 1, values: v1});
  expect(port.messages).toEqual([{type: 'target', target: {id: 1, epoch: 1, revision: 1, time: 0, buildId: 'b1', generation: 'g1'}}]);
  port.onmessage!({data: {type: 'frame', presented: true, frame: {id: 1, epoch: 1, revision: 1, time: 0, buildId: 'b1', generation: 'g1'}}});

  client.setTarget({time: 0, epoch: 2, revision: 2, values: v2});
  expect(port.messages.at(-1)).toEqual({type: 'target', target: {id: 2, epoch: 2, revision: 2, time: 0, buildId: 'b1', generation: 'g1', values: v2}});
  port.onmessage!({data: {type: 'frame', presented: true, frame: {id: 2, epoch: 2, revision: 2, time: 0, buildId: 'b1', generation: 'g1'}}});
  expect(presented).toHaveBeenLastCalledWith({id: 2, epoch: 2, revision: 2, time: 0, buildId: 'b1', generation: 'g1'});

  client.setTarget({time: 0.5, epoch: 2, revision: 2, values: v2});
  expect(port.messages.at(-1)).toEqual({type: 'target', target: {id: 3, epoch: 2, revision: 2, time: 0.5, buildId: 'b1', generation: 'g1'}});
  expect(() => client.setTarget({time: 0.5, epoch: 2, revision: 2, values: {bad: Number.POSITIVE_INFINITY} as unknown as StandardValues})).toThrow('Invalid Standard preview target');
  expect(failed).not.toHaveBeenCalled();
  await client.dispose();
});

it('propagates values end-to-end through isolated sandboxed studio runtime without remounting', async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="root"></div>';
  const frames: Array<{time: number; values: StandardValues}> = [];
  let mounts = 0;
  let initial: StandardValues | undefined;
  vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
  const runtimeHandle = mountStandardStudioRuntime({
    config: paramConfig,
    buildId: 'b1',
    createScene(context) {
      mounts++;
      initial = context.values;
      return {
        prepareFrame(time, values) { frames.push({time, values}); },
        dispose() {},
      };
    },
  });
  const replies: Array<{type: string; frame: Record<string, unknown>; presented?: boolean}> = [];
  const port = {
    onmessage: undefined as ((event: {data: unknown}) => void) | undefined,
    postMessage: (data: {type: string; frame: Record<string, unknown>; presented?: boolean}) => replies.push(data),
    start() {},
    close: vi.fn(),
  };
  const v1: StandardValues = {title: 'Start', speed: 1, rows: [{id: 'a', score: 1}]};
  const v2: StandardValues = {title: 'Edited', speed: 5, rows: [{id: 'b', score: 9}]};
  const connectEvent = new MessageEvent('message', {
    source: window.parent,
    origin: 'https://studio.example',
    data: {protocol: standardStudioProtocol, type: 'connect', generation: 'g1', revision: 1, styles: [], values: v1},
  });
  Object.defineProperty(connectEvent, 'ports', {value: [port]});
  window.dispatchEvent(connectEvent);

  port.onmessage!({data: {type: 'target', target: {id: 1, epoch: 1, revision: 1, time: 1, buildId: 'b1', generation: 'g1'}}});
  await vi.advanceTimersByTimeAsync(0);
  expect(mounts).toBe(1);
  expect(initial).toEqual(v1);
  expect(frames[0]).toEqual({time: 1, values: v1});
  expect(replies[0].frame).not.toHaveProperty('values');

  port.onmessage!({data: {type: 'target', target: {id: 2, epoch: 2, revision: 2, time: 1, buildId: 'b1', generation: 'g1', values: v2}}});
  await vi.advanceTimersByTimeAsync(0);
  expect(mounts).toBe(1);
  expect(frames[1]).toEqual({time: 1, values: v2});
  expect(replies[1]).toEqual({type: 'frame', presented: true, frame: {id: 2, epoch: 2, revision: 2, time: 1, buildId: 'b1', generation: 'g1'}});

  port.onmessage!({data: {type: 'target', target: {id: 3, epoch: 2, revision: 2, time: 1.5, buildId: 'b1', generation: 'g1'}}});
  await vi.advanceTimersByTimeAsync(0);
  expect(frames[2].values).toBe(frames[1].values);
  runtimeHandle.dispose();
});

it('updates values on a reused Standard capture surface at the same time without remounting', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const session = mountStandardCaptureHost({buildId: 'b1', config: paramConfig});
  const prepare = vi.fn().mockResolvedValue(undefined);
  const dispose = vi.fn().mockResolvedValue(undefined);
  const v1: StandardValues = {title: 'First', speed: 1, rows: [{id: 'a', score: 1}]};
  const v2: StandardValues = {title: 'Second', speed: 2, rows: [{id: 'a', score: 2}]};

  const firstRender = session.render({
    requestId: 1,
    buildId: 'b1',
    buildBase: 'http://localhost/build/b1',
    time: 1,
    document: {revision: 1, settings: paramConfig, audio: [], values: v1},
    request: {width: 320, height: 180},
    styles: [],
    assets: [],
  });
  const iframe = document.querySelector('iframe') as HTMLIFrameElement & {__mhInitialValues?: StandardValues};
  expect(iframe.__mhInitialValues).toEqual(v1);
  Object.assign(iframe.contentWindow!, {__mhStandard: {prepareFrame: prepare, stopNativeVideo() {}, dispose}});
  iframe.dispatchEvent(new Event('load'));
  const r1 = await firstRender;
  expect(r1.sceneReused).toBe(false);
  expect(prepare).toHaveBeenLastCalledWith(1, false);

  const r2 = await session.render({
    requestId: 2,
    buildId: 'b1',
    buildBase: 'http://localhost/build/b1',
    time: 2,
    document: {revision: 1, settings: paramConfig, audio: [], values: {title: 'First', speed: 1, rows: [{id: 'a', score: 1}]}},
    request: {width: 320, height: 180},
    styles: [],
    assets: [],
  });
  expect(r2.sceneReused).toBe(true);
  expect(prepare).toHaveBeenLastCalledWith(2, false);

  const r3 = await session.render({
    requestId: 3,
    buildId: 'b1',
    buildBase: 'http://localhost/build/b1',
    time: 2,
    document: {revision: 2, settings: paramConfig, audio: [], values: v2},
    request: {width: 320, height: 180},
    styles: [],
    assets: [],
  });
  expect(r3.sceneReused).toBe(true);
  expect(document.querySelectorAll('iframe')).toHaveLength(1);
  expect(prepare).toHaveBeenLastCalledWith(2, false, v2);
  await session.dispose();
  expect(dispose).toHaveBeenCalledOnce();
});

it('rejects malformed values on direct preview host connect without creating a viewport', () => {
  document.head.innerHTML = '<meta name="mh-base" content="/s/tok"><meta name="mh-parent-origin" content="http://127.0.0.1:5000">';
  document.body.innerHTML = '<div id="root"></div>';
  vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
  mountStandardPreview({config: paramConfig, buildId: 'b1'});
  const port = {onmessage: undefined as unknown, postMessage: vi.fn(), start() {}, close: vi.fn()};
  const event = new MessageEvent('message', {
    source: window.parent,
    origin: 'http://127.0.0.1:5000',
    data: {protocol: previewProtocol, type: 'connect', generation: 'g1', revision: 1, styles: [], values: {bad: {nested: true}}},
  });
  Object.defineProperty(event, 'ports', {value: [port]});
  window.dispatchEvent(event);
  expect(port.onmessage).toBeUndefined();
});

it('passes initial values through sandboxed preview client handshake', async () => {
  vi.useFakeTimers();
  const ports: Array<{port1: {onmessage: unknown; messages: unknown[]; postMessage(data: unknown): void; close: ReturnType<typeof vi.fn>}; port2: {close: ReturnType<typeof vi.fn>}}> = [];
  vi.stubGlobal('MessageChannel', class {
    port1 = {onmessage: null, messages: [] as unknown[], postMessage(data: unknown) { this.messages.push(data); }, close: vi.fn()};
    port2 = {close: vi.fn()};
    constructor() { ports.push(this); }
  });
  const v1: StandardValues = {title: 'Sandboxed', speed: 1, rows: []};
  const state: StandardState = {
    projectType: 'standard', schema: paramConfig, buildId: 'b1', generation: 'g1', styles: [], sourceCurrent: true,
    document: {revision: 1, settings: paramConfig, audio: [], values: v1},
  };
  const runtimeBase = 'https://preview.example/studio/token/';
  const preview = createSandboxedStandardPreview(document.body, `${runtimeBase}studio/runtime.html`, state, {presented() {}, failed() {}}, {runtimeBase});
  const connect = vi.spyOn(preview.element.contentWindow!, 'postMessage').mockImplementation(() => {});
  window.dispatchEvent(new MessageEvent('message', {
    source: preview.element.contentWindow,
    origin: 'null',
    data: {protocol: standardStudioProtocol, type: 'ready', buildId: 'b1', audio: []},
  }));
  expect(connect).toHaveBeenCalledWith(expect.objectContaining({protocol: standardStudioProtocol, type: 'connect', values: v1}), '*', expect.any(Array));
  await preview.dispose();
});
