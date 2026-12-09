// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { mountStandardCaptureHost } from '../src/standard/capture-host.js';
import type { CaptureHostWindow } from '../src/runtime/frame-protocol.js';

afterEach(async () => {
  const host = window as CaptureHostWindow;
  if (host.__mhFrameSession) {
    await host.__mhFrameSession.dispose();
    delete host.__mhFrameSession;
  }
  document.body.innerHTML = '';
});

it('reuses a mounted Standard capture surface across seeks and document edits and remounts on resize', async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  const config = {
    version: 3 as const,
    projectType: 'standard' as const,
    runtimeVersion: 1 as const,
    entry: 'src/scene.js',
    width: 640,
    height: 360,
    duration: 4,
    fps: 30,
  };
  const prepareCalls: number[] = [];
  const disposeCalls = vi.fn(async () => {});
  let mounts = 0;
  const observer = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLIFrameElement) {
          mounts++;
          const frameWindow = {
            __mhMount: Promise.resolve(),
            __mhStandard: {
              async prepareFrame(time: number) {
                prepareCalls.push(time);
              },
              stopNativeVideo() {},
              dispose: disposeCalls,
            },
          };
          Object.defineProperty(node, 'contentWindow', { value: frameWindow, configurable: true });
          queueMicrotask(() => node.onload?.(new Event('load')));
        }
      }
    }
  });
  observer.observe(root, { childList: true, subtree: true });
  try {
    const session = mountStandardCaptureHost({ buildId: 'build-1', config });
    expect((window as CaptureHostWindow).__mhFrameSession).toBe(session);
    const first = await session.render({
      requestId: 1,
      buildId: 'build-1',
      time: 0.6,
      document: { revision: 1, settings: { width: 640, height: 360, duration: 4, fps: 30 }, audio: [] },
      request: { width: 480, height: 270, alpha: 'straight' },
      styles: ['styles/scene.css'],
      assets: [],
    });
    expect(first.sceneReused).toBe(false);
    expect(first.revision).toBe(1);
    expect(first.alpha).toBe('straight');
    expect(document.body.style.background).toBe('transparent');

    const second = await session.render({
      requestId: 2,
      buildId: 'build-1',
      time: 0.2,
      document: { revision: 2, settings: { width: 640, height: 360, duration: 4, fps: 30 }, audio: [] },
      request: { width: 480, height: 270, alpha: 'none' },
      styles: ['styles/scene.css'],
      assets: [],
    });
    expect(second.sceneReused).toBe(true);
    expect(second.revision).toBe(2);
    expect(second.time).toBe(0.2);
    expect(document.body.style.background).toBe('rgb(0, 0, 0)');
    expect(mounts).toBe(1);

    const resized = await session.render({
      requestId: 3,
      buildId: 'build-1',
      time: 1.5,
      document: { revision: 2, settings: { width: 640, height: 360, duration: 4, fps: 30 }, audio: [] },
      request: { width: 800, height: 450, alpha: 'straight' },
      styles: ['styles/scene.css'],
      assets: [],
    });
    expect(resized.sceneReused).toBe(false);
    expect(mounts).toBe(2);
    expect(prepareCalls).toEqual([0.6, 0.2, 1.5]);

    await expect(session.render({
      requestId: 4,
      buildId: 'other-build',
      time: 0,
      document: { revision: 2, settings: { width: 640, height: 360, duration: 4, fps: 30 }, audio: [] },
      request: { width: 800, height: 450, alpha: 'straight' },
      styles: [],
      assets: [],
    })).rejects.toThrow('Build identity mismatch');

    await session.dispose();
    expect(disposeCalls).toHaveBeenCalledTimes(2);
  } finally {
    observer.disconnect();
  }
});
