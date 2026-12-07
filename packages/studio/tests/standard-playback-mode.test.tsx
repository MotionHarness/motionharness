// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocale } from '@motionharness/core/i18n';
import { mountStandardStudio } from '../src/standard/index.js';
import { framePlaybackPreference } from '../src/studio/preview-playback.js';

const mocks = vi.hoisted(() => ({ targets: [] as Array<{ time: number; nativeVideoPlaying?: boolean }> }));
vi.mock('../src/components/moments/OpeningBall.js', () => ({ OpeningBall: () => <canvas /> }));
vi.mock('@motionharness/core/standard-preview', () => ({
  createStandardPreview: (_node: unknown, _base: unknown, state: any, callbacks: any) => ({
    setTarget(target: any) {
      mocks.targets.push(target);
      callbacks.presented({ ...target, id: 1, buildId: state.buildId, generation: state.generation });
    },
    invalidate() {},
    dispose: async () => {},
  }),
}));

let now = 0, rafId = 0;
const rafs = new Map<number, FrameRequestCallback>();

beforeEach(() => {
  now = 0; rafId = 0; rafs.clear(); mocks.targets.length = 0; localStorage.clear();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { rafs.set(++rafId, fn); return rafId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => rafs.delete(id));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 400));
  Object.defineProperty(navigator, 'sendBeacon', { value: vi.fn(), configurable: true });
  document.head.innerHTML = '<meta name="mh-api" content="/api"><meta name="mh-base" content="/base"><meta name="mh-client" content="test">';
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  act(() => window.dispatchEvent(new Event('pagehide')));
  setLocale('zh-CN');
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.replaceChildren();
  document.body.replaceChildren();
});

async function mount() {
  const config = { version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'scene.js', width: 400, height: 200, duration: 10, fps: 30 } as const;
  const state = {
    projectType: 'standard', schema: config, buildId: 'b', generation: '1', styles: [], sourceCurrent: true,
    uiPreferences: { theme: 'dark', locale: 'zh-CN' }, document: { version: 2, projectType: 'standard', revision: 1, settings: config, audio: [] },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.endsWith('agent-sync') ? { enabled: false, agents: [] } : url.endsWith('studio/report') ? {} : state,
  })));
  await act(async () => { await mountStandardStudio({ config, buildId: 'b' }); });
}

async function tick(ms: number) {
  await act(async () => {
    now = ms;
    const work = [...rafs.values()];
    rafs.clear();
    work.forEach(fn => fn(now));
  });
}

it('syncs Standard Studio transport speed, PreviewSettingsMenu sequential toggle, real 2x playback, and session-only rate lifecycle', async () => {
  await mount();
  const rate = document.querySelector<HTMLButtonElement>('[data-telemetry-id="components.timeline.timeline-transport.button.rate"]')!;
  const play = document.querySelector<HTMLButtonElement>('[data-telemetry-id="components.timeline.timeline-transport.button.001"]')!;
  expect(rate.textContent).toBe('1×');
  expect(rate.hasAttribute('data-active')).toBe(false);

  // Switch to 2x in transport and verify live Standard playback advances at 2x.
  fireEvent.click(rate);
  const radios = within(screen.getByRole('radiogroup', { name: '播放倍速' })).getAllByRole('radio');
  expect(radios.map(item => item.textContent)).toEqual(['逐帧', '0.5×', '1×', '1.5×', '2×', '3×']);
  fireEvent.click(screen.getByRole('radio', { name: '2×' }));
  expect(rate.textContent).toBe('2×');
  expect(rate.hasAttribute('data-active')).toBe(true);
  expect(localStorage.getItem(framePlaybackPreference)).toBe('false');

  fireEvent.click(play);
  await tick(500);
  expect(mocks.targets.at(-1)?.time).toBeCloseTo(1, 5);
  fireEvent.click(play);

  // Toggling sequential in PreviewSettingsMenu updates the transport button and persists frame-playback=true.
  fireEvent.keyDown(screen.getByRole('button', { name: '预览设置' }), { key: 'Enter' });
  const seqMenu = await screen.findByRole('menuitemcheckbox', { name: '逐帧慢放' });
  expect(seqMenu.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(seqMenu);
  expect(rate.textContent).toBe('逐帧');
  expect(rate.hasAttribute('data-active')).toBe(true);
  expect(localStorage.getItem(framePlaybackPreference)).toBe('true');

  // Switching to 0.5x in transport unchecks sequential in settings menu and writes frame-playback=false.
  fireEvent.click(rate);
  fireEvent.click(screen.getByRole('radio', { name: '0.5×' }));
  expect(rate.textContent).toBe('0.5×');
  expect(localStorage.getItem(framePlaybackPreference)).toBe('false');
  fireEvent.keyDown(screen.getByRole('button', { name: '预览设置' }), { key: 'Enter' });
  expect((await screen.findByRole('menuitemcheckbox', { name: '逐帧慢放' })).getAttribute('aria-checked')).toBe('false');

  // Remounting after a real-time rate resets to 1x (rate is session-only).
  act(() => window.dispatchEvent(new Event('pagehide')));
  document.body.innerHTML = '<div id="root"></div>';
  await mount();
  expect(document.querySelector('[data-telemetry-id="components.timeline.timeline-transport.button.rate"]')?.textContent).toBe('1×');

  // Remounting after sequential mode restores sequential via mh.studio.frame-playback.
  localStorage.setItem(framePlaybackPreference, 'true');
  act(() => window.dispatchEvent(new Event('pagehide')));
  document.body.innerHTML = '<div id="root"></div>';
  await mount();
  expect(document.querySelector('[data-telemetry-id="components.timeline.timeline-transport.button.rate"]')?.textContent).toBe('逐帧');
});
