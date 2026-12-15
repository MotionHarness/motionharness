import { findBrowserExecutable } from './browser-executable.mjs';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] ?? resolve(root, '.tmp/mh-studio-embedding-proof'));
await mkdir(output, { recursive: true });
await build({ entryPoints: [resolve(root, 'packages/studio/tests/fixtures/embedding.tsx')], bundle: true, format: 'esm', jsx: 'automatic', outfile: resolve(output, 'proof.js'),
  loader: { '.png': 'dataurl', '.jpg': 'dataurl' }, define: { 'process.env.NODE_ENV': JSON.stringify(process.argv.includes('--development') ? 'development' : 'production'), __MH_PERF__: 'false' } });
const server = createServer(async (request, response) => {
  if (request.url === '/proof.js' || request.url === '/proof.css') {
    response.setHeader('Content-Type', request.url.endsWith('.css') ? 'text/css' : 'text/javascript');
    response.end(await readFile(resolve(output, request.url.slice(1)))); return;
  }
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><html><head><link rel="stylesheet" href="/proof.css"></head><body style="margin:0;background:#404552"><div id="root"></div><script type="module" src="/proof.js"></script></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const report = { status: 'running', checks: [], errors: [] };
let browser, page;
try {
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  page = await browser.newPage({ viewport: { width: 1400, height: 840 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.embeddingProof?.read().context?.preview.displayed);
  assert.equal(await page.locator('meta[name^="mh-"]').count(), 0);
  const editor = await page.locator('[data-proof-editor]').boundingBox();
  const studio = await page.locator('[data-studio-shell]').boundingBox();
  assert.deepEqual(studio, editor, 'Studio must fill its container instead of the browser viewport');
  const chat = page.locator('[data-proof-chat]');
  assert.equal(await chat.evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(238, 238, 238)');
  report.checks.push('Studio embeds next to Agent UI without page metadata or viewport layout ownership');

  const timeline = page.locator('.studio-timeline-panel');
  const bounds = await timeline.boundingBox();
  const x = bounds.x + bounds.width / 2;
  for (const offset of [60, 0]) {
    const current = await timeline.boundingBox();
    const divider = timeline.locator('.studio-divider-y');
    await divider.hover();
    await divider.evaluate(node => node.addEventListener('gotpointercapture', event => {
      node.releasePointerCapture(event.pointerId);
    }, { once: true }));
    await page.mouse.down();
    await page.mouse.move(x, (current.y + bounds.y - offset) / 2);
    await page.mouse.move(x, bounds.y - offset, { steps: 5 });
    await page.waitForFunction(top => Math.abs(document.querySelector('.studio-timeline-panel').getBoundingClientRect().top - top) < 1, bounds.y - offset);
    await page.mouse.up();
    assert(Math.abs((await timeline.boundingBox()).height - (bounds.height + offset)) < 1, 'dragging the timeline top edge resizes the panel');
  }
  report.checks.push('dragging the timeline top edge expands and shrinks the panel');

  const heightDivider = timeline.locator('.studio-divider-y');
  await heightDivider.click();
  assert.equal(await heightDivider.evaluate(node => getComputedStyle(node, '::before').opacity), '1');
  await page.waitForFunction(() => {
    const divider = document.querySelector('.studio-divider-y');
    return divider.matches(':hover:focus') && getComputedStyle(divider, '::before').opacity === '0';
  }, undefined, { timeout: 5000 });
  await page.mouse.move(x, bounds.y - 30);
  await heightDivider.hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.studio-divider-y'), '::before').opacity === '1');
  report.checks.push('the divider highlight fades under a stationary pointer and returns on re-entry');

  const host = page.locator('[data-proof-editor]');
  const heading = page.locator('.studio-timeline-label-resizer');
  await host.evaluate(node => { node.style.width = '800px'; });
  await page.locator('[data-studio-shell][data-compact="true"]').waitFor();
  const column = await heading.boundingBox();
  const edge = column.x + column.width, middle = column.y + column.height / 2;
  await page.mouse.move(edge, middle);
  await page.mouse.down();
  await page.mouse.move(edge - 40, middle);
  await page.mouse.up();
  assert.equal((await heading.boundingBox()).width, column.width - 40, 'the compact layer column can be dragged at its visible edge');
  await heading.getByRole('separator').dblclick();
  assert.equal((await heading.boundingBox()).width, column.width);
  await host.evaluate((node, width) => { node.style.width = `${width}px`; }, editor.width);
  await page.locator('[data-studio-shell][data-compact="false"]').waitFor();
  report.checks.push('the compact layer column resizes and resets');

  await page.evaluate(() => window.embeddingProof.seek(0.8));
  await page.waitForFunction(() => window.embeddingProof.read().context.preview.displayed.time === 0.8);
  const scene = page.locator('[data-mh-preview-buffer="visible"] [data-proof-scene]');
  const before = await scene.screenshot();
  await page.evaluate(() => window.embeddingProof.seek(0.2));
  await page.waitForFunction(() => window.embeddingProof.read().context.preview.displayed.time === 0.2);
  await page.evaluate(() => window.embeddingProof.seek(0.8));
  await page.waitForFunction(() => window.embeddingProof.read().context.preview.displayed.time === 0.8);
  assert.deepEqual(await scene.screenshot(), before);
  report.checks.push('complete-frame receipts and repeat/reverse seeking retain identical pixels');

  await page.evaluate(() => window.embeddingProof.selectRoot());
  const beforeKeys = await page.evaluate(() => window.embeddingProof.read().calls.length);
  await page.getByLabel('Agent message').fill('Independent chat');
  await page.getByLabel('Agent message').press('Control+z');
  await page.locator('[data-proof-chat-action]').focus();
  await page.keyboard.press('Backspace');
  assert(!(await page.evaluate(index => window.embeddingProof.read().calls.slice(index), beforeKeys)).some(path => path === 'undo' || path === 'batch'));
  report.checks.push('chat keyboard input does not trigger Studio document shortcuts');

  await page.evaluate(() => window.embeddingProof.edit('Agent changed caption'));
  await scene.getByText('Agent changed caption').waitFor();
  const instance = await page.evaluate(() => window.embeddingProof.read().state.document.rootInstanceId);
  await page.locator('[data-telemetry-id="dock.global"]').click();
  const caption = page.getByTestId(`field-${instance}-caption`).locator('textarea,input').first();
  await caption.fill('User changed caption'); await caption.press('Enter');
  await page.waitForFunction(() => { const s = window.embeddingProof.read().state; return s.document.instances[s.document.rootInstanceId].values.caption === 'User changed caption'; });
  await page.evaluate(() => window.embeddingProof.update());
  await page.waitForFunction(() => window.embeddingProof.read().context.preview.displayed.buildId === 'proof-2');
  await scene.getByText('User changed caption').waitFor();
  assert.equal(await scene.evaluate(element => getComputedStyle(element).color), 'rgb(122, 226, 223)');
  report.checks.push('Agent and UI edits share versioned state; a build replacement preserves the latest user value');

  await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
  await page.locator('[data-project-menu-group="new"]').press('ArrowRight');
  await page.locator('[data-telemetry-id="project.create"]').click();
  await page.waitForFunction(() => window.embeddingProof.read().actions.includes('create'));
  assert(!(await page.evaluate(() => window.embeddingProof.read().calls)).includes('project/launch'));
  report.checks.push('project navigation is delegated to the product instead of opening a local path dialog');

  await page.evaluate(() => window.embeddingProof.offline(true));
  await page.locator('.studio-reconnect-card').waitFor();
  assert.match(await page.locator('.studio-reconnect-card').textContent(),/Connection interrupted/);
  await page.evaluate(() => window.embeddingProof.offline(false));
  await page.waitForFunction(() => window.embeddingProof.read().connection === 'connected');
  await page.evaluate(() => window.embeddingProof.visible(false));
  await page.waitForFunction(() => !window.embeddingProof.read().context);
  assert.equal(await page.locator('[data-studio-portal]').count(), 0);
  assert.equal(await page.evaluate(() => window.embeddingProof.read().connection), 'connected');
  await page.evaluate(() => window.embeddingProof.visible(true));
  await page.waitForFunction(() => window.embeddingProof.read().context?.preview.displayed);
  report.checks.push('connection failure recovers; unmount releases owned UI/resources and remount reuses the open project');
  await page.screenshot({ path: resolve(output, 'workbench.png') });
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
} catch (error) {
  await page?.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
  report.status = 'failed'; report.errors.push(String(error.stack ?? error)); throw error;
} finally {
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify(report, null, 2));
}
