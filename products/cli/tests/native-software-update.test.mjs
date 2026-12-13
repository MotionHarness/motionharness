import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBinary, nativeFixture, execute, openBrowserPage, readPng } from './native-harness.mjs';
import { createMockNpmRegistry, packCliPackages } from '../release/test-helpers.mjs';

const binary = nativeBinary;
const candidate = process.env.MH_UPDATE_CANDIDATE_BINARY;
const source = `import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Scene=defineComponent({id:'update-scene',parameters:{color:field.color({label:'Color',default:'#41b58a'})},component:({color})=><div style={{width:'100%',height:'100%',background:color}}>MotionHarness update</div>});
export default defineComposition({id:'update-qa',component:Scene,width:320,height:180,duration:4,fps:30});`;

test('installed Studio updates from Standard and reopens both Standard and Pro views', {
  skip: !candidate || process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 240000,
}, async t => {
  const f = await nativeFixture(t, 'software-update');
  const oldVersion = (await execute(binary, ['--version'], f.env)).trim().slice(3);
  const newVersion = (await execute(candidate, ['--version'], f.env)).trim().slice(3);
  assert.notEqual(newVersion, oldVersion);
  const prefix = join(f.root, 'npm-prefix'), upstream = f.env.npm_config_registry;
  const { url: registryUrl, packages } = await createMockNpmRegistry(t, { latestTag: newVersion, fallbackRegistry: upstream });
  Object.assign(f.env, { npm_config_registry: registryUrl, NPM_CONFIG_REGISTRY: registryUrl, npm_config_prefix: prefix, NPM_CONFIG_PREFIX: prefix,
    npm_config_cache: join(f.root, 'npm-cache'), NPM_CONFIG_CACHE: join(f.root, 'npm-cache'), CI: 'true', MH_EXPORT_WORKERS: '1',
    MH_NODE_EXEC_PATH: process.execPath, MH_CLI_RUNTIME: fileURLToPath(new URL('../', import.meta.url)),
    MH_BRIDGE_DIR: join(f.root, 'bridge'), MH_SOFTWARE_UPDATE_DIR: join(f.root, 'updates') });
  const entryName = '@motionharness/cli', platformName = '@motionharness/cli-darwin-arm64';
  const binaries = { [oldVersion]: binary, [newVersion]: candidate };
  await packCliPackages({
    root: f.root,
    versions: [oldVersion, newVersion],
    packages,
    os: 'darwin',
    cpu: 'arm64',
    platformName,
    stream: true,
    run: (program, args) => execute(program, args, f.env, f.root),
    writeBinary: (folder, version) => cp(binaries[version], join(folder, 'bin/MotionHarness')),
  });
  await execute('npm', ['install', '--global', `${entryName}@${oldVersion}`, '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund'], f.env, f.root);
  f.env.MH_NPM_PACKAGE_JSON = join(prefix, 'lib/node_modules', entryName, 'package.json');
  const launcher = join(prefix, 'bin/mh');
  const runInstalled = async (...args) => JSON.parse(await execute(launcher, args, f.env));
  const { browser, context, page: firstPage, errors } = await openBrowserPage(null, {
    viewport: { width: 1440, height: 960 },
    initScript: () => localStorage.setItem('mh.ui.locale', 'zh-CN'),
    formatError: error => error.message,
  });
  const reportBase = process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR
    ? join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR, 'software-update-browser')
    : fileURLToPath(new URL('../../../.tmp/software-update/browser/', import.meta.url));
  const report = join(reportBase, basename(f.root)); await mkdir(report, { recursive: true });
  try {
    const a = await f.project('A', source);
    const b = await f.standardProject('B');
    const packageBefore = await readFile(join(a.directory, 'package.json')), lockBefore = await readFile(join(a.directory, 'pnpm-lock.yaml'));
    const pages = [firstPage, ...(await Promise.all([context.newPage(), context.newPage()]))];
    const projects = [a, a, b], times = [1.25, 2.5, 0.5];
    const reportingClients = new WeakMap();
    const liveClient = async (target, project) => {
      await target.bringToFront();
      return f.until(async () => {
        const clientId = reportingClients.get(target);
        if (!clientId) return false;
        const { sessions } = await (await fetch(project.url + project.api + '/studio/sessions')).json();
        return sessions.some(view => view.clientId === clientId && view.connected && !view.state.locked) && clientId;
      }, 'the active tab is ready to receive a control command');
    };
    for (let i = 0; i < pages.length; i++) {
      if (i > 0) pages[i].on('pageerror', error => errors.push(error.message));
      pages[i].on('request', request => {
        if (request.url().endsWith('/studio/report')) reportingClients.set(pages[i], request.postDataJSON().clientId);
      });
      await pages[i].goto(projects[i].url + '/');
      await pages[i].waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true');
      const clientId = await liveClient(pages[i], projects[i]);
      const response = await fetch(projects[i].url + projects[i].api + '/studio/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, operation: { type: 'playback', operation: { type: 'seek', time: times[i] } } }) });
      assert.equal(response.status, 200, await response.clone().text());
    }
    const [page, , standardPage] = pages;
    const updateEntry = async target => {
      await target.getByRole('button', { name: '工程菜单' }).click();
      await target.locator('[data-project-menu-group="settings"]').press('ArrowRight');
      const item = target.locator('[role="menuitem"][data-telemetry-id="topbar.software-update"]');
      await item.waitFor();
      return item;
    };
    const frozenClient = await liveClient(page, a);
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
    await (await updateEntry(page)).click();
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await page.getByText('更新已准备好。安装后将重新打开当前工程。').waitFor({ timeout: 60000 });
    await (await updateEntry(standardPage)).press('Escape');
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
    const shortcut = page.getByRole('button', { name: '发现新版本', exact: true });
    await shortcut.waitFor();
    await page.locator('.studio-topbar').screenshot({ path: join(report, 'update-header.png') });
    const entry = await updateEntry(page);
    assert.equal((await entry.textContent()).trim(), '发现新版本');
    assert(await page.locator('button[data-telemetry-id="topbar.software-update"]').isVisible());
    await page.screenshot({ path: join(report, 'update-in-menu.png') });
    await entry.press('Escape');
    await entry.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 390, height: 844 });
    await shortcut.waitFor();
    const compactEntry = await updateEntry(page);
    await page.screenshot({ path: join(report, 'update-compact.png') });
    await compactEntry.press('Escape');
    await page.setViewportSize({ width: 1440, height: 960 });
    const beforeFrame = join(report, 'before-update.png');
    await f.run('preview', '--time', '1.25', '--output', beforeFrame, '--project', a.directory);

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
    const openUpdate = async target => {
      if (!await target.getByRole('dialog', { name: '软件更新', exact: true }).isVisible()) await (await updateEntry(target)).click();
      return target.getByRole('button', { name: '更新并重新打开', exact: true });
    };
    const dismissUpdate = async target => {
      const dialog = target.getByRole('dialog', { name: '软件更新', exact: true });
      if (await dialog.isVisible()) {
        await dialog.getByRole('button', { name: '稍后', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
      }
    };
    const proClient = await liveClient(page, a);
    await dismissUpdate(page);
    const proDraft = page.locator('[data-telemetry-id="markers.compose"]');
    await proDraft.click();
    await page.locator('.studio-agent-input[data-pending]').waitFor();
    await proDraft.fill('Unconfirmed Pro note');
    const proGuard = await fetch(a.url + a.api + '/studio/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      clientId: proClient, operation: { type: 'project-transition', phase: 'prepare' },
    }) });
    assert.equal(proGuard.status, 409, await proGuard.clone().text());
    assert.match((await proGuard.json()).error, /请先确认或取消当前编辑/);
    assert.equal(await proDraft.inputValue(), 'Unconfirmed Pro note');
    await proDraft.press('Escape');
    await standardPage.bringToFront();
    await dismissUpdate(standardPage);
    const draft = standardPage.locator('[data-telemetry-id="markers.compose"]');
    await draft.click();
    await standardPage.locator('.studio-agent-input[data-pending]').waitFor();
    await draft.fill('Unconfirmed Standard note');
    await (await openUpdate(page)).click();
    await f.until(async () => {
      const status = await (await fetch(b.url + b.api + '/software-update/status')).json();
      return status.phase === 'error' && status.error?.includes('请先确认或取消当前编辑');
    }, 'the Standard draft postpones an update started in Pro');
    assert.equal(await draft.inputValue(), 'Unconfirmed Standard note');
    assert.equal((await execute(launcher, ['--version'], f.env)).trim(), `mh ${oldVersion}`);
    await dismissUpdate(standardPage);
    await draft.press('Escape');

    const standardState = await (await fetch(b.url + b.api + '/state')).json();
    const savedNote = { id: 'update-note', label: 'Update note', notes: 'Already saved', timeSpace: 'project', start: times[2] };
    const saved = await fetch(b.url + b.api + '/markers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      operation: 'upsert', markers: [savedNote], expectedRevision: standardState.document.revision, expectedBuildId: standardState.buildId,
    }) });
    assert.equal(saved.status, 200, await saved.clone().text());
    await standardPage.locator('[data-note-id="update-note"] .studio-note-head').click();
    const note = standardPage.locator('[data-note-id="update-note"][data-expanded="true"] textarea');
    assert.equal(await note.inputValue(), savedNote.notes);
    await note.fill('Unconfirmed change to saved note');
    const standardClient = await liveClient(standardPage, b);
    const dirty = await fetch(b.url + b.api + '/studio/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      clientId: standardClient, operation: { type: 'project-transition', phase: 'prepare' },
    }) });
    assert.equal(dirty.status, 409, await dirty.clone().text());
    assert.match((await dirty.json()).error, /请先确认或取消当前编辑/);
    assert.equal(await note.inputValue(), 'Unconfirmed change to saved note');
    await note.fill(savedNote.notes);
    const zoom = standardPage.getByRole('slider', { name: '监视器画面缩放' });
    await zoom.press('End');
    assert.equal(await zoom.getAttribute('aria-valuenow'), '250');
    assert.equal(await note.inputValue(), savedNote.notes);
    await (await openUpdate(standardPage)).click();
    for (let i = 0; i < pages.length; i++) {
      await pages[i].waitForFunction(version => document.querySelector('meta[name="mh-version"]')?.getAttribute('content') === version, newVersion, { timeout: 90000 });
      await pages[i].waitForFunction(time => document.querySelector('main')?.getAttribute('data-preview-current') === 'true' && Number(document.querySelector('main')?.getAttribute('data-preview-time')) === time, times[i]);
    }
    assert.equal(await zoom.getAttribute('aria-valuenow'), '250');
    assert.deepEqual(await readFile(join(a.directory, 'package.json')), packageBefore);
    assert.deepEqual(await readFile(join(a.directory, 'pnpm-lock.yaml')), lockBefore);
    const after = await runInstalled('inspect', '--view', 'full', '--project', a.directory);
    assert.deepEqual(after.document, before.document);
    const reopenedStandard = await runInstalled('inspect', '--view', 'full', '--project', b.directory);
    assert.equal(reopenedStandard.document.timeMarkers[savedNote.id].notes, savedNote.notes);
    await runInstalled('project', 'rename', 'Editable after update', '--project', a.directory);
    const frame = join(report, 'after-update.png'), movie = join(report, 'after-update.mp4'), archive = join(f.root, 'updated.vmg');
    await runInstalled('preview', '--time', '1.25', '--output', frame, '--project', a.directory);
    assert.deepEqual((await readPng(frame)).data, (await readPng(beforeFrame)).data, 'the update preserves actual rendered pixels');
    await runInstalled('render', movie, '--owner', 'bridge-davinci:update-qa', '--json', '{"duration":0.2}', '--project', a.directory);
    assert.equal((await readFile(movie)).subarray(4, 8).toString(), 'ftyp');
    await runInstalled('pack', archive, '--project', a.directory);
    const unpacked = join(f.root, 'reopened'); await runInstalled('unpack', archive, unpacked);
    assert.equal((await runInstalled('inspect', '--view', 'full', '--project', unpacked)).document.title, 'Editable after update');
    const reopenedFrame = join(report, 'after-package-reopen.png');
    await runInstalled('preview', '--time', '1.25', '--output', reopenedFrame, '--project', unpacked);
    assert.deepEqual((await readPng(reopenedFrame)).data, (await readPng(frame)).data, 'package reopening preserves actual rendered pixels');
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
