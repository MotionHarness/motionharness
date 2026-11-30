import assert from 'node:assert/strict';
import { access, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

test('Studio home supports searching, filtering, sorting, pinning, renaming, removing, and trashing projects', { timeout: 180000 }, async t => {
  const fixture = await nativeFixture(t, 'studio-home-manage');
  const alphaDir = join(fixture.root, 'alpha-standard');
  const betaDir = join(fixture.root, 'beta-standard');
  const proProject = await fixture.project('gamma-pro');
  await fixture.run('new', alphaDir);
  await fixture.run('new', betaDir);
  await mkdir(join(alphaDir, '.git'));
  await fixture.run('open', alphaDir);
  await fixture.run('open', betaDir);

  const home = (await fixture.run('studio', 'home', '--no-browser')).url;
  const homeUrl = new URL(home);
  homeUrl.searchParams.set('lang', 'zh-CN');
  const postApi = async (action, body) => fetch(new URL(`api/${action}`, home), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(home).origin },
    body: JSON.stringify(body),
  });

  // Security guard: deleting an unregistered directory must fail.
  const outsideDir = join(fixture.root, 'outside-dir');
  await mkdir(outsideDir);
  const blockedDelete = await postApi('project/delete', { directory: outsideDir });
  assert.equal(blockedDelete.ok, false);
  await access(outsideDir);

  const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto(homeUrl.href);
  await page.getByRole('heading', { name: '最近工程', exact: true }).waitFor();
  const cards = page.locator('.home-project-tile');
  assert.equal(await cards.count(), 3);

  // Filter by Pro / Standard and clear filters.
  await page.locator('[data-telemetry-id="studio.home.recent.filter.pro"]').click();
  assert.equal(await cards.count(), 1);
  assert.match(await cards.first().innerText(), /gamma-pro/);

  await page.locator('[data-telemetry-id="studio.home.recent.filter.standard"]').click();
  assert.equal(await cards.count(), 2);

  // Search with no match -> empty state -> clear filters.
  const searchInput = page.locator('[data-telemetry-id="studio.home.recent.search"]');
  await searchInput.fill('nonexistent-xyz');
  await page.getByRole('heading', { name: '没有匹配的工程', exact: true }).waitFor();
  await page.locator('[data-telemetry-id="studio.home.recent.clear-filters"]').click();
  assert.equal(await cards.count(), 3);

  // Pin alpha-standard and verify it stays first after reload.
  const alphaCard = cards.filter({ hasText: 'alpha-standard' });
  await alphaCard.locator('[data-telemetry-id="studio.home.recent.menu"]').click();
  await page.getByRole('menuitem', { name: '置顶工程', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '已置顶工程' }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: '最近工程', exact: true }).waitFor();
  assert.match(await cards.first().innerText(), /alpha-standard/);

  // Rename alpha-standard via menu dialog and verify document.json updates on disk.
  await cards.first().locator('[data-telemetry-id="studio.home.recent.menu"]').click();
  await page.getByRole('menuitem', { name: '重命名…', exact: true }).click();
  const renameInput = page.locator('[data-telemetry-id="studio.home.recent.rename-input"]');
  await renameInput.fill('品牌开场动画');
  await page.locator('[data-telemetry-id="studio.home.recent.rename-confirm"]').click();
  await page.getByRole('status').filter({ hasText: '工程名称已更新' }).waitFor();
  assert.match(await cards.first().innerText(), /品牌开场动画/);
  const updatedDoc = JSON.parse(await readFile(join(alphaDir, 'document.json'), 'utf8'));
  assert.equal(updatedDoc.title, '品牌开场动画');

  // Remove beta-standard from recent list (files must remain on disk).
  const betaCard = cards.filter({ hasText: 'beta-standard' });
  await betaCard.locator('[data-telemetry-id="studio.home.recent.menu"]').click();
  await page.getByRole('menuitem', { name: '从最近列表移除', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '已从最近列表移除' }).waitFor();
  assert.equal(await cards.count(), 2);
  await access(join(betaDir, 'mh.json'));

  // Trash alpha-standard (has .git and active session): confirm warnings and verify moved to MH_TRASH_DIR.
  await cards.filter({ hasText: '品牌开场动画' }).locator('[data-telemetry-id="studio.home.recent.menu"]').click();
  await page.getByRole('menuitem', { name: '移至废纸篓…', exact: true }).click();
  await page.getByText('检测到工程目录包含 Git 仓库（.git）', { exact: false }).waitFor();
  await page.getByText('所选工程当前正在打开中', { exact: false }).waitFor();
  await page.locator('[data-telemetry-id="studio.home.recent.delete-confirm"]').click();
  await page.getByRole('status').filter({ hasText: '工程已移至废纸篓' }).waitFor();
  assert.equal(await cards.count(), 1);
  await assert.rejects(access(alphaDir), { code: 'ENOENT' });
  const trashedNames = await readdir(fixture.env.MH_TRASH_DIR);
  assert.ok(trashedNames.some(name => name.startsWith('alpha-standard')));

  // Batch management mode: reopen beta-standard, select both beta and gamma, batch trash them.
  await fixture.run('open', betaDir);
  await page.reload();
  await page.getByRole('heading', { name: '最近工程', exact: true }).waitFor();
  assert.equal(await cards.count(), 2);

  await page.locator('[data-telemetry-id="studio.home.recent.manage-toggle"]').click();
  await page.locator('[data-telemetry-id="studio.home.recent.select-all"]').click();
  await page.getByText('已选 2 项', { exact: true }).waitFor();
  await page.locator('[data-telemetry-id="studio.home.recent.batch-delete"]').click();
  await page.getByRole('heading', { name: '将选中的 2 个工程移至废纸篓？', exact: true }).waitFor();
  await page.locator('[data-telemetry-id="studio.home.recent.delete-confirm"]').click();
  await page.getByRole('status').filter({ hasText: '已将 2 个工程移至废纸篓' }).waitFor();
  await page.getByRole('heading', { name: '这里还没有最近工程', exact: true }).waitFor();
  await assert.rejects(access(betaDir), { code: 'ENOENT' });
  await assert.rejects(access(proProject.directory), { code: 'ENOENT' });

  assert.deepEqual(errors, []);
});
