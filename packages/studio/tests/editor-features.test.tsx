// @vitest-environment jsdom
import { createRef, type ComponentProps } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { Studio, type StudioHandle, type StudioProps } from '../src/studio/CompositionStudio.js';
import { createProjectSession, type ProjectSession, type ProjectState } from '../src/studio/project-session.js';
import { createOperationTransport } from '../src/studio/transport.js';
import { studioFeatures } from '../src/studio/studio-features.js';
import { framePlaybackPreference } from '../src/studio/preview-playback.js';
import { directRuntime } from './fixtures/work-runtime.js';

const projects: ProjectSession[] = [];
const features = { export: false, checkpoints: false, assets: false, agent: false, projectFiles: false };
const notice = '修改保存在本浏览器，仅用于预览';
function fixture(onViewportProps?: (props: ComponentProps<ReturnType<typeof directRuntime>['Viewport']>) => void) {
  const component = defineComponent({ id: 'poster', parameters: { caption: field.text({ label: 'Caption', default: 'Poster' }) }, component: ({ caption }) => <div>{caption}</div> });
  const composition = defineComposition({ id: 'poster', component, width: 320, height: 180, duration: 2, fps: 30 });
  const schema = discoverComposition(composition);
  const state: ProjectState = { document: createCompositionDocument(schema), schema, buildId: 'poster', generation: '1', styles: [], sourceAssets: [], assets: [],
    history: { revision: 0, cursor: null, entries: [{ id: 'cp-1', label: 'Saved look', created: '2026-11-14T00:00:00.000Z' }] }, sourceCurrent: true };
  const calls: string[] = [];
  const baseRuntime = directRuntime(composition);
  const BaseViewport = baseRuntime.Viewport;
  const runtime = onViewportProps ? {
    ...baseRuntime,
    Viewport: (viewportProps: ComponentProps<typeof BaseViewport>) => {
      onViewportProps(viewportProps);
      return <BaseViewport {...viewportProps} />;
    },
  } : baseRuntime;
  const project = createProjectSession({ id: 'poster', pollInterval: 50, content: {
    loadBuild: async () => ({ runtime, activate() {}, dispose() {} }),
    assetUrl: reference => `https://assets.invalid/${reference.$asset}`,
    downloadProject: async () => new Blob(['archive']), exportArtifactUrl: id => `https://exports.invalid/${id}`,
  }, transport: createOperationTransport(async <T,>(path: string) => {
    calls.push(path);
    if (path.startsWith('state')) return state as T;
    if (path === 'studio/report') return { command: null } as T;
    if (path === 'agent-sync') return { enabled: false, agents: [] } as T;
    return {} as T;
  }) });
  projects.push(project);
  return { project, calls };
}
async function mount(props: Partial<StudioProps>, onViewportProps?: (props: ComponentProps<ReturnType<typeof directRuntime>['Viewport']>) => void) {
  const { project, calls } = fixture(onViewportProps), ref = createRef<StudioHandle>();
  const view = render(<Studio ref={ref} project={project} locale="zh-CN" onProjectAction={() => {}} hostActions={() => <button>软件更新</button>} {...props} />);
  await waitFor(() => expect(ref.current).not.toBeNull());
  return { view, calls, root: view.container };
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve(), load: async () => [], check: () => true, add() {}, delete() {} } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(async () => {
  cleanup(); await Promise.resolve();
  history.replaceState(null, '', '/');
  localStorage.clear();
  projects.splice(0).forEach(project => project.dispose());
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

const has = (root: HTMLElement, id: string) => root.querySelector(`[data-telemetry-id="${id}"]`) !== null;

it('defaults to the full editor without product actions', async () => {
  expect(studioFeatures()).toEqual({ export: true, checkpoints: true, assets: true, agent: true, projectFiles: true, editing: true, layout: 'full', comments: null });
  const { root, calls } = await mount({});
  for (const id of ['toolbar.export', 'dock.notes', 'toolrail.assets']) expect(has(root, id), id).toBe(true);
  for (const id of ['topbar.community', 'toolrail.paths', 'toolrail.agent']) expect(has(root, id), id).toBe(false);
  expect(screen.getByRole('button', { name: '软件更新' })).toBeTruthy();
  await waitFor(() => expect(root.querySelector('.studio-agent-row')).not.toBeNull());
  expect(root.querySelector('.studio-product-notice')).toBeNull();
  await waitFor(() => expect(calls).toContain('agent-sync'));
});

it('the host can omit project files, export, Checkpoints, assets, the Agent and product actions', async () => {
  const user = userEvent.setup();
  const { root, calls } = await mount({ features, notice, hostActions: undefined });
  const bar = root.querySelector<HTMLElement>('[data-telemetry-region="topbar"]')!;
  expect(within(bar).getByRole('note').textContent).toBe('修改保存在本浏览器，仅用于预览');
  for (const id of ['toolbar.export', 'dock.notes', 'toolrail.assets', 'topbar.community']) expect(has(root, id), id).toBe(false);
  expect(within(bar).queryByRole('button', { name: '加入内测群' })).toBeNull();
  expect(screen.queryByRole('button', { name: '软件更新' })).toBeNull();
  expect(root.querySelector('.studio-agent-row')).toBeNull();
  // Undo and redo stay.
  expect(has(root, 'toolbar.undo') && has(root, 'toolbar.redo')).toBe(true);

  await user.click(within(bar).getByRole('button', { name: '工程菜单' }));
  expect(screen.queryByRole('menuitem', { name: '加入内测群' })).toBeNull();
  for (const name of ['新建工程','打开工程文件夹…','导入 .vmg…','打开与导入的区别']) expect(screen.queryByRole('menuitem', { name })).toBeNull();
  screen.getByRole('menuitem', { name: '当前工程' }).focus();
  await user.keyboard('{ArrowRight}');
  expect(screen.queryByRole('menuitem', { name: '导出工程（.vmg）' })).toBeNull();
  await user.keyboard('{ArrowLeft}');
  expect(screen.queryByRole('menuitem', { name: /标记自动同步/ })).toBeNull();
  await user.click(screen.getByRole('menuitem', { name: '版本与历史' }));
  // Edit history stays; Checkpoints and project files do not.
  await waitFor(() => expect(root.querySelector('.studio-unified-history')).not.toBeNull());
  for (const id of ['checkpoint.label', 'project.save-copy', 'components.history.project-history-panel.button.002']) expect(has(root, id), id).toBe(false);
  expect(calls).not.toContain('agent-sync');
});

it('translates the host-provided notice', async () => {
  const { root } = await mount({ features, notice, locale: 'en' });
  expect(within(root.querySelector<HTMLElement>('[data-telemetry-region="topbar"]')!).getByRole('note').textContent).toBe('Changes stay in this browser for preview only');
});

it('keeps playback and speed controls active in Pro read-only mode and syncs sequentially with preview settings', async () => {
  const user = userEvent.setup();
  const { root } = await mount({ features: { ...features, editing: false } });
  const play = root.querySelector<HTMLButtonElement>('[data-telemetry-id="components.timeline.timeline-transport.button.001"]')!;
  const rate = root.querySelector<HTMLButtonElement>('[data-telemetry-id="components.timeline.timeline-transport.button.rate"]')!;
  expect(play.disabled).toBe(false);
  expect(rate.disabled).toBe(false);
  expect(rate.textContent).toBe('1×');
  // Authoring controls stay absent when editing is disabled.
  expect(root.querySelector('[data-telemetry-id="components.timeline.timeline-transport.button.002"]')).toBeNull();
  expect(root.querySelector('[data-telemetry-id="components.timeline.timeline-transport.button.003"]')).toBeNull();

  // Enabling sequential in PreviewSettingsMenu updates the transport button and localStorage.
  await user.click(screen.getByRole('button', { name: '预览设置' }));
  const seqItem = await screen.findByRole('menuitemcheckbox', { name: '逐帧慢放' });
  expect(seqItem.getAttribute('aria-checked')).toBe('false');
  await user.click(seqItem);
  expect(rate.textContent).toBe('逐帧');
  expect(rate.hasAttribute('data-active')).toBe(true);
  expect(localStorage.getItem(framePlaybackPreference)).toBe('true');

  // Selecting 2x in transport exits sequential mode and unchecks it in PreviewSettingsMenu.
  await user.click(rate);
  expect(screen.queryByRole('radio', { name: '逐帧' })).toBeNull();
  await user.click(screen.getByRole('radio', { name: '2×' }));
  expect(rate.textContent).toBe('2×');
  expect(rate.hasAttribute('data-active')).toBe(true);
  expect(localStorage.getItem(framePlaybackPreference)).toBe('false');
  await user.click(screen.getByRole('button', { name: '预览设置' }));
  expect((await screen.findByRole('menuitemcheckbox', { name: '逐帧慢放' })).getAttribute('aria-checked')).toBe('false');
  await user.keyboard('{Escape}');

  // Play toggle works in read-only mode.
  await user.click(play);
  expect(play.hasAttribute('data-playing')).toBe(true);
  await user.click(play);
  expect(play.hasAttribute('data-playing')).toBe(false);
});

it('limits Pro experimental native video playback strictly to 1x real-time mode', async () => {
  history.replaceState(null, '', '/?mh-native-video=1');
  let latestNativeVideo: boolean | undefined;
  const user = userEvent.setup();
  const { root } = await mount({ features }, props => { latestNativeVideo = props.frame.nativeVideoPlaying; });
  const play = root.querySelector<HTMLButtonElement>('[data-telemetry-id="components.timeline.timeline-transport.button.001"]')!;
  const rate = root.querySelector<HTMLButtonElement>('[data-telemetry-id="components.timeline.timeline-transport.button.rate"]')!;

  await user.click(play);
  await waitFor(() => expect(latestNativeVideo).toBe(true));

  await user.click(rate);
  await user.click(screen.getByRole('radio', { name: '2×' }));
  await waitFor(() => expect(latestNativeVideo).toBeUndefined());

  await user.click(screen.getByRole('button', { name: '预览设置' }));
  await user.click(await screen.findByRole('menuitemcheckbox', { name: '逐帧慢放' }));
  expect(latestNativeVideo).toBeUndefined();

  await user.click(rate);
  await user.click(screen.getByRole('radio', { name: '1×' }));
  await waitFor(() => expect(latestNativeVideo).toBe(true));

  await user.click(play);
});

it('pauses Pro playback immediately when the preview viewport reports a frame error', async () => {
  let reportFailure: ((message: string) => void) | undefined;
  const user = userEvent.setup();
  const { root } = await mount({ features }, props => { reportFailure = props.failed; });
  const play = root.querySelector<HTMLButtonElement>('[data-telemetry-id="components.timeline.timeline-transport.button.001"]')!;
  const rate = root.querySelector<HTMLButtonElement>('[data-telemetry-id="components.timeline.timeline-transport.button.rate"]')!;

  await user.click(rate);
  await user.click(screen.getByRole('radio', { name: '3×' }));
  await user.click(play);
  expect(play.hasAttribute('data-playing')).toBe(true);

  reportFailure?.('Frame preparation failed: video seek timed out');
  await waitFor(() => expect(play.hasAttribute('data-playing')).toBe(false));
  expect(root.querySelector('[data-preview-error]')?.getAttribute('data-preview-error')).toContain('video seek timed out');
});
