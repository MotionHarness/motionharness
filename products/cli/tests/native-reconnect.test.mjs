import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

test('stable Studio entry reconnects, reopens a recycled session and survives daemon restart', { timeout: 240000 }, async t => {
  const f = await nativeFixture(t, 'reconnect');
  f.env.MH_SOFTWARE_UPDATE_DIR = join(f.root, 'software-updates');
  const opened = await f.project('Project');
  assert.match(new URL(opened.url).pathname, /^\/projects\/project\/[A-Za-z0-9_-]{22}$/);
  assert.match(new URL(opened.sessionUrl).pathname, /^\/s\/[0-9a-f]{64}$/);
  const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => localStorage.setItem('mh.ui.locale', 'en'));
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let disconnected = false, blockRecovery = false;
  await page.route('**/s/**/api/**', async route => {
    if (disconnected && /\/api\/(?:state(?:\?|$)|studio\/(?:attach|report))/.test(route.request().url())) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Connection interrupted for verification' }) });
    }
    await route.continue();
  });
  await page.route('**/projects/**/open', async route => {
    if (blockRecovery) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Waiting for reconnect' }) });
    await route.continue();
  });
  await page.goto(opened.url + '/');
  await page.waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true');
  const control = async operation => {
    const response = await fetch(opened.url + opened.api + '/studio/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation }) });
    assert.equal(response.status, 200, await response.clone().text());
  };
  await control({ type: 'playback', operation: { type: 'seek', time: 1 } });
  const before = await f.run('inspect', '--view', 'full', '--project', opened.directory);
  const renamed = await fetch(opened.url + opened.api + '/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: 'studio', title: 'Retained project', expectedRevision: before.document.revision, expectedBuildId: before.buildId }) });
  assert.equal(renamed.status, 200, await renamed.clone().text());
  await page.waitForFunction(() => document.querySelector('main')?.getAttribute('data-document-revision') === '1');

  // Successful reads cannot conceal a broken control heartbeat. The editor
  // stays present and exposes a large, usable recovery action.
  disconnected = true; blockRecovery = true;
  const reconnect = page.getByRole('button', { name: 'Reopen project', exact: true });
  await reconnect.waitFor();
  await f.until(async () => await reconnect.isEnabled(), 'manual reconnect becomes available');
  await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
  await page.locator('[data-project-menu-group="project"]').press('ArrowRight');
  assert(await page.getByRole('menuitem', { name: 'Reopen current project', exact: true }).isEnabled());
  await page.keyboard.press('Escape');
  const report = fileURLToPath(new URL('../../../.tmp/project-reconnect/', import.meta.url));
  await mkdir(report, { recursive: true });
  await page.screenshot({ path: join(report, 'disconnected.png') });
  const box = await reconnect.boundingBox(); assert(box && box.width >= 24 && box.height >= 20);
  assert.equal(await page.locator('.studio-reconnect-overlay').count(),0);
  assert.equal((await f.run('status', '--project', opened.directory)).lifecycle.studioRetained, true);
  disconnected = false; blockRecovery = false;
  await Promise.all([page.waitForEvent('load'), reconnect.click()]);
  await page.waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true' && document.querySelector('main')?.getAttribute('data-preview-time') === '1');
  assert.equal((await f.run('open', opened.directory)).sessionId, opened.sessionId);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', opened.directory)).undoHistory.undo, 1);
  assert.equal(new URL(page.url()).pathname, new URL(opened.url).pathname.replace('/project/', '/retained-project/') + '/');

  // Returning to an existing page reconnects immediately without reloading it.
  disconnected = true; blockRecovery = true;
  await reconnect.waitFor();
  let loads = 0; const loaded = () => { loads++; }; page.on('load', loaded);
  disconnected = false; blockRecovery = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => !document.querySelector('[data-monitor-state="error"]'));
  assert.equal(loads, 0); page.off('load', loaded);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', opened.directory)).undoHistory.undo, 1);

  // Preserve both sides of the history cursor, not just a nonempty undo stack.
  const retained = await f.run('inspect', '--view', 'full', '--project', opened.directory);
  const temporaryRename = await fetch(opened.url + opened.api + '/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: 'studio', title: 'Temporary title', expectedRevision: retained.document.revision, expectedBuildId: retained.buildId }) });
  assert.equal(temporaryRename.status, 200, await temporaryRename.clone().text());
  await f.run('history', 'undo', '--project', opened.directory);
  assert.deepEqual((await f.run('inspect', '--view', 'full', '--project', opened.directory)).undoHistory, { undo: 1, redo: 1 });

  // Both open tabs must converge on one replacement, with the old API fenced.
  const second = await context.newPage();
  await second.goto(opened.url + '/');
  await second.waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true');
  blockRecovery = true;
  await second.route('**/projects/**/open', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Waiting for reconnect' }) }));
  await f.run('close', opened.directory);
  await reconnect.waitFor();
  assert.equal((await f.run('daemon', 'status')).historyCache.projects, 1);
  // Opening incomplete saved work now intentionally succeeds in the recovery
  // UI (covered by native-config-recovery). Reconnect tests keep the source snapshot intact
  // so restoring its cached undo/redo cursor has an unchanged-input contract.
  const [firstOpen, secondOpen] = await Promise.all([fetch(opened.url + '/open', { method: 'POST' }), fetch(opened.url + '/open', { method: 'POST' })]);
  const firstSession = await firstOpen.json(), secondSession = await secondOpen.json();
  assert.equal(firstSession.sessionId, secondSession.sessionId);
  assert.notEqual(firstSession.sessionId, opened.sessionId);
  assert.equal(firstSession.url, opened.url.replace('/project/', '/retained-project/'));
  const staleWrite = await fetch(opened.url + opened.api + '/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Must never be replayed', expectedRevision: 1, expectedBuildId: before.buildId }) });
  assert.equal(staleWrite.status, 410);
  blockRecovery = false;
  await second.unroute('**/projects/**/open');
  await f.until(async () => await reconnect.isEnabled(), 'reopen after session replacement');
  await Promise.all([page.waitForEvent('load'), reconnect.click()]);
  await page.waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true' && document.querySelector('main')?.getAttribute('data-preview-time') === '1');
  await second.waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true');
  assert.equal((await f.run('inspect', '--view', 'full', '--project', opened.directory)).document.title, 'Retained project');
  assert.deepEqual((await f.run('inspect', '--view', 'full', '--project', opened.directory)).undoHistory, { undo: 1, redo: 1 });
  await f.run('history', 'redo', '--project', opened.directory);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', opened.directory)).document.title, 'Temporary title');
  await f.run('history', 'undo', '--project', opened.directory);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', opened.directory)).document.title, 'Retained project');
  assert.equal((await f.run('daemon', 'status')).sessions.length, 1);
  await page.screenshot({ path: join(report, 'reconnected.png') });

  // Kill only this fixture's owned background Chrome. The visible editor
  // automatically replaces the whole session and keeps its undo/redo cursor.
  const profiles = (await readdir(firstSession.scratch)).filter(name => name.startsWith('chrome-'));
  assert.equal(profiles.length, 1);
  const port = (await readFile(join(firstSession.scratch, profiles[0], 'DevToolsActivePort'), 'utf8')).split('\n')[0];
  const background = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const cdp = await background.newBrowserCDPSession();
  const automaticallyReloaded = page.waitForEvent('load');
  await cdp.send('Browser.close').catch(error => assert.match(error.message, /closed/i));
  await automaticallyReloaded;
  await page.waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true' && document.querySelector('main')?.getAttribute('data-preview-time') === '1');
  const recoveredChrome = await f.run('open', opened.directory);
  assert.notEqual(recoveredChrome.sessionId, firstSession.sessionId);
  assert.deepEqual((await f.run('inspect', '--view', 'full', '--project', opened.directory)).undoHistory, { undo: 1, redo: 1 });
  await second.close(); await page.close();

  // Reloading the bookmarked entry after a daemon restart still resolves its
  // registered directory. The HTTP listener keeps its previous origin.
  await f.run('daemon', 'stop');
  const restarted = await f.run('open', opened.directory);
  assert.equal(restarted.url, opened.url.replace('/project/', '/retained-project/'));
  assert.equal(new URL(restarted.sessionUrl).origin, new URL(opened.sessionUrl).origin);
  assert.deepEqual((await f.run('inspect', '--view', 'full', '--project', opened.directory)).undoHistory, { undo: 0, redo: 0 }, 'undo history is memory-only and ends with the daemon');
  await f.run('close', opened.directory);
  const fallback = await fetch(opened.url + '/'); assert.equal(fallback.status, 200); assert.match(await fallback.text(), /重新打开工程/);
  const moved = opened.directory + '-moved';
  await rename(opened.directory, moved);
  const recoveryPage = await context.newPage();
  await recoveryPage.emulateMedia({colorScheme:'light'});
  await recoveryPage.setViewportSize({width:375,height:740});
  const retainedEntry = recoveryPage.waitForResponse(response => response.url().endsWith('/page') && response.request().method() === 'POST' && response.ok());
  await recoveryPage.goto(opened.url + '/');
  await retainedEntry;
  await recoveryPage.getByRole('button', { name: 'Reopen project', exact: true }).waitFor();
  assert.equal((await f.run('daemon', 'status')).sessions.length, 0, 'the fallback retains the host without a project session');
  assert(await recoveryPage.evaluate(()=>getComputedStyle(document.body).colorScheme==='dark'&&document.documentElement.scrollWidth<=innerWidth));
  await recoveryPage.screenshot({ path: join(report, 'missing-project.png') });
  await rename(moved, opened.directory);
  await Promise.all([recoveryPage.waitForEvent('load'), recoveryPage.getByRole('button', { name: 'Reopen project', exact: true }).click()]);
  await recoveryPage.waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true');
  const current = await f.run('open', opened.directory), latest = await f.run('inspect', '--view', 'full', '--project', opened.directory);
  const chineseName = await fetch(current.url + current.api + '/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: 'studio', title: '新品发布 / 第一版', expectedRevision: latest.document.revision, expectedBuildId: latest.buildId }) });
  assert.equal(chineseName.status, 200, await chineseName.clone().text());
  await recoveryPage.waitForFunction(() => decodeURIComponent(location.pathname).startsWith('/projects/新品发布-第一版/'));
  assert.equal((await fetch(opened.url + '/')).status, 200, 'the old readable address remains valid after rename');
  const readable = await f.run('open', opened.directory);
  assert(readable.url.includes('/projects/新品发布-第一版/'));
  assert.equal(new URL(readable.url).pathname.split('/').at(-1), new URL(opened.url).pathname.split('/').at(-1));
  assert.equal((await fetch(readable.url + readable.api + '/state')).status, 200);
  await recoveryPage.reload();
  await recoveryPage.waitForFunction(() => document.querySelector('main')?.getAttribute('data-preview-current') === 'true');
  assert.deepEqual(errors, []);
});
