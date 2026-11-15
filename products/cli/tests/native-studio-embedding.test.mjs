import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { nativeFixture } from './native-harness.mjs';
import { selectGlobal } from './native-verification-ui.mjs';

test('embedded React viewers register with the real host and survive shared-session remounts', { timeout: 120000 }, async t => {
  const fixture = await nativeFixture(t, 'studio-embedding');
  const project = await fixture.project('motion', `import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Poster=defineComponent({id:'poster',parameters:{caption:field.text({label:'Caption',default:'Native host'})},component:({caption})=><div style={{width:'100%',height:'100%',background:'#213547',color:'white',display:'grid',placeItems:'center'}}>{caption}</div>});
export default defineComposition({id:'http-embedding',component:Poster,width:320,height:180,duration:2,fps:30});`);
  const original = await (await fetch(project.url)).text();
  const importMap = JSON.parse(original.match(/<script type="importmap">(.*?)<\/script>/s)[1]);
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/studio-http-embedding.tsx', import.meta.url))],
    bundle: true, format: 'esm', jsx: 'automatic', write: false, outdir: fixture.root,
    external: Object.keys(importMap.imports), loader: { '.png': 'dataurl', '.jpg': 'dataurl' },
    define: { __MH_PERF__: 'false', 'process.env.NODE_ENV': '"production"',
      __HTTP_STUDIO_CONFIG__: JSON.stringify({ id: project.sessionId, apiUrl: project.url + project.api, buildBaseUrl: project.url }) },
  });
  const js = result.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = result.outputFiles.find(file => file.path.endsWith('.css')).text;
  const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1940, height: 760 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Serve only the test's product shell through routing. All host operations,
  // registrations, controls, builds and originals use the real daemon HTTP API.
  await page.route('**/embedding-proof.js', route => route.fulfill({ contentType: 'text/javascript', body: js }));
  await page.route('**/embedding-proof.css', route => route.fulfill({ contentType: 'text/css', body: css }));
  await page.route(url => url.href === project.url + '/embedded-proof', route => route.fulfill({
    contentType: 'text/html', body: `<!doctype html><html><head><script type="importmap">${JSON.stringify(importMap)}</script><link rel="stylesheet" href="/embedding-proof.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/embedding-proof.js"></script></body></html>`,
  }));
  const sessions = async () => (await (await fetch(project.url + project.api + '/studio/sessions')).json()).sessions;
  const seek = async (clientId, time) => {
    const response = await fetch(project.url + project.api + '/studio/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, operation: { type: 'playback', operation: { type: 'seek', time } } }) });
    assert.equal(response.status, 200, await response.clone().text());
  };
  await page.goto(project.url + '/embedded-proof');
  await page.waitForFunction(() => window.httpStudioProof?.read().first?.preview.displayed && window.httpStudioProof.read().second?.preview.displayed);
  const ids = await page.evaluate(() => window.httpStudioProof.read().created);
  assert.equal(ids.length, 2);
  await fixture.until(async () => { const values = await sessions(); return ids.every(id => values.some(view => view.clientId === id)); }, 'both React viewers registered');
  await seek(ids[0], 0.5);
  assert.equal(await page.evaluate(() => window.httpStudioProof.read().first.playback.time), 0.5);
  assert.equal(await page.evaluate(() => window.httpStudioProof.read().second.playback.time), 0);

  await page.evaluate(() => window.httpStudioProof.firstVisible(false));
  await fixture.until(async () => !(await sessions()).some(view => view.clientId === ids[0]), 'first viewer released');
  await seek(ids[1], 1);
  assert.equal(await page.evaluate(() => window.httpStudioProof.read().connection), 'connected');
  await page.evaluate(() => window.httpStudioProof.firstVisible(true));
  await page.waitForFunction(() => window.httpStudioProof.read().first?.preview.displayed);
  const remountedId = await page.evaluate(() => window.httpStudioProof.read().created.at(-1));
  assert.notEqual(remountedId, ids[0]);
  await fixture.until(async () => (await sessions()).some(view => view.clientId === remountedId), 'remounted viewer registered');
  await seek(remountedId, 1.5);
  assert.equal(await page.evaluate(() => window.httpStudioProof.read().first.playback.time), 1.5);
  assert.equal(await page.evaluate(() => window.httpStudioProof.read().second.playback.time), 1);
  const state = await (await fetch(project.url + project.api + '/state')).json();
  await selectGlobal(page, page.locator('[data-http-view="first"]'));
  const field = page.locator('[data-http-view="first"]').getByTestId(`field-${state.document.rootInstanceId}-caption`).locator('input,textarea').first();
  await field.fill('Shared saved edit'); await field.press('Enter');
  await fixture.until(async () => { const value = await (await fetch(project.url + project.api + '/state')).json(); return value.document.instances[value.document.rootInstanceId].values.caption === 'Shared saved edit'; }, 'edit saved by real host');
  await page.locator('[data-http-view="second"]').frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"]').getByText('Shared saved edit').waitFor();
  assert.deepEqual(errors, []);
});
