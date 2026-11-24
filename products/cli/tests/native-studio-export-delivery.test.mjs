import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

const settings = { width: 320, height: 180, fps: 10, duration: 1 };
const pro = `import {defineComponent, defineComposition} from '@motionharness/sdk';
const Scene=defineComponent({id:'delivery-scene',parameters:{},component(){return <div style={{width:320,height:180,background:'#246'}}/>;}});
export default defineComposition({id:'delivery',component:Scene,${Object.entries(settings).map(([key,value])=>`${key}:${value}`).join(',')}});`;

async function standard(f) {
  const directory = join(f.root, 'standard');
  await f.run('new', directory);
  const config = join(directory, 'mh.json');
  await writeFile(config, JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), ...settings }));
  await writeFile(join(directory, 'src/scene.js'), `export default ({root})=>{
    root.style.background='#246';return{prepareFrame(){},dispose(){root.replaceChildren()}};
  };`);
  return { directory, ...await f.run('open', directory) };
}

for (const mode of ['Standard', 'Pro']) test(`${mode} Studio downloads after picker failure and keeps an accepted export's destination after a failed read`, { timeout: 150000 }, async t => {
  const f = await nativeFixture(t, `studio-delivery-${mode.toLowerCase()}`);
  const project = mode === 'Standard' ? await standard(f) : await f.project('pro', pro);
  const api = project.url + project.api;
  const current = async () => (await (await fetch(`${api}/state`)).json()).export;
  const artifact = async id => {
    const response = await fetch(`${api}/exports/${id}/artifact`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    return Buffer.from(await response.arrayBuffer());
  };
  const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(), downloadsPath: f.root });
  try {
    const page = await browser.newPage({ locale: 'zh-CN', acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
    await page.addInitScript(() => {
      const probe = window.__mhDeliveryProbe = { calls: 0, denyPicker: true, failAfterStart: false, faults: 0, blockReads: false, acceptedId: null };
      // Use a real browser file handle without automating the OS dialog.
      window.showSaveFilePicker = async ({ suggestedName }) => {
        probe.calls++;
        if (probe.denyPicker) throw new DOMException('Failed to create or truncate file', 'AbortError');
        const directory = await navigator.storage.getDirectory();
        return probe.file = await directory.getFileHandle(suggestedName, { create: true });
      };
      const fetchOriginal = window.fetch;
      let failNextState = false;
      window.fetch = async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (failNextState && path.endsWith('/api/state')) {
          failNextState = false;
          probe.faults++;
          return new Response(JSON.stringify({ error: 'Injected state read failure' }), { status: 503 });
        }
        if (probe.blockReads && probe.acceptedId && (path.endsWith('/api/state') || path.endsWith(`/api/exports/${probe.acceptedId}/state`))) {
          return new Response(JSON.stringify({ error: 'Injected temporary state outage' }), { status: 503 });
        }
        const response = await fetchOriginal(input, init);
        if (probe.failAfterStart && path.endsWith('/api/exports/start') && response.ok) {
          const json = response.json.bind(response);
          response.json = async () => {
            const task = await json();
            probe.acceptedId = task.id;
            failNextState = true;
            return task;
          };
        }
        return response;
      };
    });
    let starts = 0;
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/exports/start')) starts++; });
    await page.goto(project.url);
    await page.locator('[data-telemetry-id="toolbar.export"]').first().click();
    const panel = page.locator('.studio-export-dialog');
    const button = name => panel.getByRole('button', { name, exact: true });
    const start = button('开始导出');
    const choose = button('选择保存位置');
    const noDestination = panel.getByText('未选定保存位置，导出尚未开始。', { exact: false });
    await choose.click();
    await noDestination.waitFor();
    await start.click();
    await page.waitForFunction(() => window.__mhDeliveryProbe.calls === 2);
    await noDestination.waitFor();
    assert.equal(starts, 0);
    assert.equal(await current(), null);

    const saveMethod = panel.getByRole('combobox', { name: '保存方式', exact: true });
    await saveMethod.click();
    await page.getByRole('option', { name: '用浏览器下载', exact: true }).click();
    await start.click();
    const link = panel.getByRole('link', { name: '下载导出文件', exact: true });
    await link.waitFor({ timeout: 60000 });
    const first = await current();
    assert.equal(first.initiator.kind, 'user');
    assert.equal(first.phase, 'completed');
    assert.equal(await page.evaluate(() => window.__mhDeliveryProbe.calls), 2);
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    const output = join(f.root, 'browser.mp4');
    await download.saveAs(output);
    const bytes = await readFile(output);
    assert.equal(bytes.toString('ascii', 4, 8), 'ftyp');
    assert.deepEqual(bytes, await artifact(first.id));

    await button('导出设置').click();
    await saveMethod.click();
    await page.getByRole('option', { name: '保存到指定位置', exact: true }).click();
    await page.evaluate(blockReads => Object.assign(window.__mhDeliveryProbe, { denyPicker: false, failAfterStart: true, blockReads }), mode === 'Standard');
    await choose.click();
    await button('更改位置').waitFor();
    await start.click();
    await page.waitForFunction(() => window.__mhDeliveryProbe.faults === 1);
    const acceptedId = await page.evaluate(() => window.__mhDeliveryProbe.acceptedId);
    assert.notEqual(acceptedId, first.id);
    if (mode === 'Standard') {
      await f.until(async () => {
        const task = await current();
        return task.id === acceptedId && task.phase === 'completed';
      }, 'the accepted job completes before the UI can read its state');
      await f.run('render', join(f.root, 'other.png'), '--project', project.directory);
      assert.equal((await current()).request.format, 'png', 'a real CLI export now owns the latest slot');
      await page.evaluate(() => { window.__mhDeliveryProbe.blockReads = false; });
    }
    await panel.getByRole('heading', { name: '文件已保存', exact: true }).waitFor({ timeout: 60000 });
    const saved = await page.evaluate(async () => Array.from(new Uint8Array(await (await window.__mhDeliveryProbe.file.getFile()).arrayBuffer())));
    assert.deepEqual(Buffer.from(saved), await artifact(acceptedId));
    assert.equal(await page.evaluate(() => window.__mhDeliveryProbe.calls), 3, 'the previously chosen file is reused');
    assert.equal(starts, 2, 'each user export is submitted once');
  } finally { await browser.close(); }
});
