import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeFixture, openBrowserPage } from './native-harness.mjs';
import { createMockHubServer } from './fixtures/mock-hub-server.mjs';

test('Motion Hub panel gates unauthenticated users, completes login, opens cloud review in new tab, and manages cloud projects', { timeout: 240000 }, async t => {
  const fixture = await nativeFixture(t, 'studio-hub-flow');
  const { state } = await createMockHubServer(t, fixture, {
    userId: 'author-1',
    displayName: 'Test Creator',
    credentialPrefix: 'cred-',
    userCode: 'WXYZ-1234',
    authorized: false,
    refuseAuthorization: true,
    shareToken: () => 'share-token-001',
  });

  const opened = await fixture.standardProject('demo-project');
  const editorUrl = new URL(opened.url);
  editorUrl.searchParams.set('lang', 'zh-CN');
  const { context, page, errors } = await openBrowserPage(t, {
    locale: 'zh-CN',
    viewport: { width: 1280, height: 860 },
    url: editorUrl.href,
  });
  await page.locator('[data-telemetry-id="topbar.hub-account"]').waitFor();
  await page.locator('[data-telemetry-id="topbar.hub-account"]').click();
  await page.locator('[data-telemetry-id="project.cloud-review"]').click();

  await page.getByRole('heading', { name: '登录以使用云端审阅', exact: true }).waitFor();
  assert.equal(context.pages().length, 1, 'unauthenticated click must not open a new tab');

  const startLogin = page.locator('[data-telemetry-id="studio.hub.login.start"]');
  await startLogin.click();
  await page.getByRole('dialog').getByRole('alert')
    .filter({ hasText: '设备授权已被拒绝。请在 Studio 中重新发起登录。' }).waitFor();
  await startLogin.waitFor();
  state.refuseAuthorization = false;
  await startLogin.click();
  await page.getByText('WXYZ-1234', { exact: true }).waitFor();
  state.authorized = true;
  await page.getByRole('button', { name: '继续云端审阅', exact: true }).waitFor({ timeout: 15000 });

  const [reviewPage] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('button', { name: '继续云端审阅', exact: true }).click(),
  ]);
  reviewPage.on('pageerror', error => errors.push(error.message));
  await reviewPage.waitForURL(/[?&]tab=cloud&draft=/);
  await reviewPage.getByRole('heading', { name: '本地构建', exact: true }).waitFor();
  assert.equal(page.url().includes('/projects/'), true, 'original editor tab stays open');

  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.build"]').click();
  await reviewPage.getByRole('heading', { name: '上传并创建分享链接', exact: true }).waitFor({ timeout: 60000 });
  await reviewPage.getByText('0 / 1', { exact: true }).waitFor();

  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.upload-and-share"]').click();
  await reviewPage.getByRole('heading', { name: '分享链接与云端批注', exact: true }).waitFor({ timeout: 60000 });
  const shareInput = reviewPage.getByRole('textbox', { name: '分享链接', exact: true });
  assert.match(await shareInput.inputValue(), /\/s\/share-token-001\/$/);

  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.password-edit"]').click();
  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.password"]').fill('secret123');
  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.password-save"]').click();
  await reviewPage.getByText('已设访问密码', { exact: true }).waitFor();
  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.password-value"]').waitFor();

  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.back"]').click();
  await reviewPage.getByRole('heading', { name: '云端项目', exact: true }).waitFor();
  await reviewPage.locator('.cloud-project-card').getByText('demo-project', { exact: false }).waitFor();

  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.delete-project"]').click();
  await reviewPage.getByRole('button', { name: '确认删除云端项目', exact: true }).click();
  await reviewPage.getByRole('heading', { name: '还没有云端项目', exact: true }).waitFor();

  assert.deepEqual(errors, []);
});
