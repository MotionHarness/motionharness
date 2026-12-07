// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setLocale } from '@motionharness/core/i18n';
import { StudioThemeProvider } from '@motionharness/studio/local';
import type { StudioRequest } from '@motionharness/studio';
import { SoftwareUpdateButton, updateHandoffUrl, type SoftwareUpdateStatus } from '../node/software-update.js';

afterEach(() => { cleanup(); setLocale('zh-CN'); });
const ready: SoftwareUpdateStatus = { phase: 'ready', currentVersion: '0.0.22', latestVersion: '0.0.23', updateAvailable: true, prepared: true, installSupported: true,
  preferences: { autoCheck: true, autoDownload: true, autoInstall: false } };

it('shows a prominent update control without opening the project dropdown or a modal on startup', async () => {
  const request = vi.fn(async () => ready) as unknown as StudioRequest;
  const view = render(<SoftwareUpdateButton request={request} currentVersion="0.0.22" clientId="tab"/>, { wrapper: StudioThemeProvider });
  const trigger = await screen.findByRole('button', { name: '发现新版本' });
  expect(trigger.getAttribute('data-update-available')).toBe('true');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(trigger);
  expect(await screen.findByRole('button', { name: '更新并重新打开' })).toBeTruthy();
  expect(view.container.querySelector('[data-telemetry-id="topbar.software-update"]')).toBe(trigger);
  expect((request as ReturnType<typeof vi.fn>).mock.calls.some(([path]) => path === 'software-update/start')).toBe(false);
});

it('uses the host handoff only after the update action and preserves the current tab identity', async () => {
  const handoffUrl = 'http://127.0.0.1:12345/' + 'a'.repeat(64), navigate = vi.fn();
  const request = vi.fn(async (path: string) => path === 'software-update/start' ? { ...ready, phase: 'restarting', handoffUrl } : ready) as unknown as StudioRequest;
  render(<SoftwareUpdateButton request={request} currentVersion="0.0.22" clientId="current-tab" navigate={navigate}/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByRole('button', { name: '发现新版本' }));
  fireEvent.click(screen.getByRole('button', { name: '更新并重新打开' }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith(handoffUrl + '?client=current-tab'));
});

it('persists the automatic install preference at the host and leaves unsupported installations actionable', async () => {
  const request = vi.fn(async (path: string, body?: Record<string, unknown>) => path === 'software-update/preferences' ? { ...ready, preferences: { ...ready.preferences, ...body } } : ready) as unknown as StudioRequest;
  const view = render(<SoftwareUpdateButton request={request} currentVersion="0.0.22" clientId="tab"/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByRole('button', { name: '发现新版本' }));
  const automatic = screen.getByRole('checkbox', { name: '所有工程会话结束后自动安装' });
  expect(automatic.getAttribute('aria-checked')).toBe('false'); fireEvent.click(automatic);
  await waitFor(() => expect((request as ReturnType<typeof vi.fn>).mock.calls).toContainEqual(['software-update/preferences', { autoInstall: true }]));
  view.unmount();
  const unsupported = vi.fn(async () => ({ ...ready, prepared: false, installSupported: false })) as unknown as StudioRequest;
  render(<SoftwareUpdateButton request={unsupported} currentVersion="0.0.22" clientId="tab"/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByRole('button', { name: '发现新版本' }));
  expect((screen.getByRole('button', { name: '更新并重新打开' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('此安装来源请使用原包管理器更新。应用内更新支持 npm 全局安装。')).toBeTruthy();
});

it('does not interrupt editing when the background host check fails', async () => {
  const request = vi.fn(async () => { throw new Error('Offline'); }) as unknown as StudioRequest;
  render(<SoftwareUpdateButton request={request} currentVersion="0.0.22" clientId="tab"/>, { wrapper: StudioThemeProvider });
  await waitFor(() => expect(request).toHaveBeenCalled());
  expect(screen.queryByRole('alert')).toBeNull(); expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: '软件更新' })).toBeTruthy();
});

it('replaces a previous up-to-date result when the next check fails and lets the user retry', async () => {
  const upToDate: SoftwareUpdateStatus = { ...ready, phase: 'idle', latestVersion: ready.currentVersion, updateAvailable: false, prepared: false };
  let status = upToDate;
  const request = vi.fn(async (path: string) => {
    if (path === 'software-update/check') {
      status = status.phase === 'idle'
        ? { ...upToDate, phase: 'error', error: 'Update timed out', failureStage: 'check' }
        : upToDate;
    }
    return status;
  }) as unknown as StudioRequest;
  render(<SoftwareUpdateButton request={request} currentVersion={ready.currentVersion} clientId="tab"/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByRole('button', { name: '软件更新' }));
  await screen.findByText('当前已是最新版本。');
  const check = screen.getByRole('button', { name: '检查更新' });
  fireEvent.click(check);
  await screen.findByText('无法检查更新。');
  expect(screen.queryByText('当前已是最新版本。')).toBeNull();
  expect(screen.getByRole('alert').textContent).toBe('更新超时');
  fireEvent.click(check);
  await screen.findByText('当前已是最新版本。');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows that a new version was found when preparing the download fails', async () => {
  setLocale('en');
  const status: SoftwareUpdateStatus = { ...ready, phase: 'error', prepared: false, failureStage: 'download', error: 'Update timed out' };
  const request = vi.fn(async () => status) as unknown as StudioRequest;
  render(<SoftwareUpdateButton request={request} currentVersion={ready.currentVersion} clientId="tab"/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByRole('button', { name: 'Update available' }));
  expect(screen.getByText("A new version is available, but it couldn't be downloaded or verified.")).toBeTruthy();
  expect(screen.getByText(`→ ${ready.latestVersion}`)).toBeTruthy();
});

it('rejects remote or malformed restart addresses', () => {
  for (const url of ['https://example.com/' + 'a'.repeat(64), 'http://localhost:1234/' + 'a'.repeat(64), 'http://127.0.0.1:1234/invalid', 'http://name:password@127.0.0.1:1234/' + 'a'.repeat(64)]) expect(() => updateHandoffUrl(url, 'tab')).toThrow();
});

it('shows custom channel info and resets back to the default release channel', async () => {
  const customStatus: SoftwareUpdateStatus = {
    ...ready,
    currentVersion: '0.1.9-beta.202612021940',
    latestVersion: '0.1.9-beta.202612021950',
    channel: { custom: true, registry: 'http://127.0.0.1:4873', tag: 'preview' },
  };
  const request = vi.fn(async (path: string) => path === 'software-update/reset-channel'
    ? { ...ready, currentVersion: '0.1.9-beta.202612021940', latestVersion: '0.1.8', channel: { custom: false, registry: null, tag: 'latest' } }
    : customStatus) as unknown as StudioRequest;
  render(<SoftwareUpdateButton request={request} currentVersion="0.1.9-beta.202612021940" clientId="tab"/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByRole('button', { name: '发现新版本' }));
  expect(screen.getByText('Beta')).toBeTruthy();
  const reset = screen.getByRole('button', { name: '切回正式版' });
  fireEvent.click(reset);
  await waitFor(() => expect((request as ReturnType<typeof vi.fn>).mock.calls).toContainEqual(['software-update/reset-channel', {}]));
});

it('shows an indeterminate rail only while update work is in flight', async () => {
  const preparing: SoftwareUpdateStatus = { ...ready, phase: 'preparing', prepared: false };
  const request = vi.fn(async () => preparing) as unknown as StudioRequest;
  const view = render(<SoftwareUpdateButton request={request} currentVersion="0.0.22" clientId="tab"/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByRole('button', { name: '发现新版本' }));
  expect(screen.getByRole('heading', { name: '软件更新' })).toBeTruthy();
  const rail = screen.getByRole('progressbar', { name: '软件更新' });
  expect(rail.getAttribute('aria-valuenow')).toBeNull();
  expect(rail.getAttribute('aria-valuetext')).toBe('正在后台下载并验证更新，当前工程可以继续编辑。');
  view.unmount();
  render(<SoftwareUpdateButton request={vi.fn(async () => ready) as unknown as StudioRequest} currentVersion="0.0.22" clientId="tab"/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByRole('button', { name: '发现新版本' }));
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('opens a failed update once, records it at the host and shows it in the reader\'s language', async () => {
  let acknowledged = false;
  const failed = { ...ready, phase: 'ready', lastResult: { phase: 'error', message: 'The update was postponed: Busy', messageZh: '更新已暂缓：忙碌', finishedAt: 42 } } as SoftwareUpdateStatus;
  const request = vi.fn(async (path: string, body?: { finishedAt?: number }) => {
    if (path === 'software-update/acknowledge') { expect(body?.finishedAt).toBe(42); acknowledged = true; }
    return { ...failed, lastResult: { ...failed.lastResult!, acknowledged } };
  }) as unknown as StudioRequest;
  const view = render(<SoftwareUpdateButton request={request} currentVersion="0.0.22" clientId="tab"/>, { wrapper: StudioThemeProvider });
  expect((await screen.findByRole('alert')).textContent).toBe('更新已暂缓：忙碌');
  await waitFor(() => expect(acknowledged).toBe(true));
  setLocale('en');
  expect((await screen.findByRole('alert')).textContent).toBe('The update was postponed: Busy');
  view.unmount();
  // Another browser sees the host's record and does not open the dialog again.
  const before = (request as ReturnType<typeof vi.fn>).mock.calls.length;
  render(<SoftwareUpdateButton request={request} currentVersion="0.0.22" clientId="other"/>, { wrapper: StudioThemeProvider });
  await waitFor(() => expect((request as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(screen.queryByRole('dialog')).toBeNull();
});
