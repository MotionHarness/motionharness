import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { get, request as httpRequest } from 'node:http';
import { createConnection, createServer as createTcpServer, isIPv4 } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture, selectExportFormat } from './native-harness.mjs';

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
    await selectExportFormat(page,'png');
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

const freePort = () => new Promise((resolve, reject) => {
  const server = createTcpServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const rawRequest = (port, path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, res => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', chunk => text += chunk);
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on('error', reject);
  if (body !== undefined) req.write(body);
  req.end();
});

test('supports single-domain HTTPS reverse proxy, loopback bind, keep-alive, and browser Standard Studio over a domain', { timeout: 150000 }, async t => {
  const f = await nativeFixture(t, 'studio-domain-single');
  const studioPort = await freePort();
  f.env.MH_STUDIO_BIND = '127.0.0.1';
  f.env.MH_STUDIO_PORT = String(studioPort);
  f.env.MH_STUDIO_ORIGIN = `https://mh.example.test,http://studio.localhost:${studioPort}`;
  f.env.MH_STUDIO_KEEP_ALIVE = '1';

  const started = await f.runCli('daemon', 'start');
  assert.equal(started.network.enabled, true);
  assert.equal(started.network.bind, '127.0.0.1');
  assert.equal(started.network.studioPort, studioPort);
  assert.equal(started.network.keepAlive, true);
  assert.deepEqual(started.network.origins, ['https://mh.example.test', `http://studio.localhost:${studioPort}`]);

  const homeReceipt = await f.runCli('studio', 'home', '--no-browser');
  assert.ok(homeReceipt.urls.includes(`https://mh.example.test${new URL(homeReceipt.url).pathname}`));

  const directory = join(f.root, 'standard-domain');
  await f.run('new', directory);
  await writeFile(join(directory, 'src/scene.js'), `export default ({root}) => ({
    prepareFrame(time) {root.dataset.domainFrame = time; root.style.background = '#135';},
    dispose() {root.replaceChildren();}
  });`);
  const opened = await f.runCli('open', directory);
  const httpsUrl = opened.urls.find(url => url.startsWith('https://mh.example.test/'));
  const domainUrl = opened.urls.find(url => url.startsWith(`http://studio.localhost:${studioPort}/`));
  assert.ok(httpsUrl);
  assert.ok(domainUrl);
  const projectPath = new URL(httpsUrl).pathname;

  const rootRedirect = await rawRequest(studioPort, '/', {
    headers: { Host: 'mh.example.test', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(rootRedirect.status, 307);
  assert.match(rootRedirect.headers.location, /^https:\/\/mh\.example\.test\/home\/[0-9a-f]+\/$/);

  const viaXfh = await rawRequest(studioPort, projectPath, {
    headers: { Host: `127.0.0.1:${studioPort}`, 'X-Forwarded-Host': 'mh.example.test', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(viaXfh.status, 200);
  assert.ok(viaXfh.text.includes('name="mh-standard-preview-origin" content="https://mh.example.test"'));
  assert.ok(viaXfh.text.includes('name="mh-studio-home" content="https://mh.example.test/home/'));

  const stateRes = await rawRequest(studioPort, `${projectPath}${opened.api}/state`, {
    headers: { Host: 'mh.example.test', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(stateRes.status, 200);
  const state = JSON.parse(stateRes.text);
  const previewPath = `${new URL(opened.sessionUrl).pathname}/preview/${state.generation}`;
  const previewRes = await rawRequest(studioPort, previewPath, {
    headers: { Host: 'mh.example.test', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers['content-security-policy'], "frame-ancestors 'self' https://mh.example.test");
  assert.ok(previewRes.text.includes('name="mh-parent-origin" content="https://mh.example.test"'));

  const renameBody = JSON.stringify({ title: 'Renamed via HTTPS proxy', expectedRevision: state.document.revision, expectedBuildId: state.buildId });
  const renameOk = await rawRequest(studioPort, `${projectPath}${opened.api}/rename`, {
    method: 'POST',
    headers: { Host: 'mh.example.test', 'X-Forwarded-Proto': 'https', Origin: 'https://mh.example.test', 'Content-Type': 'application/json' },
    body: renameBody,
  });
  assert.equal(renameOk.status, 200);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', directory)).document.title, 'Renamed via HTTPS proxy');

  const wrongOrigin = await rawRequest(studioPort, `${projectPath}${opened.api}/state`, {
    headers: { Host: 'mh.example.test', 'X-Forwarded-Proto': 'https', Origin: 'https://evil.invalid' },
  });
  assert.equal(wrongOrigin.status, 403);
  const wrongHost = await rawRequest(studioPort, projectPath, {
    headers: { Host: 'evil.invalid', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(wrongHost.status, 403);
  const daemonDenied = await rawRequest(studioPort, '/daemon/status', {
    headers: { Host: 'mh.example.test', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(daemonDenied.status, 403);

  const browser = await chromium.launch({ executablePath: findBrowserExecutable(), headless: true, downloadsPath: f.root });
  try {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(domainUrl);
    await page.waitForSelector('main[data-preview-current="true"]');
    const previewSrc = await page.locator('iframe[data-mh-preview]').getAttribute('src');
    assert.equal(new URL(previewSrc).origin, `http://studio.localhost:${studioPort}`);
    const scene = page.frameLocator('iframe[data-mh-preview]').frameLocator('iframe[title="Standard scene"]');
    await scene.locator('[data-domain-frame="0"]').waitFor();
    await f.run('studio', 'seek', '1.25', '--project', directory);
    await scene.locator('[data-domain-frame="1.25"]').waitFor();

    const homeRes = await page.goto(`http://studio.localhost:${studioPort}/`);
    assert.equal(homeRes.status(), 200);
    assert.match(new URL(page.url()).pathname, /^\/home\//);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('supports dual-subdomain preview isolation on one port and bare hostname direct access', { timeout: 150000 }, async t => {
  const f = await nativeFixture(t, 'studio-domain-dual');
  const studioPort = await freePort();
  f.env.MH_STUDIO_BIND = '127.0.0.1';
  f.env.MH_STUDIO_PORT = String(studioPort);
  f.env.MH_STUDIO_ORIGIN = `http://studio.localhost:${studioPort}`;
  f.env.MH_PREVIEW_ORIGIN = `http://preview.localhost:${studioPort}`;

  const directory = join(f.root, 'standard-dual');
  await f.run('new', directory);
  await writeFile(join(directory, 'src/scene.js'), `export default ({root}) => ({
    prepareFrame(time) {root.dataset.dualFrame = time; root.style.background = '#254';},
    dispose() {root.replaceChildren();}
  });`);
  const opened = await f.runCli('open', directory);
  const studioUrl = opened.urls.find(url => url.startsWith(`http://studio.localhost:${studioPort}/`));
  assert.ok(studioUrl);

  const previewApiBlocked = await rawRequest(studioPort, `${new URL(opened.sessionUrl).pathname}/api/state`, {
    headers: { Host: `preview.localhost:${studioPort}` },
  });
  assert.equal(previewApiBlocked.status, 403);

  const browser = await chromium.launch({ executablePath: findBrowserExecutable(), headless: true, downloadsPath: f.root });
  try {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(studioUrl);
    await page.waitForSelector('main[data-preview-current="true"]');
    const previewSrc = await page.locator('iframe[data-mh-preview]').getAttribute('src');
    assert.equal(new URL(previewSrc).origin, `http://preview.localhost:${studioPort}`);
    const scene = page.frameLocator('iframe[data-mh-preview]').frameLocator('iframe[title="Standard scene"]');
    await scene.locator('[data-dual-frame="0"]').waitFor();
    await f.run('studio', 'seek', '1.5', '--project', directory);
    await scene.locator('[data-dual-frame="1.5"]').waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }

  await f.run('daemon', 'stop');
  delete f.env.MH_PREVIEW_ORIGIN;
  f.env.MH_STUDIO_ORIGIN = 'nas.local';
  const directOpened = await f.runCli('open', directory);
  const directUrl = directOpened.urls.find(url => url.startsWith(`http://nas.local:${studioPort}/`));
  assert.ok(directUrl);
  const previewPort = directOpened.networkPreviewPort;
  const pageRes = await rawRequest(studioPort, new URL(directUrl).pathname, {
    headers: { Host: `nas.local:${studioPort}` },
  });
  assert.equal(pageRes.status, 200);
  assert.ok(pageRes.text.includes(`name="mh-standard-preview-origin" content="http://nas.local:${previewPort}"`));
  const state = JSON.parse((await rawRequest(studioPort, `${new URL(directUrl).pathname}${directOpened.api}/state`, {
    headers: { Host: `nas.local:${studioPort}` },
  })).text);
  const directPreviewRes = await rawRequest(previewPort, `${new URL(directOpened.sessionUrl).pathname}/preview/${state.generation}`, {
    headers: { Host: `nas.local:${previewPort}` },
  });
  assert.equal(directPreviewRes.status, 200);
  assert.equal(directPreviewRes.headers['content-security-policy'], `frame-ancestors 'self' http://nas.local:${studioPort}`);
});
