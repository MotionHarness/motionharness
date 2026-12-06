// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { setLocale } from '@motionharness/core/i18n';
import { StudioThemeProvider } from '@motionharness/studio/local';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StudioHome } from '../node/studio-home.js';
import { createHomeRequest } from '../node/studio-home-client.js';
import { StudioHubAccount } from '../node/studio-hub-account.js';

const home = `${location.origin}/home/test/`;
const signedIn = { status: 'signed_in', user: { id: 'test-user' }, credential: { id: 'test-credential' } };
const startAuthorization = '在浏览器中登录 / 注册';
const authorizationRefused = 'Authorization was refused. Start sign-in again in Studio.';
const authorizationRefusedChinese = '设备授权已被拒绝。请在 Studio 中重新发起登录。';
const stopped = 'Daemon is stopping';
const stoppedChinese = '本地服务正在停止';

function mockHome(replies: Record<string, () => Response> = {}) {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const action = new URL(String(input)).pathname.split('/api/')[1];
    if (Object.hasOwn(replies, action)) return replies[action]();
    switch (action) {
      case 'state': return Response.json({ hubEnabled: true, recent: [], version: '0.2.2' });
      case 'account/status': return Response.json({ status: 'signed_out' });
      case 'hub/review-receipts': return Response.json({ items: [] });
      default: return Response.json(null);
    }
  });
  vi.stubGlobal('fetch', fetcher);
  return createHomeRequest(`${home}api`, fetcher);
}

async function openAccount(name: string) {
  fireEvent.click(await screen.findByTitle('账户、云端审阅与模板社区'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '登录' }));
  return within(await screen.findByRole('dialog', { name }));
}

beforeEach(() => history.replaceState(null, '', home));

afterEach(() => {
  cleanup();
  setLocale('zh-CN');
  vi.unstubAllGlobals();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
});

it('shows Windows ownership failures in the language of the Studio Home account dialog', async () => {
  const diagnostic = 'MotionHarness storage must be private and owned by this user (owner is Administrators)';
  const request = mockHome({ 'account/status': () => Response.json({ error: diagnostic }, { status: 409 }) });
  render(<StudioHome request={request}/>, { wrapper: StudioThemeProvider });
  const dialog = await openAccount('MotionHarness 账户');
  expect((await dialog.findByRole('alert')).textContent).toBe(
    'MotionHarness 存储必须设为私有，且所有者必须是当前 Windows 用户。目前的所有者为 Administrators（管理员组）。');
  act(() => setLocale('en'));
  expect(within(screen.getByRole('dialog', { name: 'MotionHarness account' })).getByRole('alert').textContent).toBe(diagnostic);
});

it.each([
  ['account/login', 'network_error', 'Cannot reach MotionHarness. Check your network and retry; local credentials were retained.',
    '无法连接 MotionHarness，请检查网络后重试。已保留本地登录信息。'],
  ['account/wait', 'access_denied', authorizationRefused, authorizationRefusedChinese],
  ['account/wait', 'expired_token', 'The authorization code expired. Start sign-in again in Studio.',
    '设备授权码已过期。请在 Studio 中重新发起登录。'],
])('localizes %s failure %s in the project account dialog', async (action, code, message, translated) => {
  mockHome({
    'account/login': () => Response.json({ status: 'authorization_pending', interval: 1, expiresAt: Date.now() + 60_000 }),
    [action]: () => Response.json(code === 'network_error' ? { error: `${code}: ${message}` } :
      { error: `${code}: ${message}`, errorCode: code, message }, { status: 409 }),
  });
  render(<StudioHubAccount variant="topbar" home={home}/>, { wrapper: StudioThemeProvider });
  const dialog = await openAccount('登录 MotionHarness 账户');
  fireEvent.click(dialog.getByRole('button', { name: startAuthorization }));
  expect((await dialog.findByRole('alert', {}, { timeout: 3000 })).textContent).toBe(translated);
  expect(dialog.getByRole('button', { name: startAuthorization })).toHaveProperty('disabled', false);
  act(() => setLocale('en'));
  expect(within(screen.getByRole('dialog', { name: 'Sign in to MotionHarness' })).getByRole('alert').textContent).toBe(message);
});

it('offers sign-in again on Studio Home and keeps a refused authorization visible after status refresh', async () => {
  const request = mockHome({
    'account/login': () => Response.json({ status: 'authorization_pending', interval: 1, expiresAt: Date.now() + 60_000 }),
    'account/wait': () => Response.json({ errorCode: 'access_denied', message: authorizationRefused }, { status: 409 }),
  });
  render(<StudioHome request={request}/>, { wrapper: StudioThemeProvider });
  const dialog = await openAccount('MotionHarness 账户');
  fireEvent.click(dialog.getByRole('button', { name: startAuthorization }));
  expect((await dialog.findByRole('alert', {}, { timeout: 3000 })).textContent).toBe(authorizationRefusedChinese);
  expect(dialog.getByRole('button', { name: startAuthorization })).toHaveProperty('disabled', false);
  await act(async () => fireEvent(window, new Event('focus')));
  expect(dialog.getByRole('alert').textContent).toBe(authorizationRefusedChinese);
  fireEvent.click(dialog.getByRole('button', { name: startAuthorization }));
  expect((await dialog.findByRole('status')).textContent).toBe('等待在浏览器确认授权…');
  expect(dialog.queryByRole('alert')).toBeNull();
});

it.each([
  ['投稿模板', 'publishProject'],
  ['云端审阅', 'cloudReview'],
] as const)('localizes a host error when starting %s from the project', async (label, prop) => {
  mockHome({ 'account/status': () => Response.json(signedIn) });
  const operation = vi.fn().mockRejectedValue(new Error(stopped));
  render(<StudioHubAccount variant="topbar" home={home} {...{ [prop]: operation }}/>, { wrapper: StudioThemeProvider });
  fireEvent.click(await screen.findByTitle('账户、云端审阅与模板社区'));
  await screen.findByText('ID test-user');
  fireEvent.click(screen.getByRole('button', { name: label }));
  expect((await screen.findByRole('alert')).textContent).toBe(stoppedChinese);
  expect(operation).toHaveBeenCalledOnce();
  act(() => setLocale('en'));
  expect(screen.getByRole('alert').textContent).toBe(stopped);
});

it('localizes the host error after a template project was created but could not open', async () => {
  history.replaceState(null, '', '?tab=community&template=qXD96Wq4');
  const directory = 'C:\\Projects\\样例';
  const request = mockHome({
    'account/status': () => Response.json(signedIn),
    'hub/template': () => Response.json({
      id: 'qXD96Wq4', currentVersionId: 'qXD96Wq5', coverUrl: 'https://example.com/cover.png',
      version: { id: 'qXD96Wq5', templateId: 'qXD96Wq4', version: 1, title: 'Test template', projectType: 'standard',
        state: 'published', description: '', license: '', attribution: '', sourceSha256: 'a'.repeat(64), manifestSha256: 'b'.repeat(64) },
    }),
    'project/pick-path': () => Response.json({ path: directory }),
    'hub/import': () => Response.json({ directory, openError: stopped }),
  });
  render(<StudioHome request={request}/>, { wrapper: StudioThemeProvider });
  await screen.findByRole('button', { name: 'test-user' });
  fireEvent.click(await screen.findByRole('button', { name: '创建本地工程并打开…' }));
  const launch = within(await screen.findByRole('dialog', { name: '创建并打开' }));
  fireEvent.click(launch.getByRole('button', { name: '选择保存位置…' }));
  await launch.findByText(directory);
  fireEvent.click(launch.getByRole('button', { name: '创建并打开' }));
  const recovery = within(await screen.findByRole('dialog', { name: '工程已创建' }));
  expect(recovery.getByText(stoppedChinese)).toBeTruthy();
  expect(recovery.getByText(directory)).toBeTruthy();
  act(() => setLocale('en'));
  expect(within(screen.getByRole('dialog', { name: 'Project created' })).getByText(stopped)).toBeTruthy();
});
