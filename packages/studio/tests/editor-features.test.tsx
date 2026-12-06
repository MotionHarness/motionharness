// @vitest-environment jsdom
import { createRef } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { Studio, type StudioHandle, type StudioProps } from '../src/studio/CompositionStudio.js';
import { createProjectSession, type ProjectSession, type ProjectState } from '../src/studio/project-session.js';
import { createOperationTransport } from '../src/studio/transport.js';
import { studioFeatures } from '../src/studio/studio-features.js';
import { directRuntime } from './fixtures/work-runtime.js';

const projects: ProjectSession[] = [];
const features = { export: false, checkpoints: false, assets: false, agent: false, projectFiles: false };
const notice = '修改保存在本浏览器，仅用于预览';
function fixture() {
  const component = defineComponent({ id: 'poster', parameters: { caption: field.text({ label: 'Caption', default: 'Poster' }) }, component: ({ caption }) => <div>{caption}</div> });
  const composition = defineComposition({ id: 'poster', component, width: 320, height: 180, duration: 2, fps: 30 });
  const schema = discoverComposition(composition);
  const state: ProjectState = { document: createCompositionDocument(schema), schema, buildId: 'poster', generation: '1', styles: [], sourceAssets: [], assets: [],
    history: { revision: 0, cursor: null, entries: [{ id: 'cp-1', label: 'Saved look', created: '2026-11-14T00:00:00.000Z' }] }, sourceCurrent: true };
  const calls: string[] = [];
  const project = createProjectSession({ id: 'poster', pollInterval: 50, content: {
    loadBuild: async () => ({ runtime: directRuntime(composition), activate() {}, dispose() {} }),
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
async function mount(props: Partial<StudioProps>) {
  const { project, calls } = fixture(), ref = createRef<StudioHandle>();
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
