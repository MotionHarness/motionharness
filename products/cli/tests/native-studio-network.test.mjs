import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { createConnection, isIPv4 } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

const getJson = async response => {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
};

test('open toggles the whole existing Studio service and serves Standard and Pro over a network IP', { timeout: 150000 }, async t => {
  const f = await nativeFixture(t, 'studio-network');
  const pro = await f.project('pro-network');
  const directory = join(f.root, 'standard-network');
  await f.run('new', directory);
  await writeFile(join(directory, 'src/scene.js'), `export default ({root}) => ({
    prepareFrame(time) {root.dataset.remoteFrame = time; root.style.background = '#246';},
    dispose() {root.replaceChildren();}
  });`);

  const local = await f.runCli('open', directory, '--local-only');
  assert.equal(local.url, undefined);
  assert.equal(local.urls.length, 1);
  assert.match(local.urls[0], /^http:\/\/127\.0\.0\.1:/);
  assert.equal(local.networkPreviewPort, undefined);
  const opened = await f.runCli('open', directory);
  assert.equal(opened.url, undefined);
  assert.equal(opened.urls[0], local.urls[0]);
  assert.equal(opened.pid, local.pid);
  assert.equal(opened.sessionId, local.sessionId);
  assert.ok(Number.isInteger(opened.networkPreviewPort));
  const external = opened.urls.slice(1).find(url => isIPv4(new URL(url).hostname));
  if (!external) {
    t.skip('No non-loopback IPv4 address for the browser integration test');
    return;
  }
  const origin = new URL(external).origin;
  const api = external + opened.api;
  const proUrl = new URL(new URL(pro.url).pathname, origin).href;
  const previewOrigin = new URL(origin);
  previewOrigin.port = String(opened.networkPreviewPort);

  assert.equal((await fetch(proUrl)).status, 200, 'other projects open on the same network listener');
  const unexpectedHost = await new Promise((resolve, reject) => {
    get(external, { headers: { Host: 'unexpected.invalid' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(unexpectedHost, 403);
  assert.equal((await fetch(api + '/state', { headers: { Origin: 'https://other.invalid' } })).status, 403);
  assert.equal((await fetch(new URL('/daemon/status', origin))).status, 403);
  assert.equal((await fetch(new URL(new URL(opened.sessionUrl).pathname + '/api/state', previewOrigin))).status, 403);

  const browser = await chromium.launch({ executablePath: findBrowserExecutable(), headless: true, downloadsPath: f.root });
  try {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(external);
    assert.equal(await page.evaluate(() => window.isSecureContext), false, 'exercise ordinary network HTTP, not localhost browser exceptions');
    await page.waitForSelector('main[data-preview-current="true"]');
    const preview = page.locator('iframe[data-mh-preview]');
    const previewUrl = await preview.getAttribute('src');
    assert.equal(new URL(previewUrl).origin, previewOrigin.origin);
    const scene = page.frameLocator('iframe[data-mh-preview]').frameLocator('iframe[title="Standard scene"]');
    await scene.locator('[data-remote-frame="0"]').waitFor();
    await f.run('studio', 'seek', '1.25', '--project', directory);
    await scene.locator('[data-remote-frame="1.25"]').waitFor();

    const state = await getJson(await fetch(api + '/state'));
    const changed = await page.evaluate(async ({ api, state }) => {
      const response = await fetch(`${api}/rename`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Saved from network', expectedRevision: state.document.revision, expectedBuildId: state.buildId }) });
      return { ok: response.ok, result: await response.json() };
    }, { api, state });
    assert.ok(changed.ok, JSON.stringify(changed.result));
    assert.equal((await f.run('inspect', '--view', 'full', '--project', directory)).document.title, 'Saved from network');

    await page.getByRole('button', { name: '导出视频', exact: true }).click();
    await page.locator('[data-telemetry-id="studio.export-panel.settings"]').click();
    await page.locator('[data-telemetry-id="export.format.png"]').click();
    await page.getByRole('button', { name: '开始导出', exact: true }).click();
    const artifact = page.getByRole('link', { name: '下载导出文件', exact: true });
    await artifact.waitFor();
    const png = await fetch(new URL(await artifact.getAttribute('href'), origin));
    assert.equal(png.status, 200);
    assert.deepEqual([...new Uint8Array(await png.arrayBuffer()).slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

    const home = await page.goto(origin);
    assert.equal(home.status(), 200);
    assert.match(new URL(page.url()).pathname, /^\/home\//);
    const homeApi = await page.locator('meta[name="mh-home-api"]').getAttribute('content');
    const homeState = await getJson(await fetch(new URL(homeApi + '/state', origin)));
    assert.ok(homeState.recent.some(item => item.url === proUrl), 'the network homepage lists other projects on the same origin');
    const launched = await page.evaluate(async ({ homeApi, directory }) => {
      const response = await fetch(homeApi + '/recent/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) });
      return response.json();
    }, { homeApi, directory: pro.directory });
    assert.equal(launched.studioUrl, proUrl);
    await page.goto(launched.studioUrl);
    await page.locator('[data-preview-current="true"]').first().waitFor();
    await page.goto(external + '/?recover=1');
    await page.waitForSelector('main[data-preview-current="true"]');
    assert.equal(new URL(page.url()).origin, origin);
    assert.deepEqual(errors, []);

    // Do not let an already accepted keep-alive connection survive the switch.
    const remote = new URL(proUrl);
    const socket = createConnection({ host: remote.hostname, port: Number(remote.port) });
    try {
      await once(socket, 'connect');
      socket.write(`GET ${remote.pathname} HTTP/1.1\r\nHost: ${remote.host}\r\n\r\n`);
      const [head] = await once(socket, 'data');
      assert.match(head.toString(), /^HTTP\/1\.1 200 /);
      const disconnected = once(socket, 'close');
      const restricted = await f.runCli('open', pro.directory, '--local-only');
      assert.deepEqual(restricted.urls, [pro.url]);
      assert.equal(restricted.pid, opened.pid);
      assert.equal(restricted.sessionId, pro.sessionId);
      await disconnected;
    } finally { socket.destroy(); }
    for (const url of [external, proUrl, previewUrl]) await assert.rejects(fetch(url, { signal: AbortSignal.timeout(3000) }));
    assert.equal((await fetch(local.urls[0])).status, 200);
    assert.equal((await fetch(pro.url)).status, 200);
    const reopened = await f.runCli('open', directory);
    assert.equal(reopened.sessionId, opened.sessionId);
    assert.equal(reopened.pid, opened.pid);
    assert.equal(reopened.networkPreviewPort, opened.networkPreviewPort);
    assert.equal((await fetch(external)).status, 200);
    assert.equal((await fetch(proUrl)).status, 200);
  } finally { await browser.close(); }
});
