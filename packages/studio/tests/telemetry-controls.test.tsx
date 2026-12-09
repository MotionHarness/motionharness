// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TelemetryControls } from '../src/studio/TelemetryControls.js';
import { createStudioTelemetryController, type StudioTelemetryController } from '../src/studio/telemetry-controller.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { StudioI18nProvider } from '../src/lib/i18n.js';
import { WorkspaceShell } from '../src/components/workspace/WorkspaceShell.js';
import { deferred, enabledPolicy, json, telemetryHost } from './telemetry-fixture.js';

vi.mock('../src/components/moments/OpeningBall.js', () => ({ OpeningBall: () => <canvas/> }));
const controllers: StudioTelemetryController[] = [];
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
});
afterEach(() => { cleanup(); for (const controller of controllers.splice(0)) controller.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); localStorage.clear(); });
const create = () => { const controller = createStudioTelemetryController('/api'); controllers.push(controller); return controller; };
const control = (id: string) => { const element = document.querySelector(`[data-telemetry-id="${id}"]`); if (!(element instanceof HTMLElement)) throw Error(id); return element; };
async function mount(options: { locale?: 'zh-CN' | 'en'; mode?: 'standard' | 'pro'; tutorial?: boolean; welcome?: () => Promise<void> } = {}) {
  const controller = create(); await controller.refresh();
  const ui = render(<StudioI18nProvider locale={options.locale ?? 'zh-CN'}><StudioThemeProvider persist={false}>
    <WorkspaceShell locked={false} projectType={options.mode ?? 'pro'} title="Project" canvas={() => <div>Frame</div>} inspector={null} settings={null} history={null}
      actions={null} saveStatus={null} transport={null} timeline={null} acknowledgeWelcome={options.welcome} managedTutorial={options.tutorial} tutorialTelemetry={options.tutorial ? controller : undefined} quickStartReady={Boolean(options.welcome)} hostActions={<TelemetryControls controller={controller}/>}/>
  </StudioThemeProvider></StudioI18nProvider>);
  return { controller, ui };
}

async function openTelemetry(locale: 'zh-CN' | 'en' = 'zh-CN') {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: locale === 'en' ? 'Project menu' : '工程菜单' }));
  screen.getByRole('menuitem', { name: locale === 'en' ? 'Studio settings' : 'Studio 设置' }).focus();
  await user.keyboard('{ArrowRight}');
  await user.click(screen.getByRole('menuitem', { name: locale === 'en' ? 'Usage statistics and diagnostics' : '使用统计与诊断' }));
  await screen.findByRole('dialog');
}

it.each(['standard', 'pro'] as const)('opens the shared control from the %s project menu and persists the switch', async mode => {
  const host = telemetryHost({ ...enabledPolicy(), notice: { state: 'pending', version: 1 } }); await mount({ mode });
  expect(screen.queryByRole('button', { name: '使用统计与诊断' })).toBeNull();
  expect(screen.queryByRole('region', { name: '使用统计与诊断' })).toBeNull();
  await openTelemetry(); const toggle = screen.getByRole('switch', { name: '发送使用统计与诊断' });
  expect(toggle.getAttribute('aria-checked')).toBe('true'); fireEvent.click(toggle);
  await waitFor(() => expect(screen.getByText('使用统计已关闭')).toBeTruthy());
  expect(host.policy.enabled).toBe(false); expect(host.events).toHaveLength(0);
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(host.notices).toHaveLength(0);
});

it('does not claim a failed disable succeeded and offers a retry', async () => {
  const host = telemetryHost(), write = deferred<Response>(); host.write = () => write.promise; await mount();
  await openTelemetry(); fireEvent.click(control('telemetry.enabled'));
  expect(screen.getByText('正在关闭使用统计并清除未发送事件…')).toBeTruthy(); expect(screen.queryByText('使用统计已关闭')).toBeNull();
  await act(async () => { write.resolve(json({}, 500)); });
  expect(screen.getByText('使用统计状态不可用，请重试。')).toBeTruthy(); expect(screen.queryByRole('switch')).toBeNull();
  host.write = async enabled => { host.policy = { ...host.policy, enabled, epoch: '1' }; return json(host.policy); };
  fireEvent.click(control('telemetry.disable-retry')); await waitFor(() => expect(screen.getByText('使用统计已关闭')).toBeTruthy());
});

it('keeps usage statistics in settings after the quick-start tour', async () => {
  const host = telemetryHost({ ...enabledPolicy(), notice: { state: 'pending', version: 1 } }); await mount({ welcome: async () => {} });
  expect(screen.getByRole('dialog', { name: '欢迎使用 MotionHarness' })).toBeTruthy();
  fireEvent.click(control('studio.quick-start.begin'));
  await waitFor(() => expect(document.querySelector('.studio-quick-start')).toBeTruthy());
  fireEvent.click(control('studio.quick-start.skip'));
  await waitFor(() => expect(document.querySelector('.studio-quick-start')).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('region', { name: '使用统计与诊断' })).toBeNull();
  expect(host.notices).toHaveLength(0);
  expect(host.policy.enabled).toBe(true);
});

const pendingChoice = () => ({ ...enabledPolicy(), enabled: false, choicePending: true });

it.each([true, false])('persists the first tutorial choice (%s) and continues to the overview', async enabled => {
  const host = telemetryHost(pendingChoice());
  await mount({ mode: 'standard', tutorial: true, welcome: async () => {} });
  const welcome = screen.getByRole('dialog', { name: '欢迎使用 MotionHarness' });
  expect(screen.queryByRole('radio', { name: '允许统计' })).toBeNull();
  fireEvent.click(control('studio.quick-start.begin'));
  const notice = await screen.findByRole('dialog', { name: '使用统计与诊断' });
  expect(notice).toBe(welcome);
  const purpose = within(notice).getByText(/^感谢您使用 MotionHarness！/);
  const privacy = within(notice).getByText(/^使用统计不会记录您的账号信息/);
  const details = within(notice).getByText(/^统计包括功能和命令的使用情况/);
  expect(privacy.tagName).toBe('STRONG');
  expect(purpose.compareDocumentPosition(privacy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(privacy.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const allow = within(notice).getByRole('radio', { name: '允许统计' }) as HTMLInputElement;
  const decline = within(notice).getByRole('radio', { name: '关闭统计' }) as HTMLInputElement;
  const continueTutorial = within(notice).getByRole('button', { name: '继续教程' });
  expect(allow.checked).toBe(true);
  expect(decline.checked).toBe(false);
  if (!enabled) fireEvent.click(decline);
  expect(allow.checked).toBe(enabled);
  expect(decline.checked).toBe(!enabled);
  expect(continueTutorial.getAttribute('data-variant')).toBe('default');
  expect(host.policy).toMatchObject({ enabled: false, choicePending: true, epoch: '0' });
  expect(host.fetch.mock.calls.every(([, request]) => request?.method !== 'POST')).toBe(true);
  fireEvent.click(continueTutorial);
  await screen.findByRole('region', { name: '认识 Studio' });
  expect(host.policy).toMatchObject({ enabled, choicePending: false, epoch: '1' });
  expect(host.events).toHaveLength(0);
});

it.each(['unconfigured', 'already decided', 'unavailable'] as const)('continues without a statistics step when %s', async state => {
  const host = telemetryHost({ ...pendingChoice(), configured: state !== 'unconfigured', choicePending: state !== 'already decided' });
  if (state === 'unavailable') host.read = async () => json({}, 500);
  await mount({ mode: 'standard', tutorial: true, welcome: async () => {} });
  fireEvent.click(control('studio.quick-start.begin'));
  await screen.findByRole('region', { name: '认识 Studio' });
  expect(screen.queryByRole('dialog', { name: '使用统计与诊断' })).toBeNull();
  expect(host.fetch.mock.calls.every(([, request]) => request?.method !== 'POST')).toBe(true);
});

it('skips from the welcome window without enabling or recording a choice', async () => {
  const host = telemetryHost(pendingChoice());
  await mount({ mode: 'standard', tutorial: true, welcome: async () => {} });
  fireEvent.click(control('studio.quick-start.skip'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(host.policy).toMatchObject({ enabled: false, choicePending: true });
  expect(host.events).toHaveLength(0);
});

it('dismisses the preselected preference without saving it', async () => {
  const host = telemetryHost(pendingChoice());
  await mount({ mode: 'standard', tutorial: true, welcome: async () => {} });
  fireEvent.click(control('studio.quick-start.begin'));
  await screen.findByRole('dialog', { name: '使用统计与诊断' });
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(host.policy).toMatchObject({ enabled: false, choicePending: true });
  expect(host.fetch.mock.calls.every(([, request]) => request?.method !== 'POST')).toBe(true);
});

it('keeps the preferences open if saving fails and retries with the current selection', async () => {
  const host = telemetryHost(pendingChoice()), write = host.write;
  host.write = async () => json({}, 500);
  await mount({ mode: 'standard', tutorial: true, welcome: async () => {} });
  fireEvent.click(control('studio.quick-start.begin'));
  const continueTutorial = await screen.findByRole('button', { name: '继续教程' });
  fireEvent.click(continueTutorial);
  await screen.findByRole('alert');
  expect(host.policy.enabled).toBe(false);
  host.write = write;
  fireEvent.click(screen.getByRole('radio', { name: '关闭统计' }));
  fireEvent.click(continueTutorial);
  await screen.findByRole('region', { name: '认识 Studio' });
  expect(host.policy).toMatchObject({ enabled: false, choicePending: false });
});

it('shows a background status failure only when the user opens settings', async () => {
  const host = telemetryHost({ ...enabledPolicy(), notice: { state: 'pending', version: 1 } });
  const { controller } = await mount();
  host.read = async () => json({}, 500);
  await act(async () => { await controller.refresh(); });
  expect(controller.getSnapshot().kind).toBe('unavailable');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('region', { name: '使用统计与诊断' })).toBeNull();
  expect(screen.queryByText('使用统计状态不可用，请重试。')).toBeNull();
  expect(host.notices).toHaveLength(0);

  await openTelemetry();
  const dialog = within(screen.getByRole('dialog', { name: '使用统计与诊断' }));
  expect(dialog.getByText('使用统计状态不可用，请重试。')).toBeTruthy();
  host.read = async () => json(host.policy);
  fireEvent.click(dialog.getByRole('button', { name: '重新读取设置' }));
  expect(await dialog.findByRole('switch', { name: '发送使用统计与诊断' })).toBeTruthy();
});

it('explains the unconfigured build in settings', async () => {
  telemetryHost({ ...enabledPolicy(), configured: false }); await mount();
  await openTelemetry();
  expect(screen.getByText('使用统计偏好已开启；此安装未配置接收地址，不采集或发送。')).toBeTruthy();
});

it('localizes the disclosure and settings without exposing implementation details', async () => {
  telemetryHost(); await mount({ locale: 'en' }); await openTelemetry('en');
  const dialog = within(screen.getByRole('dialog', { name: 'Usage statistics and diagnostics' }));
  expect(dialog.getByText(/^Thank you for using MotionHarness!/)).toBeTruthy();
  expect(dialog.getByText(/do not include your account information, project contents, original media/).tagName).toBe('STRONG');
  expect(dialog.getByText(/randomly generated installation ID/)).toBeTruthy();
  expect(dialog.getByText(/keyboard shortcuts outside text editors/)).toBeTruthy();
  expect(dialog.getByRole('switch', { name: 'Send usage statistics and diagnostics' })).toBeTruthy();
  expect(screen.getByRole('dialog').textContent).not.toMatch(/epoch|policy\.lock|upload\.lock/);
});

it('does not create UI, timers, subscriptions or notice requests in a preview capture tab', async () => {
  history.replaceState(null, '', '/?telemetry=preview'); const host = telemetryHost({ ...enabledPolicy(), notice: { state: 'pending', version: 1 } });
  const interval = vi.spyOn(globalThis, 'setInterval'), observer = vi.spyOn(globalThis, 'MutationObserver'), controller = create();
  const subscribe = vi.spyOn(controller, 'subscribe'), ui = render(<TelemetryControls controller={controller}/>);
  await act(async () => { await controller.refresh(); await controller.markNoticePresented(1); });
  expect(ui.container.childElementCount).toBe(0); expect(document.querySelector('[data-telemetry-id]')).toBeNull();
  expect(interval).not.toHaveBeenCalled(); expect(observer).not.toHaveBeenCalled(); expect(subscribe).not.toHaveBeenCalled(); expect(host.fetch).not.toHaveBeenCalled();
});
