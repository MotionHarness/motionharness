import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { nativeFixture, openBrowserPage, selectExportFormat, sessionApi } from './native-harness.mjs';

test('Standard keeps new panels and state through delayed replies, and export can continue in the background', { timeout: 120000 }, async t => {
  const fixture = await nativeFixture(t, 'standard-ui');
  const project = join(fixture.root, 'standard');
  const created = await fixture.run('new', project);
  assert.equal(created.projectType, 'standard');
  const session = await fixture.run('open', project);
  const { page, errors } = await openBrowserPage(t, {
    viewport: { width: 1360, height: 900 },
    locale: 'zh-CN',
    initScript: () => { window.showSaveFilePicker = undefined; },
    url: session.url,
  });
  await page.waitForSelector('main[data-preview-current="true"]');
  const api = sessionApi(session);
  await fixture.until(async () => (await api.get('/studio/sessions')).sessions.some(session => session.state?.playback), 'Studio report');
  const navigate = operation => api.post('/studio/control', { operation });
  const positioned=await navigate({type:'playback',operation:{type:'seek',time:1.25}});
  assert.equal(positioned.state.playback.time,1.25);
  const stepped=await navigate({type:'timeline',operation:{type:'step',direction:1}});
  assert(Math.abs(stepped.state.playback.time-1.2666666666666666)<1e-8);
  let release, captured;
  const held = new Promise(resolve => { release = resolve; });
  const arrived = new Promise(resolve => { captured = resolve; });
  let delayed = false;
  await page.route('**/api/state*', async route => {
    if (delayed) return route.continue();
    delayed = true;
    const response = await route.fetch();
    captured(); await held;
    await route.fulfill({ response });
  });
  await arrived;
  const projectMenu = async item => {
    const menu = page.locator('[data-slot="dropdown-menu-content"]');
    await menu.waitFor({state:'detached'});
    await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
    await page.locator(`[data-telemetry-id="${item}"]`).click();
    await menu.waitFor({state:'detached'});
  };
  await page.locator('[data-telemetry-id="topbar.rename"]').click();
  await page.getByLabel('工程名称', {exact:true}).fill('Renamed Standard');
  await page.keyboard.press('Enter');
  await page.locator('.studio-project-title', {hasText:'Renamed Standard'}).waitFor();
  await projectMenu('project.history');
  release();
  await page.getByLabel('Checkpoint label', {exact:true}).fill('UI milestone');
  await page.getByRole('button', { name: '创建 Checkpoint', exact: true }).click();
  await page.getByText('UI milestone', { exact: true }).waitFor();
  assert.equal(await page.locator('.studio-project-title').textContent(), 'Renamed Standard');
  const edge=page.getByRole('separator',{name:'调整设置面板宽度'});await edge.focus();
  for(let i=0;i<20&&await edge.count();i++)await page.keyboard.press('ArrowRight');
  await page.locator('[data-telemetry-id="dock.handle"]').waitFor();
  await page.getByRole('button', { name: '导出视频', exact: true }).click();
  await page.locator('.studio-export-preview-viewport[aria-busy="false"]').waitFor();
  assert.match(await page.getByRole('combobox',{name:'输出格式',exact:true}).innerText(),/^MP4/);
  await page.getByRole('button', { name: '开始导出', exact: true }).click();
  const modal = page.locator('.studio-export-dialog');
  await page.getByRole('button',{name:'取消导出',exact:true}).waitFor();
  await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});
  assert.equal(await page.locator('.studio-standard-ruler').getAttribute('aria-disabled'),'false');
  await page.locator('[data-telemetry-id="export.status"]').click();
  await page.getByRole('button', { name: '取消导出', exact: true }).click();
  await page.getByRole('heading',{name:'导出已取消',exact:true}).waitFor();
  await page.getByTestId('export-dialog-close').click();await modal.waitFor({state:'hidden'});
  assert.equal(await page.locator('.studio-standard-ruler').getAttribute('aria-disabled'),'false');
  await page.getByRole('button', { name: '导出视频', exact: true }).click();
  await page.locator('[data-telemetry-id="studio.export-panel.settings"]').click();
  await selectExportFormat(page,'mov');
  assert.match(await page.getByRole('combobox',{name:'视频背景',exact:true}).innerText(),/保留透明/);
  await page.getByRole('combobox',{name:'视频背景',exact:true}).click();await page.getByRole('option',{name:'不透明',exact:true}).click();
  await selectExportFormat(page,'png');
  await page.getByRole('button', { name: '开始导出', exact: true }).click();
  await page.getByRole('link', { name: '下载导出文件', exact: true }).waitFor();
  const artifact=await page.getByRole('link',{name:'下载导出文件',exact:true}).getAttribute('href');assert.equal((await fetch(new URL(artifact,session.url))).status,200);
  await page.getByTestId('export-dialog-close').click();
  await page.reload();await page.waitForSelector('main[data-preview-current="true"]');
  assert.equal(await modal.count(),0,'Dismissed results must not cover a reopened preview');
  await page.getByRole('button', { name: '导出视频', exact: true }).click();
  await page.locator('[data-telemetry-id="studio.export-panel.result"]').click();
  assert(await page.getByRole('link', { name: '下载导出文件', exact: true }).isVisible());
  assert.deepEqual(errors, []);
});
