// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {MessageChannel, MessagePort} from 'node:worker_threads';
import {createTemplateExperience, type TemplateIdentity, type TemplateTarget} from '../src/template-preview.js';

const runtime = {format: 'mh-template-runtime', version: 1, projectType: 'standard', sourceSha256: 'a'.repeat(64), toolchainDigest: 'sha256:' + 'b'.repeat(64), buildId: 'c'.repeat(64), settings: {width: 800, height: 450, duration: 4, fps: 30}, config: {version: 3, runtimeVersion: 1, projectType: 'standard', entry: 'scene.js', width: 800, height: 450, duration: 4, fps: 30}, entry: 'experience.html', frame: 'frame.html', cover: 'cover.png', styles: [], assets: []};
const flush = async () => {for (let index = 0; index < 5; index++) await new Promise<void>(accept => setImmediate(accept));};

beforeEach(() => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  vi.stubGlobal('MessageChannel', MessageChannel);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.replaceChildren();});

async function connected(networkDelay = 0) {
  const container = document.createElement('div'); document.body.append(container);
  const controller = createTemplateExperience({container, runtime, runtimeBase: 'https://preview.example/runtime/version/', versionId: 'version', manifestSha256: 'd'.repeat(64)});
  const iframe = container.querySelector('iframe')!;
  vi.advanceTimersByTime(networkDelay);
  const identity: TemplateIdentity = {protocol: 'mh-template-preview-v1', session: new URL(iframe.src).searchParams.get('session')!, versionId: 'version', manifestSha256: 'd'.repeat(64), buildId: runtime.buildId};
  let child: MessagePort | undefined;
  const targets: TemplateTarget[] = [];
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation((...args: unknown[]) => {
    const transfer = args[2];
    if (Array.isArray(transfer) && transfer[0] instanceof MessagePort) {
      child = transfer[0];
      child.on('message', (value: {type: string; target?: TemplateTarget}) => {if (value.type === 'target' && value.target) targets.push(value.target);});
    }
  });
  window.dispatchEvent(new MessageEvent('message', {source: iframe.contentWindow, data: {...identity, type: 'ready'}}));
  await flush();
  if (!child) throw new Error('Missing child port');
  const port = child;
  const presented = async (target: TemplateTarget) => {port.postMessage({...identity, type: 'presented', epoch: target.epoch, requestId: target.requestId, revision: target.revision, time: target.time}); await flush();};
  return {container, controller, targets, port, identity, presented, close: () => {controller.dispose(); port.close();}};
}

describe('template preview channel ownership', () => {
  it('allows a slow initial network load before enforcing frame processing deadlines', async () => {
    const test = await connected(20_000);
    try {
      expect(test.controller.getSnapshot().error).toBeUndefined();
      await test.presented(test.targets[0]);
      expect(test.controller.getSnapshot().ready).toBe(true);
      test.controller.seek(1); await flush();
      vi.advanceTimersByTime(15_001); await flush();
      expect(test.controller.getSnapshot().error).toContain('respond');
    } finally {test.close();}
  });
  it('does not resurrect a disposed controller from delayed retry or playback operations', async () => {
    const test = await connected();
    test.close();
    const state = test.controller.getSnapshot();
    test.controller.retry(); test.controller.play(); test.controller.pause(); test.controller.seek(2); test.controller.dispose();
    expect(test.container.querySelector('iframe')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(test.controller.getSnapshot()).toBe(state);
  });

  it('invalidates the failed channel so a late receipt cannot clear timeout or restart playback', async () => {
    const test = await connected();
    try {
      const first = test.targets[0];
      await test.presented(first);
      test.controller.play(); await flush();
      const pending = test.targets.at(-1)!;
      vi.advanceTimersByTime(15_001); await flush();
      expect(test.controller.getSnapshot().error).toMatch('respond');
      expect(test.controller.getSnapshot().playing).toBe(false);
      expect(test.container.querySelector('iframe')).toBeNull();
      await test.presented(pending);
      expect(test.controller.getSnapshot().error).toMatch('respond');
      expect(test.controller.getSnapshot().playing).toBe(false);
    } finally {test.close();}
  });

  it('does not let an old panel pause undo a newer explicit seek', async () => {
    const test = await connected();
    try {
      const old = test.targets[0]; await test.presented(old);
      test.controller.seek(2); await flush();
      test.port.postMessage({...test.identity, type: 'pause-for-edit', requestId: old.requestId}); await flush();
      expect(test.controller.getSnapshot().time).toBe(2);
      await test.presented(test.targets.at(-1)!);
      expect(test.controller.getSnapshot().time).toBe(2);
      expect(test.controller.getSnapshot().ready).toBe(true);
    } finally {test.close();}
  });

  it('settles an old in-flight target before dispatching only the newest pending target', async () => {
    const test = await connected();
    try {
      const first = test.targets[0];
      test.controller.seek(1); test.controller.seek(3); await flush();
      expect(test.targets).toHaveLength(1);
      await test.presented(first);
      expect(test.targets).toHaveLength(2);
      expect(test.targets[1].time).toBe(3);
      expect(test.controller.getSnapshot().ready).toBe(false);
      await test.presented(test.targets[1]);
      expect(test.controller.getSnapshot().ready).toBe(true);
    } finally {test.close();}
  });
});
