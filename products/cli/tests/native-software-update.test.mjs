import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture, execute } from './native-harness.mjs';

const binary = fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
const candidate = process.env.MH_UPDATE_CANDIDATE_BINARY;
const source = `import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Scene=defineComponent({id:'update-scene',parameters:{color:field.color({label:'Color',default:'#41b58a'})},component:({color})=><div style={{width:'100%',height:'100%',background:color}}>MotionHarness update</div>});
export default defineComposition({id:'update-qa',component:Scene,width:320,height:180,duration:4,fps:30});`;

// Set MH_UPDATE_CANDIDATE_BINARY to a newer native candidate to exercise the
// complete installed product. Ordinary runs use the updater's isolated npm,
// UI and native lifecycle tests without building a second Rust product.
test('installed Studio updates beside the menu, preserves multiple views and reopens editable/exportable projects', {
  skip: !candidate || process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 240000,
}, async t => {
  const f = await nativeFixture(t, 'software-update');
  const oldVersion = (await execute(binary, ['--version'], f.env)).trim().slice(3);
  const newVersion = (await execute(candidate, ['--version'], f.env)).trim().slice(3);
  assert.notEqual(newVersion, oldVersion);
  const prefix = join(f.root, 'npm-prefix'), upstream = f.env.npm_config_registry;
  const packages = new Map();
  const registry = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      for (const [name, versions] of packages) {
        const archive = versions.find(item => path === '/' + item.filename);
        if (archive) { res.setHeader('Content-Length', archive.size); createReadStream(archive.path).pipe(res); return; }
        if (path === '/' + name) {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ name, 'dist-tags': { latest: newVersion }, versions: Object.fromEntries(versions.map(item => [item.manifest.version,
            { ...item.manifest, dist: { tarball: `http://127.0.0.1:${registry.address().port}/${item.filename}`, integrity: item.integrity } }])) })); return;
        }
      }
      const response = await fetch(upstream + req.url.replace(/^\//, ''));
      res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/octet-stream' });
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) { res.writeHead(500).end(String(error)); }
  });
  registry.listen(0, '127.0.0.1'); await once(registry, 'listening');
  t.after(() => new Promise(resolve => { registry.closeAllConnections(); registry.close(resolve); }));
  const registryUrl = `http://127.0.0.1:${registry.address().port}/`;
  Object.assign(f.env, { npm_config_registry: registryUrl, NPM_CONFIG_REGISTRY: registryUrl, npm_config_prefix: prefix, NPM_CONFIG_PREFIX: prefix,
    npm_config_cache: join(f.root, 'npm-cache'), NPM_CONFIG_CACHE: join(f.root, 'npm-cache'), CI: 'true', MH_EXPORT_WORKERS: '1',
    MH_NODE_EXEC_PATH: process.execPath, MH_CLI_BRIDGE: fileURLToPath(new URL('../node/build-tool.mjs', import.meta.url)),
    MH_BRIDGE_DIR: join(f.root, 'bridge'), MH_SOFTWARE_UPDATE_DIR: join(f.root, 'updates') });
  const entryName = '@motionharness/cli', platformName = '@motionharness/cli-darwin-arm64';
  for (const [version, native] of [[oldVersion, binary], [newVersion, candidate]]) for (const name of [entryName, platformName]) {
    const folder = join(f.root, `${name.replaceAll('/', '-')}-${version}`); await mkdir(join(folder, 'bin'), { recursive: true });
    const manifest = { name, version, type: 'module', ...(name === entryName ? { bin: { mh: 'bin/mh' }, engines: { node: '>=22.15.0' }, optionalDependencies: { [platformName]: version } } : { os: ['darwin'], cpu: ['arm64'] }) };
    await writeFile(join(folder, 'package.json'), JSON.stringify(manifest));
    if (name === platformName) await cp(native, join(folder, 'bin/mh'));
    else for (const [from, to] of [['npm-entry.mjs', 'mh'], ['npm-launcher.mjs', 'npm-resolve.mjs'], ['windows-update.mjs', 'windows-update.mjs']]) await cp(new URL('../release/' + from, import.meta.url), join(folder, 'bin', to));
    const [packed] = JSON.parse(await execute('npm', ['pack', '--ignore-scripts', '--json', folder, '--pack-destination', f.root], f.env, f.root));
    const archive = join(f.root, packed.filename), hash = createHash('sha512');
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    packages.set(name, [...packages.get(name) ?? [], { manifest, path: archive, filename: packed.filename, size: packed.size, integrity: 'sha512-' + hash.digest('base64') }]);
  }
  await execute('npm', ['install', '--global', `${entryName}@${oldVersion}`, '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund'], f.env, f.root);
  f.env.MH_NPM_PACKAGE_JSON = join(prefix, 'lib/node_modules', entryName, 'package.json');
  const launcher = join(prefix, 'bin/mh');
  const runInstalled = async (...args) => JSON.parse(await execute(launcher, args, f.env));
  const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  const reportBase = fileURLToPath(new URL('../../../.tmp/software-update/browser/', import.meta.url));
  const report = join(reportBase, basename(f.root)); await mkdir(report, { recursive: true });
  try {
    const a = await f.project('A', source), b = await f.project('B', source);
    const packageBefore = await readFile(join(a.directory, 'package.json')), lockBefore = await readFile(join(a.directory, 'pnpm-lock.yaml'));
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    await context.addInitScript(() => localStorage.setItem('mh.ui.locale', 'zh-CN'));
    const pages = await Promise.all([context.newPage(), context.newPage(), context.newPage()]);
    const projects = [a, a, b], times = [1.25, 2.5, 0.5], errors = [];
    for (let i = 0; i < pages.length; i++) {
      pages[i].on('pageerror', error => errors.push(error.message));
      await pages[i].goto(projects[i].url + '/');
      await pages[i].waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true');
      const clientId = await pages[i].locator('meta[name="mh-client"]').getAttribute('content');
      const response = await fetch(projects[i].url + projects[i].api + '/studio/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, operation: { type: 'playback', operation: { type: 'seek', time: times[i] } } }) });
      assert.equal(response.status, 200, await response.clone().text());
    }
    const page = pages[0];
    // A tab may be suspended after saving while another tab blocks updating.
    // Returning later must release its transition lock without a page reload.
    const frozenClient = await page.locator('meta[name="mh-client"]').getAttribute('content');
    const preparedView = await fetch(a.url + a.api + '/studio/control', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: frozenClient, operation: { type: 'project-transition', phase: 'prepare' } }) });
    assert.equal(preparedView.status, 200, await preparedView.clone().text());
    assert.equal((await preparedView.json()).state.locked, true);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    await new Promise(resolve => setTimeout(resolve, 16000));
    const daemon = JSON.parse(await readFile(join(f.env.MH_DAEMON_DIR, 'daemon.json'), 'utf8'));
    const aborted = await fetch(daemon.url + '/daemon/software-update/abort', { method: 'POST', headers: { Authorization: `Bearer ${daemon.token}` } });
    assert.equal(aborted.status, 200, await aborted.clone().text());
    assert.equal((await (await fetch(a.url + a.api + '/software-update/status')).json()).phase, 'error', 'abort ends the pending update action');
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
    await page.bringToFront();
    await f.until(async () => {
      const { sessions } = await (await fetch(a.url + a.api + '/studio/sessions')).json();
      return sessions.some(view => view.clientId === frozenClient && view.state.locked === false);
    }, 'suspended Studio resumes after an aborted update');
    await cdp.detach();
    await page.locator('[data-telemetry-id="topbar.software-update"]').click();
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await page.getByText('更新已准备好。安装后将重新打开当前工程。').waitFor({ timeout: 60000 });
    // Use the real Studio transport: it adds origin metadata to preferences.
    const autoCheck = page.getByRole('checkbox', { name: '自动检查更新', exact: true });
    const autoDownload = page.getByRole('checkbox', { name: '后台下载更新', exact: true });
    const autoInstall = page.getByRole('checkbox', { name: '所有工程会话结束后自动安装', exact: true });
    const setPreference = async (control, key, value) => {
      assert.equal(await control.isChecked(), !value);
      await control.click();
      await f.until(async () => (await (await fetch(a.url + a.api + '/software-update/status')).json()).preferences[key] === value, `saved ${key}=${value}`);
      await f.until(async () => await autoCheck.isEnabled(), 'update preferences available');
      assert.equal(await control.isChecked(), value);
    };
    await setPreference(autoCheck, 'autoCheck', false);
    await setPreference(autoDownload, 'autoDownload', false);
    await setPreference(autoInstall, 'autoInstall', true);
    assert.equal(await autoCheck.isChecked(), true);
    assert.equal(await autoDownload.isChecked(), true);
    await setPreference(autoInstall, 'autoInstall', false);
    assert.equal(await page.locator('.studio-software-update-preferences').evaluate(element => getComputedStyle(element).display), 'grid');
    await page.screenshot({ path: join(report, 'update-dialog.png') });
    await page.getByRole('button', { name: '稍后', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    const placement = await page.locator('[data-telemetry-id="topbar.software-update"]').evaluate(button => {
      const menu = document.querySelector('[data-telemetry-id="topbar.project-menu"]');
      const a = button.getBoundingClientRect(), b = menu.getBoundingClientRect();
      return { adjacent: button.previousElementSibling === menu, outsideDropdown: !button.closest('[role="menu"]'), x: a.x, menuRight: b.right, background: getComputedStyle(button).backgroundColor };
    });
    assert(placement.adjacent && placement.outsideDropdown && placement.x >= placement.menuRight);
    assert.equal(placement.background, 'rgb(245, 184, 75)');
    await page.screenshot({ path: join(report, 'update-next-to-menu.png') });
    await page.locator('.studio-topbar').screenshot({ path: join(report, 'update-header.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.locator('[data-telemetry-id="topbar.software-update"]').isVisible());
    await page.screenshot({ path: join(report, 'update-compact.png') });
    await page.setViewportSize({ width: 1440, height: 960 });
    const beforeFrame = join(report, 'before-update.png');
    await f.run('preview', '--time', '1.25', '--output', beforeFrame, '--project', a.directory);

    // A background destination owns its export UI; it must still block updates.
    const pending = f.run('render', join(f.root, 'busy.mp4'), '--owner', 'bridge-davinci:update-qa', '--json', '{"duration":4,"fps":240,"width":1920,"height":1080}', '--project', a.directory);
    let exportFailure;
    void pending.catch(error => { exportFailure = error; });
    await f.until(async () => {
      if (exportFailure) throw exportFailure;
      return (await f.run('render', 'status', '--project', a.directory))?.locked;
    }, 'export in progress');
    const blocked = await fetch(a.url + a.api + '/software-update/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(blocked.status, 200);
    await f.until(async () => (await (await fetch(a.url + a.api + '/software-update/status')).json()).phase === 'error', 'update postponed during export');
    assert.equal(JSON.parse(await readFile(f.env.MH_NPM_PACKAGE_JSON, 'utf8')).version, oldVersion);
    assert.equal((await f.run('render', 'status', '--project', a.directory)).locked, true);
    await f.run('render', 'cancel', '--project', a.directory); await assert.rejects(pending, /cancelled/i);
    await f.run('project', 'rename', 'Saved before update', '--project', a.directory);
    const before = await f.run('inspect', '--view', 'full', '--project', a.directory);
    await f.until(async () => {
      const response = await fetch(a.url + a.api + '/studio/sessions');
      if (!response.ok) return false;
      const { sessions } = await response.json();
      return sessions.length >= 2 && sessions.every(view => !view.state.locked && view.state.documentRevision === before.document.revision);
    }, 'saved Studio reports');
    if (!await page.getByRole('dialog', { name: '软件更新', exact: true }).isVisible()) await page.locator('[data-telemetry-id="topbar.software-update"]').click();
    await page.getByRole('button', { name: '更新并重新打开', exact: true }).click();
    for (let i = 0; i < pages.length; i++) {
      await pages[i].waitForFunction(version => document.querySelector('meta[name="mh-version"]')?.getAttribute('content') === version, newVersion, { timeout: 90000 });
      await pages[i].waitForFunction(time => document.querySelector('main')?.getAttribute('data-preview-current') === 'true' && Number(document.querySelector('main')?.getAttribute('data-preview-time')) === time, times[i]);
    }
    assert.deepEqual(await readFile(join(a.directory, 'package.json')), packageBefore);
    assert.deepEqual(await readFile(join(a.directory, 'pnpm-lock.yaml')), lockBefore);
    const after = await runInstalled('inspect', '--view', 'full', '--project', a.directory);
    assert.deepEqual(after.document, before.document);
    await runInstalled('project', 'rename', 'Editable after update', '--project', a.directory);
    const frame = join(report, 'after-update.png'), movie = join(report, 'after-update.mp4'), archive = join(f.root, 'updated.vmg');
    await runInstalled('preview', '--time', '1.25', '--output', frame, '--project', a.directory);
    assert.deepEqual(PNG.sync.read(await readFile(frame)).data, PNG.sync.read(await readFile(beforeFrame)).data, 'the update preserves actual rendered pixels');
    await runInstalled('render', movie, '--owner', 'bridge-davinci:update-qa', '--json', '{"duration":0.2}', '--project', a.directory);
    assert.equal((await readFile(movie)).subarray(4, 8).toString(), 'ftyp');
    await runInstalled('pack', archive, '--project', a.directory);
    const unpacked = join(f.root, 'reopened'); await runInstalled('unpack', archive, unpacked);
    assert.equal((await runInstalled('inspect', '--view', 'full', '--project', unpacked)).document.title, 'Editable after update');
    const reopenedFrame = join(report, 'after-package-reopen.png');
    await runInstalled('preview', '--time', '1.25', '--output', reopenedFrame, '--project', unpacked);
    assert.deepEqual(PNG.sync.read(await readFile(reopenedFrame)).data, PNG.sync.read(await readFile(frame)).data, 'package reopening preserves actual rendered pixels');
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(report, 'updated-studio.png') });
    await writeFile(join(reportBase, 'latest.json'), JSON.stringify({ directory: report }));
  } catch (error) {
    await cp(join(f.env.MH_DAEMON_DIR, 'daemon.log'), join(report, 'failed-daemon.log')).catch(() => {});
    await writeFile(join(report, 'failure.json'), JSON.stringify({ error: String(error), stack: error.stack, installed: JSON.parse(await readFile(f.env.MH_NPM_PACKAGE_JSON, 'utf8')) }, null, 2)).catch(() => {});
    for (const context of browser.contexts()) for (const [index, page] of context.pages().entries()) await page.screenshot({ path: join(report, `failure-${index}.png`) }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await runInstalled('daemon', 'stop').catch(() => {});
  }
});
