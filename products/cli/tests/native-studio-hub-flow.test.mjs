import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const projectId = 'R9ipT3mn';
const buildIds = ['qXD96Wq4', 'qXD96Wq5'];
const now = () => Math.floor(Date.now() / 1000);

test('Motion Hub panel gates unauthenticated users, completes login, opens cloud review in new tab, and manages cloud projects', { timeout: 240000 }, async t => {
  const fixture = await nativeFixture(t, 'studio-hub-flow');
  const state = {
    authorized: false,
    refuseAuthorization: true,
    project: null,
    builds: [],
    comments: [],
    uploads: [],
    share: null,
  };
  let origin = '';
  const view = () => ({
    ...state.project,
    share: state.share ? { active: true, createdAt: now(), passwordProtected: Boolean(state.passwordProtected) } : { active: false, createdAt: null, passwordProtected: false },
    currentBuild: [...state.builds].reverse().find(b => b.state === 'succeeded') ?? null,
    latestBuild: state.builds.at(-1) ?? null,
    openComments: state.comments.filter(c => c.state === 'open').length,
    closedComments: state.comments.filter(c => c.state === 'closed').length,
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const body = Buffer.concat(await Array.fromAsync(req));
    const reply = (value, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const session = () => ({
      user: { id: 'author-1', providerKey: 'test:author', displayName: 'Test Creator' },
      credential: { id: 'cred-1', deviceName: 'Test CLI', createdAt: now(), expiresAt: now() + 3600, scope: 'hub' },
    });

    if (path === '/auth/device/code') {
      return reply({
        device_code: 'd'.repeat(43),
        user_code: 'WXYZ-1234',
        verification_uri: origin + '/device',
        verification_uri_complete: origin + '/device?code=WXYZ-1234',
        expires_in: 600,
        interval: 1,
      });
    }
    if (path === '/auth/device/token') {
      if (state.refuseAuthorization) return reply({ error: 'access_denied' }, 400);
      if (!state.authorized) return reply({ error: 'authorization_pending' }, 400);
      return reply({
        access_token: 'mh_cli_' + 'x'.repeat(43),
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'hub',
        ...session(),
      });
    }
    if (path === '/auth/cli/session') {
      if (!state.authorized) return reply({ error: 'unauthorized' }, 401);
      return reply(session());
    }
    if (path === '/v1/hub/review-receipts') {
      return reply({ items: [] });
    }
    if (path === '/upload') {
      state.uploads.push(body);
      return reply({});
    }
    if (path === '/v1/hub/projects' && req.method === 'GET') {
      return reply({ items: state.project ? [view()] : [], maxProjects: 1 });
    }
    if (path === '/v1/hub/projects' && req.method === 'POST') {
      state.project ??= {
        id: projectId,
        ...JSON.parse(body),
        ownerUserId: 'author-1',
        ownerName: 'Test Creator',
        commentsEnabled: true,
        createdAt: now(),
        updatedAt: now(),
      };
      return reply(view(), 201);
    }
    if (path === `/v1/hub/projects/${projectId}`) {
      if (req.method === 'DELETE') {
        state.project = null;
        state.builds = [];
        state.share = null;
        return reply({ deleted: true });
      }
      if (!state.project) return reply({ error: 'not_found' }, 404);
      return reply(view());
    }
    if (path === `/v1/hub/projects/${projectId}/builds` && req.method === 'POST') {
      const input = JSON.parse(body);
      const build = {
        id: buildIds[state.builds.length] ?? 'qXD96Wq9',
        projectId,
        number: state.builds.length + 1,
        state: 'uploading',
        projectType: state.project.projectType,
        sourceSha256: input.sourceSha256,
        uploadSha256: input.uploadSha256,
        closedComments: 0,
        createdAt: now(),
        finishedAt: null,
        job: null,
      };
      state.builds.push(build);
      return reply({
        build,
        upload: { method: 'PUT', url: origin + '/upload', expiresAt: now() + 900, maxBytes: input.uploadBytes, headers: {} },
      }, 201);
    }
    const buildMatch = /^\/v1\/hub\/projects\/builds\/([^/]+)(\/complete)?$/.exec(path);
    if (buildMatch) {
      const item = state.builds.find(value => value.id === buildMatch[1]);
      if (buildMatch[2]) {
        assert.equal(sha(state.uploads.at(-1)), item.uploadSha256);
        item.state = 'processing';
        item.job = { id: 'job', state: 'queued', phase: 'queued', attempt: 1, errorCode: null, retryable: false };
        return reply(item, 202);
      }
      if (item.state === 'processing') {
        item.state = 'succeeded';
        item.finishedAt = now();
        item.job = { ...item.job, state: 'succeeded', phase: 'validate' };
      }
      return reply({ ...item, diagnostics: [] });
    }
    if (path === `/v1/hub/projects/${projectId}/share` && req.method === 'POST') {
      const payload = JSON.parse(body);
      if (payload.action === 'update_password') {
        state.passwordProtected = Boolean(payload.password);
        return reply({
          share: { active: Boolean(state.share), createdAt: now(), passwordProtected: state.passwordProtected },
          token: null,
          url: null,
        });
      }
      state.share = 'share-token-001';
      if (payload.action === 'reset' && payload.preservePassword && !payload.password) {
        // Keep existing passwordProtected state.
      } else {
        state.passwordProtected = Boolean(payload.password);
      }
      return reply({
        share: { active: true, createdAt: now(), passwordProtected: state.passwordProtected },
        token: state.share,
        url: origin + '/s/' + state.share + '/',
      });
    }
    if (path === `/v1/hub/projects/${projectId}/comments`) {
      return reply({ items: state.comments, commentsEnabled: true, markerSequence: 0 });
    }
    return reply({ error: 'not_found' }, 404);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://localhost:' + server.address().port;
  t.after(() => new Promise(resolve => server.close(resolve)));

  Object.assign(fixture.env, {
    MH_AUTH_DIR: join(fixture.root, 'auth'),
    MH_API_BASE_URL: origin,
    MH_HUB_SITE_URL: origin,
  });

  const directory = join(fixture.root, 'demo-project');
  await fixture.run('new', directory);
  const opened = await fixture.run('open', directory);

  const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  // 1. Open editor while signed out -> click Motion Hub -> Cloud review -> inline login dialog appears.
  const editorUrl = new URL(opened.url);
  editorUrl.searchParams.set('lang', 'zh-CN');
  await page.goto(editorUrl.href);
  await page.locator('[data-telemetry-id="topbar.hub-account"]').waitFor();
  await page.locator('[data-telemetry-id="topbar.hub-account"]').click();
  await page.locator('[data-telemetry-id="project.cloud-review"]').click();

  await page.getByRole('heading', { name: '登录以使用云端审阅', exact: true }).waitFor();
  assert.equal(context.pages().length, 1, 'unauthenticated click must not open a new tab');

  // 2. Verify the denied authorization, then start again and approve on the mock server.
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

  // 3. Click "继续云端审阅" -> opens in a new tab while preserving the editor tab.
  const [reviewPage] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('button', { name: '继续云端审阅', exact: true }).click(),
  ]);
  reviewPage.on('pageerror', error => errors.push(error.message));
  await reviewPage.waitForURL(/[?&]tab=cloud&draft=/);
  await reviewPage.getByRole('heading', { name: '本地构建', exact: true }).waitFor();
  assert.equal(page.url().includes('/projects/'), true, 'original editor tab stays open');

  // 4. Walk through the 3-step guided workflow: Local build -> Upload & share -> Review & set password.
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

  // 5. Return to Cloud review overview -> cloud projects appear first -> delete cloud project.
  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.back"]').click();
  await reviewPage.getByRole('heading', { name: '云端项目', exact: true }).waitFor();
  await reviewPage.locator('.cloud-project-card').getByText('demo-project', { exact: false }).waitFor();

  await reviewPage.locator('[data-telemetry-id="studio.home.cloud.delete-project"]').click();
  await reviewPage.getByRole('button', { name: '确认删除云端项目', exact: true }).click();
  await reviewPage.getByRole('heading', { name: '还没有云端项目', exact: true }).waitFor();

  assert.deepEqual(errors, []);
});
