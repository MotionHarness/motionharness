// @vitest-environment jsdom
import { act, cleanup, fireEvent, render as renderUi, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DavinciExportActions, type BridgePendingStorage, type PendingBridgeSubmission } from '../node/bridge-export.js';
import { StudioRequestError, type StudioExportActionContext, type StudioRequest } from '@motionharness/studio';
import { setLocale } from '@motionharness/core/i18n';
import { StudioThemeProvider, useLocalExportCapabilities } from '@motionharness/studio/local';
import type { ReactElement } from 'react';
const render = (element: ReactElement) => renderUi(element, { wrapper: StudioThemeProvider });
afterEach(() => { cleanup(); setLocale('zh-CN'); localStorage.removeItem('mh.davinci.sidebar-hint.dismissed.v1'); });
const options: StudioExportActionContext['options'] = { format: 'mp4', width: 800, height: 450, fps: 30, start: 1, duration: 2, quality: 'high' };
const context: StudioExportActionContext = { options, busy: false,
  run: async action => { try { await action(options); } catch { /* The real export panel displays the error. */ } },
  observe: async action => { try { await action(); } catch { /* The real export panel displays the error. */ } } };
const fixedScope = { databaseId: 'database-a', projectId: 'resolve-a' };
const inspection = (id = 'binding-a', current = 'content-v1') => ({ state: current === 'content-v1' ? 'ready-final' : 'stale', current: { contentVersion: current }, binding: { id, appliedContentVersion: 'content-v1' }, actual: { associationVerified: true } });
const inspectInput = (payload?: unknown) => inspection((payload as { bindingId: string }).bindingId);
const preparation = (payload?: unknown) => {
  const input = payload as { operation: 'send' | 'update'; bindingId?: string; export?: typeof options; idempotencyKey: string };
  const output = input.export ?? options, common = { idempotencyKey: input.idempotencyKey, expectedContentVersion: 'content-v1' };
  return input.operation === 'update'
    ? { command: 'update', title: '确认更新到达芬奇', message: '生成并更新此素材的全部引用。', target: { projectName: 'Resolve A', mediaName: 'Title' },
        request: { ...common, bindingId: input.bindingId, expectedRevision: 1, expectedMediaFingerprint: 'media-v1' } }
    : { command: 'send', title: '确认发送到达芬奇', message: '生成视频并插入以下位置。', target: { projectName: 'Resolve A', timelineName: 'Timeline A', track: 2, recordFrame: 108000, timecode: '01:00:00:00' },
        request: { ...common, scope: fixedScope, timelineId: 'timeline-a', track: 2, recordFrame: 108000, expectedTimelineFingerprint: 'timeline-v1',
          outputSpec: { format: output.format, width: output.width, height: output.height, fps: { num: output.fps, den: 1 }, startFrame: Math.round(output.start * output.fps), frameCount: Math.round(output.duration * output.fps), quality: output.quality } } };
};
// Fixtures explicitly allow routes. Missing routes never receive a success fallback.
const request = (routes: Record<string, (payload?: unknown) => unknown>) => vi.fn(async (path: string, payload?: unknown) => {
  const route = path.startsWith('bridge/davinci/') ? path.slice('bridge/davinci/'.length) : path;
  if (!routes[route]) throw new Error('Unexpected route: ' + path);
  if (route === 'inspect' && (payload as { mode?: string })?.mode !== 'status') throw new Error('Routine inspection must be lightweight');
  return routes[route](payload);
}) as unknown as StudioRequest;
const calls = (call: StudioRequest) => (call as ReturnType<typeof vi.fn>).mock.calls;
const routeCalls = (call: StudioRequest, route: string) => calls(call).filter(([path]) => path === 'bridge/davinci/' + route);
const confirmUpdate = async () => fireEvent.click(await screen.findByRole('button', { name: '确认更新到达芬奇' }));
const confirmSend = async () => fireEvent.click(await screen.findByRole('button', { name: '确认发送到达芬奇' }));

it('offers the illustrated sidebar guide only after sending and preserves an explicit opt-out', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation,
    send: () => ({ taskId: 'sent-with-link', phase: 'completed', operation: 'send', results: [{ bindingId: 'binding-a' }] }),
    inspect: inspectInput, 'sidebar-guide': () => ({ html: '<h1>特效库</h1><img alt="真实截图" src="data:image/png;base64,fixture">' }) });
  const view = render(<DavinciExportActions context={context} request={call}/>);
  expect(screen.queryByRole('button', { name: '查看图文步骤' })).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend();
  const help = await screen.findByRole('button', { name: '查看图文步骤' });
  expect(routeCalls(call, 'sidebar-guide')).toHaveLength(0);
  fireEvent.click(help);
  const frame = await screen.findByTitle('侧栏入口图文步骤');
  expect(frame.getAttribute('sandbox')).toBe('');
  expect(frame.getAttribute('srcdoc')).toContain('真实截图');
  expect(routeCalls(call, 'sidebar-guide')).toHaveLength(1);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTitle('侧栏入口图文步骤')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: '不再提示' }));
  expect(localStorage.getItem('mh.davinci.sidebar-hint.dismissed.v1')).toBe('true');
  expect(screen.queryByRole('button', { name: '查看图文步骤' })).toBeNull();
  view.unmount();
  render(<DavinciExportActions context={context} request={call}/>);
  fireEvent.click(await screen.findByRole('button', { name: '关于达芬奇桥接' }));
  fireEvent.click(await screen.findByRole('button', { name: '添加侧栏入口 · 图文步骤' }));
  expect(await screen.findByTitle('侧栏入口图文步骤')).toBeTruthy();
});

it('hides sending until installed and keeps the installation hint', async () => {
  const call = request({ status: () => ({ installed: false, connected: false, bindings: [] }) });
  render(<DavinciExportActions context={context} request={call}/>);
  await waitFor(() => expect(call).toHaveBeenCalledWith('bridge/davinci/status', undefined, expect.anything()));
  expect(screen.queryByRole('button', { name: '发送到达芬奇' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '关于达芬奇桥接' })); expect(screen.getByText('mh bridge davinci install')).toBeTruthy();
});
it('keeps installed actions visible while disconnected', async () => {
  render(<DavinciExportActions context={context} request={request({ status: () => ({ installed: true, connected: false, bindings: [] }) })}/>);
  expect((await screen.findByRole('button', { name: '发送到达芬奇' })).hasAttribute('disabled')).toBe(true); expect(screen.getByRole('status').textContent).toContain('请打开达芬奇');
});
it('deduplicates preparation, confirmation and update submission while following real phases', async () => {
  let accept!: (value: unknown) => void, finished = false;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', lastKnownUsageCount: 3 }] }), inspect: inspectInput, 'action-prepare': preparation,
    update: () => new Promise(resolve => { accept = resolve; }), task: () => ({ taskId: 'job-a', operation: 'update', request: { bindingId: 'binding-a' }, phase: finished ? 'completed' : 'rendering', progress: { completed: 15, total: 30 } }) });
  render(<DavinciExportActions context={context} request={call}/>);
  const button = await screen.findByRole('button', { name: '更新到达芬奇' }); expect(screen.getByRole('status').textContent).toContain('全部引用');
  fireEvent.click(button); fireEvent.click(button);
  const confirm = await screen.findByRole('button', { name: '确认更新到达芬奇' }); expect(routeCalls(call, 'action-prepare')).toHaveLength(1); expect(routeCalls(call, 'update')).toHaveLength(0);
  fireEvent.click(confirm); fireEvent.click(confirm); await waitFor(() => expect(routeCalls(call, 'update')).toHaveLength(1));
  expect(routeCalls(call, 'update')[0][1]).toMatchObject({ bindingId: 'binding-a', expectedMediaFingerprint: 'media-v1', expectedContentVersion: 'content-v1' });
  expect(screen.getByRole('button', { name: '正在准备…' }).hasAttribute('disabled')).toBe(true);
  await act(async () => accept({ taskId: 'job-a', operation: 'update', request: { bindingId: 'binding-a' }, phase: 'queued' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('50%')); finished = true;
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('达芬奇已更新'), { timeout: 2000 }); expect(screen.getByRole('button', { name: '更新到达芬奇' }).hasAttribute('disabled')).toBe(false);
});
it('retains linked media specifications despite default MP4 export settings', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'transparent-mov', name: 'Transparent title' }] }), inspect: inspectInput, 'action-prepare': preparation, update: () => ({ taskId: 'retained-mov', operation: 'update', phase: 'completed' }) });
  render(<DavinciExportActions context={context} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '更新到达芬奇' })); await confirmUpdate();
  await waitFor(() => expect(routeCalls(call, 'update')).toHaveLength(1)); const payload = routeCalls(call, 'update')[0][1];
  expect(payload).toMatchObject({ bindingId: 'transparent-mov', idempotencyKey: expect.any(String) }); expect(payload).not.toHaveProperty('export'); expect(payload).not.toHaveProperty('outputSpec');
});
it('clears previous success after source edits and ignores late status from the completed task', async () => {
  let staleStatus = false, currentVersion = 'content-v1';
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a' }], ...(staleStatus ? { activeTask: { taskId: 'finished-before-edit', operation: 'update', request: { bindingId: 'binding-a' }, phase: 'queued' } } : {}) }), inspect: () => inspection('binding-a', currentVersion), 'action-prepare': preparation,
    update: () => ({ taskId: 'finished-before-edit', operation: 'update', request: { bindingId: 'binding-a' }, phase: 'completed' }) });
  const view = render(<DavinciExportActions context={context} request={call} sourceVersion="build:1:0"/>);
  fireEvent.click(await screen.findByRole('button', { name: '更新到达芬奇' })); await confirmUpdate(); await waitFor(() => expect(screen.getByRole('status').textContent).toContain('达芬奇已更新'));
  currentVersion = 'content-v2'; view.rerender(<DavinciExportActions context={context} request={call} sourceVersion="build:2:0"/>); await waitFor(() => expect(screen.getByRole('status').textContent).toContain('有修改未更新'));
  staleStatus = true; await waitFor(() => expect(routeCalls(call, 'status').length).toBeGreaterThan(1), { timeout: 4000 });
  expect(screen.getByRole('button', { name: '更新到达芬奇' }).hasAttribute('disabled')).toBe(false); expect(routeCalls(call, 'task')).toHaveLength(0); expect(screen.getByRole('status').textContent).not.toContain('达芬奇已更新'); expect(routeCalls(call, 'update')).toHaveLength(1);
});
it('recovers an unacknowledged send by its existing idempotency key', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation, send: () => { throw new Error('Connection lost'); }, task: () => ({ taskId: 'accepted-job', operation: 'send', phase: 'completed' }) });
  render(<DavinciExportActions context={context} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend();
  const refresh = await screen.findByRole('button', { name: '刷新状态' }); expect(screen.getByRole('button', { name: '发送到达芬奇' }).hasAttribute('disabled')).toBe(true); fireEvent.click(refresh);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('发送已完成'));
  expect(routeCalls(call, 'task')[0][1]).toEqual({ idempotencyKey: routeCalls(call, 'send')[0][1].idempotencyKey }); expect(routeCalls(call, 'send')).toHaveLength(1);
});
it('permits correcting a rejected submission without an unknown outcome', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation, send: () => { throw new StudioRequestError('Select a target timeline', 409); } });
  render(<DavinciExportActions context={context} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend();
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Select a target timeline')); expect(screen.getByRole('button', { name: '发送到达芬奇' }).hasAttribute('disabled')).toBe(false); expect(screen.queryByRole('button', { name: '刷新状态' })).toBeNull();
});
it('only reports encoder capability explicitly confirmed by the host', async () => {
  function Capability({ call }: { call: StudioRequest }) { const value = useLocalExportCapabilities(call); return <output>{String(value.proRes === true)}</output>; }
  const call = request({ 'exports/capabilities': () => ({ proRes: true }) }); const view = render(<Capability call={call}/>);
  expect(screen.getByRole('status').textContent).toBe('false'); await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true')); view.unmount();
  render(<Capability call={request({ 'exports/capabilities': () => { throw new Error('Unavailable'); } })}/>); await act(async () => {}); expect(screen.getByRole('status').textContent).toBe('false');
});
it('observes source rendering without claiming a native update or resubmitting', async () => {
  const run = vi.fn(context.run), observe = vi.fn(context.observe);
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [], activeTask: { taskId: 'existing', operation: 'render', request: { sourceId: 'source-a' }, phase: 'rendering' } }), task: () => ({ taskId: 'existing', operation: 'render', request: { sourceId: 'source-a' }, phase: 'completed' }) });
  render(<DavinciExportActions context={{ ...context, run, observe }} request={call}/>); await waitFor(() => expect(observe).toHaveBeenCalledOnce()); expect(run).not.toHaveBeenCalled(); expect(screen.queryByRole('button', { name: '取消发送' })).toBeNull();
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('该任务未执行达芬奇更新')); expect(screen.getByRole('status').textContent).not.toContain('达芬奇已更新'); expect(calls(call).every(([path]) => path.endsWith('/task') || path.endsWith('/status'))).toBe(true);
});
it('uses a new idempotency key after a definitively failed task', async () => {
  let job = 0;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation, send: () => ({ taskId: 'job-' + ++job, operation: 'send', phase: 'failed', error: 'Missing source' }) });
  render(<DavinciExportActions context={context} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend(); await waitFor(() => expect(screen.getByRole('button', { name: '发送到达芬奇' }).hasAttribute('disabled')).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: '发送到达芬奇' })); await confirmSend(); await waitFor(() => expect(job).toBe(2)); expect(new Set(routeCalls(call, 'send').map(([, payload]) => payload.idempotencyKey)).size).toBe(2);
});
it('shows structured failure messages without object strings', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation, send: () => ({ taskId: 'failed-structured', operation: 'send', phase: 'failed', error: { code: 'SOURCE_MISSING', message: '找不到可编辑的源工程。' } }) });
  render(<DavinciExportActions context={context} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend(); await waitFor(() => expect(screen.getByRole('status').textContent).toContain('找不到可编辑的源工程。')); expect(screen.getByRole('status').textContent).not.toContain('[object Object]');
});
it('sends linked work as new media without updating the existing binding', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'existing-binding', name: 'Title' }] }), inspect: inspectInput, 'action-prepare': preparation, send: () => ({ taskId: 'new-media-task', operation: 'send', phase: 'completed' }) });
  render(<DavinciExportActions context={context} request={call}/>); await screen.findByRole('button', { name: '更新到达芬奇' }); fireEvent.keyDown(screen.getByRole('button', { name: '达芬奇发送选项' }), { key: 'Enter' }); fireEvent.click(await screen.findByRole('menuitem', { name: '发送为新素材' })); await confirmSend();
  await waitFor(() => expect(routeCalls(call, 'send')).toHaveLength(1)); expect(routeCalls(call, 'action-prepare')[0][1]).toMatchObject({ operation: 'send', export: options }); expect(routeCalls(call, 'send')[0][1]).toMatchObject({ outputSpec: { format: 'mp4', width: 800, height: 450 }, idempotencyKey: expect.any(String) }); expect(routeCalls(call, 'send')[0][1]).not.toHaveProperty('bindingId'); expect(routeCalls(call, 'update')).toHaveLength(0);
});
it('unmounts observation without cancelling an accepted task', async () => {
  const observe = vi.fn(context.observe), activeTask = { taskId: 'running', operation: 'render', request: { sourceId: 'source-a' }, phase: 'rendering' };
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [], activeTask }), task: () => activeTask }); const view = render(<DavinciExportActions context={{ ...context, observe }} request={call}/>); await waitFor(() => expect(observe).toHaveBeenCalledOnce()); view.unmount(); await expect(observe.mock.results[0].value).resolves.toBeUndefined(); expect(routeCalls(call, 'cancel')).toHaveLength(0);
});
it('keeps an unresolved task blocked after reopening', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [], activeTask: { taskId: 'uncertain-existing', operation: 'send', phase: 'outcome-unknown' } }) });
  render(<DavinciExportActions context={context} request={call}/>); const send = await screen.findByRole('button', { name: '发送到达芬奇' }); expect(send.hasAttribute('disabled')).toBe(true); fireEvent.click(send); expect(screen.getByRole('button', { name: '刷新状态' })).toBeTruthy(); expect(routeCalls(call, 'send')).toHaveLength(0);
});
it('selects explicit edit context only after the current workflow is idle', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title MP4 · V1' }, { id: 'binding-b', name: 'Title MOV · V2' }], editContext: { bindingId: 'binding-b', nonce: 'edit-2' } }), inspect: inspectInput, 'action-prepare': preparation, update: () => ({ taskId: 'targeted', operation: 'update', request: { bindingId: 'binding-b' }, phase: 'completed' }) });
  const view = render(<DavinciExportActions context={{ ...context, busy: true }} request={call}/>); const selection = await screen.findByRole('combobox', { name: '选择要更新的达芬奇素材' }); expect(selection.textContent).toContain('选择要更新的素材'); view.rerender(<DavinciExportActions context={context} request={call}/>); await waitFor(() => expect(selection.textContent).toContain('Title MOV · V2'));
  fireEvent.click(screen.getByRole('button', { name: '更新到达芬奇' })); await confirmUpdate(); await waitFor(() => expect(routeCalls(call, 'update')).toHaveLength(1)); expect(routeCalls(call, 'update')[0][1]).toMatchObject({ bindingId: 'binding-b' });
});

it('shows preparation errors without a confirmation or unknown task', async () => {
  const run = vi.fn(context.run), call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': () => { throw new StudioRequestError('目标时间线已改变，请重新准备。', 409); } });
  render(<DavinciExportActions context={{ ...context, run }} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('目标时间线已改变')); await expect(run.mock.results[0].value).resolves.toBeUndefined();
  expect(screen.queryByRole('button', { name: '确认发送到达芬奇' })).toBeNull(); expect(screen.queryByRole('button', { name: '刷新状态' })).toBeNull(); expect(routeCalls(call, 'send')).toHaveLength(0);
});
it('submits the confirmed request unchanged after the current selection changes', async () => {
  let currentProject = 'Resolve A', prepared: ReturnType<typeof preparation> | undefined;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': payload => { prepared = preparation(payload); prepared.target.projectName = currentProject; return prepared; }, send: () => ({ taskId: 'fixed-target', operation: 'send', phase: 'completed' }) });
  render(<DavinciExportActions context={context} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); const confirm = await screen.findByRole('button', { name: '确认发送到达芬奇' });
  for (const text of ['Resolve A', 'Timeline A', '01:00:00:00']) expect(screen.getByRole('alertdialog').textContent).toContain(text);
  expect(routeCalls(call, 'send')).toHaveLength(0); currentProject = 'Resolve B'; fireEvent.click(confirm); fireEvent.click(confirm);
  await waitFor(() => expect(routeCalls(call, 'send')).toHaveLength(1)); expect(routeCalls(call, 'send')[0][1]).toEqual(prepared!.request);
});
it.each(['cancel', 'unmount'])('releases confirmation on %s without mutation', async mode => {
  const run = vi.fn(context.run), call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation });
  const view = render(<DavinciExportActions context={{ ...context, run }} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await screen.findByRole('button', { name: '确认发送到达芬奇' });
  if (mode === 'cancel') fireEvent.click(screen.getByRole('button', { name: '取消' })); else view.unmount();
  await expect(run.mock.results[0].value).resolves.toBeUndefined(); expect(calls(call).every(([path]) => path.endsWith('/status') || path.endsWith('/action-prepare'))).toBe(true);
  if (mode === 'cancel') await waitFor(() => expect(screen.getByRole('button', { name: '发送到达芬奇' }).hasAttribute('disabled')).toBe(false));
});
it('uses lightweight state and a fresh confirmation count instead of cached usage', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Shared title', lastKnownUsageCount: 1 }] }), inspect: inspectInput, 'action-prepare': preparation, update: () => ({ taskId: 'shared', operation: 'update', phase: 'completed' }) });
  render(<DavinciExportActions context={context} request={call}/>); await waitFor(() => expect(routeCalls(call, 'inspect')).toHaveLength(1)); expect(routeCalls(call, 'inspect')[0][1]).toEqual({ bindingId: 'binding-a', mode: 'status' }); expect(screen.getByRole('status').textContent).not.toMatch(/[0-9]+ 处/);
  fireEvent.click(screen.getByRole('button', { name: '更新到达芬奇' })); await screen.findByRole('button', { name: '确认更新到达芬奇' }); expect(screen.getByRole('alertdialog').textContent).toContain('全部引用'); await confirmUpdate(); await waitFor(() => expect(routeCalls(call, 'update')).toHaveLength(1));
});
it('restores current, stale content and stale runtime after remount without a completed task', async () => {
  let currentVersion = 'content-v1', runtimeChanged = false;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a' }] }), inspect: () => ({ ...inspection('binding-a', currentVersion), ...(runtimeChanged ? { state: 'stale' } : {}) }) });
  for (const [version, runtime, expected] of [['content-v1', false, '达芬奇已更新'], ['content-v1', false, '达芬奇已更新'], ['content-v2', false, '有修改未更新'], ['content-v1', true, '有修改未更新']] as const) {
    currentVersion = version; runtimeChanged = runtime; const view = render(<DavinciExportActions context={context} request={call}/>); await waitFor(() => expect(screen.getByRole('status').textContent).toContain(expected)); view.unmount();
  }
  expect(calls(call).every(([path]) => path.endsWith('/status') || path.endsWith('/inspect'))).toBe(true);
});
it('does not show applied state for pending edits and ignores older inspection replies', async () => {
  let finishOld!: (value: unknown) => void, reads = 0;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a' }] }), inspect: () => ++reads === 1 ? new Promise(resolve => { finishOld = resolve; }) : inspection('binding-a', 'content-v2') });
  const view = render(<DavinciExportActions context={{ ...context, hasPendingEdits: true }} request={call} sourceVersion="saved-v1"/>); await waitFor(() => expect(screen.getByRole('status').textContent).toContain('有修改未更新')); expect(reads).toBe(0);
  view.rerender(<DavinciExportActions context={context} request={call} sourceVersion="saved-v1"/>); await waitFor(() => expect(reads).toBe(1)); view.rerender(<DavinciExportActions context={context} request={call} sourceVersion="saved-v2"/>);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('有修改未更新')); await act(async () => finishOld(inspection('binding-a', 'content-v1'))); expect(screen.getByRole('status').textContent).not.toContain('达芬奇已更新');
});
it('keeps selected B while observing an update of A without cancellation', async () => {
  const activeTask = { taskId: 'other-a', operation: 'update', request: { bindingId: 'binding-a' }, phase: 'rendering' }, observe = vi.fn(context.observe);
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title A' }, { id: 'binding-b', name: 'Title B' }], editContext: { bindingId: 'binding-b', nonce: 'explicit-b' }, activeTask }), task: () => activeTask });
  render(<DavinciExportActions context={{ ...context, observe }} request={call}/>); await waitFor(() => expect(observe).toHaveBeenCalledOnce()); expect(screen.getByRole('combobox').textContent).toContain('Title B'); expect(screen.getByRole('status').textContent).toContain('Title A'); expect(screen.getByRole('status').textContent).toContain('当前所选：Title B'); expect(screen.queryByRole('button', { name: '取消发送' })).toBeNull();
});
it('restores and cancels its exact single-binding task without local submission state', async () => {
  let cancelled = false;
  const activeTask = { taskId: 'own-a', operation: 'update', request: { bindingId: 'binding-a' }, phase: 'rendering' }, run = vi.fn(context.run), observe = vi.fn(context.observe);
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title A' }, { id: 'binding-b', name: 'Title B' }], activeTask }), task: () => ({ ...activeTask, phase: cancelled ? 'cancelled' : 'rendering' }), cancel: () => { cancelled = true; return {}; }, inspect: inspectInput });
  render(<DavinciExportActions context={{ ...context, run, observe }} request={call}/>); const cancel = await screen.findByRole('button', { name: '取消发送' }); expect(screen.getByRole('combobox').textContent).toContain('Title A'); fireEvent.click(cancel);
  await waitFor(() => expect(routeCalls(call, 'cancel')).toHaveLength(1)); expect(routeCalls(call, 'cancel')[0][1]).toEqual({ taskId: 'own-a' }); await waitFor(() => expect(screen.getByRole('status').textContent).toContain('任务已取消'), { timeout: 2000 }); await expect(observe.mock.results[0].value).resolves.toBeUndefined(); expect(run).not.toHaveBeenCalled();
});
it.each([['binding-a', 'binding-b'], ['binding-a', 'binding-a']])('observes multi-entry batch %s %s read-only', async (first, second) => {
  const ids = [first, second], activeTask = { taskId: 'batch', operation: 'sync', request: { targets: ids.map(bindingId => ({ bindingId })) }, phase: 'rendering' }, observe = vi.fn(context.observe);
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title A' }, { id: 'binding-b', name: 'Title B' }], editContext: { bindingId: 'binding-b', nonce: 'batch-b' }, activeTask }), task: () => activeTask });
  render(<DavinciExportActions context={{ ...context, observe }} request={call}/>); await waitFor(() => expect(observe).toHaveBeenCalledOnce()); expect(screen.getByRole('status').textContent).toContain('2 个目标'); expect(screen.getByRole('status').textContent).toContain('只查看完整任务'); expect(screen.queryByRole('button', { name: '取消发送' })).toBeNull(); expect(activeTask.request.targets.map(target => target.bindingId)).toEqual(ids);
});
it('cancels a restored fixed send without labeling it an update of selected B', async () => {
  const fixed = preparation({ operation: 'send', export: options, idempotencyKey: 'accepted-send-key' }), activeTask = { taskId: 'new-media-existing', operation: 'send', request: fixed.request, phase: 'rendering' };
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-b', name: 'Title B' }], activeTask }), task: () => activeTask, cancel: () => ({}) });
  render(<DavinciExportActions context={context} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '取消发送' })); expect(screen.getByRole('status').textContent).toContain('发送新素材'); expect(screen.getByRole('status').textContent).toContain('V2'); expect(screen.getByRole('status').textContent).not.toContain('Title B'); await waitFor(() => expect(routeCalls(call, 'cancel')).toHaveLength(1)); expect(routeCalls(call, 'cancel')[0][1]).toEqual({ taskId: 'new-media-existing' });
});
it('keeps the selected binding when an external send completes', async () => {
  const fixed = preparation({ operation: 'send', export: options, idempotencyKey: 'external-key' }), activeTask = { taskId: 'external-send', operation: 'send', request: fixed.request, phase: 'rendering' };
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title A' }, { id: 'binding-b', name: 'Title B' }], editContext: { bindingId: 'binding-b', nonce: 'keep-b' }, activeTask }), task: () => ({ ...activeTask, phase: 'completed', results: [{ bindingId: 'binding-a' }] }), inspect: inspectInput });
  render(<DavinciExportActions context={context} request={call}/>); await waitFor(() => expect(routeCalls(call, 'inspect')).toHaveLength(1)); expect(routeCalls(call, 'inspect')[0][1]).toEqual({ bindingId: 'binding-b', mode: 'status' }); expect(screen.getByRole('combobox').textContent).toContain('Title B');
});
it('queries the new key after lost ACK despite retaining an older completed task', async () => {
  let submitted = 0;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation, send: () => { if (++submitted === 1) return { taskId: 'old-completed', operation: 'send', phase: 'completed' }; throw new Error('Second ACK lost'); }, task: () => ({ taskId: 'new-accepted', operation: 'send', phase: 'completed' }) });
  render(<DavinciExportActions context={context} request={call}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend(); await waitFor(() => expect(screen.getByRole('button', { name: '发送到达芬奇' }).hasAttribute('disabled')).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: '发送到达芬奇' })); await confirmSend(); fireEvent.click(await screen.findByRole('button', { name: '刷新状态' })); await waitFor(() => expect(routeCalls(call, 'task')).toHaveLength(1));
  const keys = routeCalls(call, 'send').map(([, payload]) => payload.idempotencyKey); expect(keys).toHaveLength(2); expect(keys[0]).not.toBe(keys[1]); expect(routeCalls(call, 'task')[0][1]).toEqual({ idempotencyKey: keys[1] });
});

it('deduplicates refresh and ignores its late 404 after status resumes the task', async () => {
  let rejectOld!: (cause: unknown) => void, statusReads = 0, taskReads = 0, completed = false, observationSettled = false;
  const active = { taskId: 'recovered-existing', operation: 'update', request: { bindingId: 'binding-a' } }, observe = vi.fn(context.observe);
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title A' }], activeTask: { ...active, phase: ++statusReads === 1 ? 'outcome-unknown' : 'rendering' } }), task: () => ++taskReads === 1 ? new Promise((_resolve, reject) => { rejectOld = reject; }) : { ...active, phase: completed ? 'completed' : 'rendering' }, inspect: inspectInput });
  render(<DavinciExportActions context={{ ...context, observe }} request={call}/>); const refresh = await screen.findByRole('button', { name: '刷新状态' }); fireEvent.click(refresh); fireEvent.click(refresh); await waitFor(() => expect(taskReads).toBe(1));
  await waitFor(() => expect(observe).toHaveBeenCalledOnce(), { timeout: 4000 }); void observe.mock.results[0].value.then(() => { observationSettled = true; }); await waitFor(() => expect(taskReads).toBeGreaterThan(1));
  await act(async () => rejectOld(new StudioRequestError('Old refresh result missing', 404))); expect(screen.getByRole('status').textContent).toContain('正在渲染'); expect(screen.getByRole('status').textContent).not.toContain('未找到已提交的任务'); expect(observationSettled).toBe(false);
  completed = true; await waitFor(() => expect(observationSettled).toBe(true), { timeout: 2000 }); expect(routeCalls(call, 'send')).toHaveLength(0); expect(routeCalls(call, 'update')).toHaveLength(0);
}, 8000);
it('selects newly inserted media after recovering this window pending send key', async () => {
  let submittedRequest: Record<string, unknown> | undefined, recovered = false;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title A' }, { id: 'binding-b', name: 'Title B' }, ...(recovered ? [{ id: 'binding-c', name: 'New Title C' }] : [])], editContext: { bindingId: 'binding-b', nonce: 'original-b' } }), inspect: inspectInput, 'action-prepare': preparation,
    send: payload => { submittedRequest = payload as Record<string, unknown>; throw new Error('ACK lost'); }, task: payload => { expect(payload).toEqual({ idempotencyKey: submittedRequest!.idempotencyKey }); recovered = true; return { taskId: 'recovered-new-send', operation: 'send', request: submittedRequest, phase: 'completed', results: [{ bindingId: 'binding-c' }] }; } });
  render(<DavinciExportActions context={context} request={call}/>); await waitFor(() => expect(screen.getByRole('combobox').textContent).toContain('Title B')); fireEvent.keyDown(screen.getByRole('button', { name: '达芬奇发送选项' }), { key: 'Enter' }); fireEvent.click(await screen.findByRole('menuitem', { name: '发送为新素材' })); await confirmSend();
  fireEvent.click(await screen.findByRole('button', { name: '刷新状态' })); await waitFor(() => expect(screen.getByRole('combobox').textContent).toContain('New Title C')); await waitFor(() => expect(routeCalls(call, 'inspect').at(-1)?.[1]).toEqual({ bindingId: 'binding-c', mode: 'status' })); expect(routeCalls(call, 'send')).toHaveLength(1); expect(routeCalls(call, 'update')).toHaveLength(0); expect(routeCalls(call, 'task')).toHaveLength(1);
});

function pendingMemory(initial?: PendingBridgeSubmission) {
  let value = initial && structuredClone(initial);
  const storage: BridgePendingStorage = {
    read: vi.fn(() => value && structuredClone(value)),
    write: vi.fn((next: PendingBridgeSubmission) => { value = structuredClone(next); }),
    remove: vi.fn((expectedKey: string) => { if (value?.action.request.idempotencyKey === expectedKey) value = undefined; }),
  };
  return { storage, peek: () => value && structuredClone(value) };
}
it('retains a not-yet-found request and explicitly retries its original payload and key', async () => {
  const persisted = pendingMemory(), run = vi.fn(context.run), observe = vi.fn(context.observe);
  const submitted: Record<string, unknown>[] = [], durableAtSubmit: (PendingBridgeSubmission | undefined)[] = [];
  let completed = false;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation,
    send: payload => { submitted.push(structuredClone(payload as Record<string, unknown>)); durableAtSubmit.push(persisted.peek()); if (submitted.length === 1) throw new Error('ACK lost before request visible'); return { taskId: 'same-key-task', operation: 'send', request: payload, phase: 'rendering' }; },
    task: () => { if (submitted.length === 1) throw new StudioRequestError('Not found yet', 404); return { taskId: 'same-key-task', operation: 'send', request: submitted[0], phase: completed ? 'completed' : 'rendering' }; } });
  const view = render(<DavinciExportActions context={{ ...context, run, observe }} request={call} pendingStorage={persisted.storage}/>);
  fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend(); fireEvent.click(await screen.findByRole('button', { name: '刷新状态' })); await screen.findByRole('button', { name: '重试原请求' });
  const original = submitted[0], key = original.idempotencyKey as string;
  expect(routeCalls(call, 'task')[0][1]).toEqual({ idempotencyKey: key }); expect(persisted.peek()?.action.request).toEqual(original); expect(persisted.storage.remove).not.toHaveBeenCalled(); expect(screen.getByRole('button', { name: '发送到达芬奇' }).hasAttribute('disabled')).toBe(true); expect(submitted).toHaveLength(1);
  view.rerender(<DavinciExportActions context={{ ...context, run, observe, options: { ...options, width: 1920, height: 1080, start: 0, duration: 1 } }} request={call} sourceVersion="changed-after-confirmation" pendingStorage={persisted.storage}/>);
  const retry = screen.getByRole('button', { name: '重试原请求' }); fireEvent.click(retry); fireEvent.click(retry); await waitFor(() => expect(submitted).toHaveLength(2));
  expect(submitted[1]).toEqual(original); expect(durableAtSubmit[0]?.action.request).toEqual(original); expect(durableAtSubmit[1]?.action.request).toEqual(original);
  expect(routeCalls(call, 'action-prepare')).toHaveLength(1); expect(run).toHaveBeenCalledOnce(); expect(observe).toHaveBeenCalledOnce(); expect(persisted.peek()?.taskId).toBe('same-key-task'); completed = true;
  await waitFor(() => expect(persisted.peek()).toBeUndefined(), { timeout: 2000 }); expect(persisted.storage.remove).toHaveBeenCalledWith(key); await expect(observe.mock.results[0].value).resolves.toBeUndefined();
});
it('rehydrates the pending key and task across remounts without another POST or preparation', async () => {
  const persisted = pendingMemory(); let original: Record<string, unknown> | undefined, completed = false, visibleToLookup = false;
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation,
    send: payload => { original = structuredClone(payload as Record<string, unknown>); throw new Error('ACK lost'); },
    task: () => { if (!visibleToLookup) throw new StudioRequestError('Not found yet', 404); return { taskId: 'restored-original-task', operation: 'send', request: original, phase: completed ? 'completed' : 'rendering' }; } });
  const first = render(<DavinciExportActions context={context} request={call} pendingStorage={persisted.storage}/>);
  fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend(); fireEvent.click(await screen.findByRole('button', { name: '刷新状态' })); await screen.findByRole('button', { name: '重试原请求' }); const key = original!.idempotencyKey as string;
  expect(persisted.peek()?.action.request).toEqual(original); expect(persisted.peek()?.taskId).toBeUndefined(); const readsBeforeReopen = routeCalls(call, 'task').length; first.unmount(); visibleToLookup = true;
  const run = vi.fn(context.run), observe = vi.fn(context.observe);
  const second = render(<DavinciExportActions context={{ ...context, run, observe }} request={call} sourceVersion="reopened" pendingStorage={persisted.storage}/>);
  await waitFor(() => expect(observe).toHaveBeenCalledOnce()); expect(routeCalls(call, 'task')[readsBeforeReopen][1]).toEqual({ idempotencyKey: key }); expect(persisted.peek()?.taskId).toBe('restored-original-task'); expect(routeCalls(call, 'send')).toHaveLength(1); expect(routeCalls(call, 'action-prepare')).toHaveLength(1); expect(run).not.toHaveBeenCalled();
  second.unmount(); await expect(observe.mock.results[0].value).resolves.toBeUndefined(); expect(persisted.peek()?.taskId).toBe('restored-original-task'); expect(routeCalls(call, 'cancel')).toHaveLength(0);
  const previousReads = routeCalls(call, 'task').length; completed = true;
  render(<DavinciExportActions context={{ ...context, run }} request={call} sourceVersion="reopened-again" pendingStorage={persisted.storage}/>); await waitFor(() => expect(persisted.peek()).toBeUndefined());
  expect(routeCalls(call, 'task')[previousReads][1]).toEqual({ taskId: 'restored-original-task' }); expect(persisted.storage.remove).toHaveBeenCalledWith(key); expect(routeCalls(call, 'send')).toHaveLength(1); expect(routeCalls(call, 'action-prepare')).toHaveLength(1); expect(run).not.toHaveBeenCalled();
});
it('does not POST when the confirmed request cannot be persisted', async () => {
  const persisted = pendingMemory(), run = vi.fn(context.run); vi.mocked(persisted.storage.write).mockImplementation(() => { throw new Error('Cannot persist bridge submission'); });
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }), 'action-prepare': preparation });
  render(<DavinciExportActions context={{ ...context, run }} request={call} pendingStorage={persisted.storage}/>); fireEvent.click(await screen.findByRole('button', { name: '发送到达芬奇' })); await confirmSend();
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Cannot persist bridge submission')); await expect(run.mock.results[0].value).resolves.toBeUndefined(); expect(persisted.storage.write).toHaveBeenCalledOnce(); expect(persisted.peek()).toBeUndefined(); expect(routeCalls(call, 'send')).toHaveLength(0); expect(routeCalls(call, 'update')).toHaveLength(0); expect(routeCalls(call, 'task')).toHaveLength(0); expect(screen.getByRole('status').getAttribute('data-state')).toBe('error');
});

it('checks its persisted task before observing another active task for the same source', async () => {
  const action = preparation({ operation: 'update', bindingId: 'binding-a', idempotencyKey: 'persisted-a' }) as PendingBridgeSubmission['action'];
  const persisted = pendingMemory({ schemaVersion: 1, action, taskId: 'task-a' });
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title A' }, { id: 'binding-b', name: 'Title B' }], activeTask: { taskId: 'task-b', operation: 'update', request: { bindingId: 'binding-b' }, phase: 'rendering' } }), task: () => ({ taskId: 'task-a', operation: 'update', request: action.request, phase: 'outcome-unknown' }) });
  render(<DavinciExportActions context={context} request={call} pendingStorage={persisted.storage}/>);
  await waitFor(() => expect(routeCalls(call, 'task')).toHaveLength(1)); expect(routeCalls(call, 'task')[0][1]).toEqual({ taskId: 'task-a' }); expect(persisted.peek()?.taskId).toBe('task-a'); expect(screen.getByRole('button', { name: '更新到达芬奇' }).hasAttribute('disabled')).toBe(true); expect(routeCalls(call, 'send')).toHaveLength(0); expect(routeCalls(call, 'update')).toHaveLength(0);
});

it('does not clear invalid persisted recovery data by observing an unrelated task', async () => {
  const persisted = pendingMemory(); vi.mocked(persisted.storage.read).mockReturnValue(null);
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [], activeTask: { taskId: 'unrelated', operation: 'send', phase: 'rendering' } }) });
  render(<DavinciExportActions context={context} request={call} pendingStorage={persisted.storage}/>);
  const send = await screen.findByRole('button', { name: '发送到达芬奇' }); expect(send.hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('status').textContent).toContain('恢复记录无效'); fireEvent.click(screen.getByRole('button', { name: '刷新状态' })); await act(async () => {});
  expect(routeCalls(call, 'task')).toHaveLength(0); expect(routeCalls(call, 'send')).toHaveLength(0); expect(persisted.storage.remove).not.toHaveBeenCalled(); expect(send.hasAttribute('disabled')).toBe(true);
});

it('releases observation when the hydration lookup completes after status already resumed the task', async () => {
  const action = preparation({ operation: 'update', bindingId: 'binding-a', idempotencyKey: 'hydration-key' }) as PendingBridgeSubmission['action'];
  const persisted = pendingMemory({ schemaVersion: 1, action, taskId: 'hydration-task' });
  const active = { taskId: 'hydration-task', operation: 'update', request: action.request, phase: 'rendering' };
  const completed = { ...active, phase: 'completed' };
  let resolveFirst!: (value: unknown) => void, taskReads = 0, released = false;
  const laterPolls: ((value: unknown) => void)[] = [];
  const run = vi.fn(context.run), observe = vi.fn(context.observe);
  const call = request({
    status: () => ({ installed: true, connected: true, bindings: [{ id: 'binding-a', name: 'Title A' }], activeTask: active }),
    task: () => ++taskReads === 1
      ? new Promise(resolve => { resolveFirst = resolve; })
      : new Promise(resolve => { laterPolls.push(resolve); }),
    inspect: inspectInput,
  });
  render(<DavinciExportActions context={{ ...context, run, observe }} request={call} pendingStorage={persisted.storage}/>);
  await waitFor(() => expect(observe).toHaveBeenCalledOnce());
  expect(taskReads).toBeGreaterThanOrEqual(1);
  expect(routeCalls(call, 'task')[0][1]).toEqual({ taskId: 'hydration-task' });
  void observe.mock.results[0].value.then(() => { released = true; });
  expect(released).toBe(false);
  // The manual hydration read must settle the waiter itself. No poll reply can
  // settle it first or replace the captured task object and hide this race.
  await act(async () => resolveFirst(completed));
  await waitFor(() => expect(released).toBe(true));
  await expect(observe.mock.results[0].value).resolves.toBeUndefined();
  expect(persisted.peek()).toBeUndefined();
  expect(persisted.storage.remove).toHaveBeenCalledWith('hydration-key');
  expect(run).not.toHaveBeenCalled();
  expect(routeCalls(call, 'action-prepare')).toHaveLength(0);
  expect(routeCalls(call, 'send')).toHaveLength(0);
  expect(routeCalls(call, 'update')).toHaveLength(0);
  await act(async () => { for (const resolve of laterPolls) resolve(completed); });
});

it('reloads the sidebar guide in the active Studio language and uses the bilingual component name', async () => {
  const call = request({ status: () => ({ installed: true, connected: true, bindings: [] }),
    'sidebar-guide': input => ({ html: `<h1>${(input as { locale: string }).locale === 'en' ? 'MotionHarness Bridge Component' : 'MotionHarness 桥接组件'}</h1>` }) });
  render(<DavinciExportActions context={context} request={call}/>);
  fireEvent.click(await screen.findByRole('button', { name: '关于达芬奇桥接' }));
  fireEvent.click(await screen.findByRole('button', { name: '添加侧栏入口 · 图文步骤' }));
  expect((await screen.findByTitle('侧栏入口图文步骤')).getAttribute('srcdoc')).toContain('MotionHarness 桥接组件');
  act(() => setLocale('en'));
  const english = await screen.findByTitle('Sidebar entry illustrated guide');
  await waitFor(() => expect(english.getAttribute('srcdoc')).toContain('MotionHarness Bridge Component'));
  expect(routeCalls(call, 'sidebar-guide').map(([, input]) => (input as { locale: string }).locale)).toEqual(['zh-CN', 'en']);
  expect(screen.getByRole('heading', { name: 'Add sidebar editing entry' })).toBeTruthy();
});
