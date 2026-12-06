import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {inspectCompositionPackage} from '../../../packages/project-format/dist/index.js';
import {standardAudioEntries} from '../../../packages/studio/dist/standard/audio-keys.js';
import {nativeFixture} from './native-harness.mjs';

async function exportFromPage(page, destination, requests) {
  await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
  await page.locator('[data-project-menu-group="project"]').press('ArrowRight');
  const download = page.waitForEvent('download', {timeout:15000});
  await page.locator('[data-telemetry-id="project.export-editable"]').click();
  let result;
  try { result = await download; }
  catch (error) {
    throw new Error(`GUI export did not download; layout POSTs=${requests.count}; page=${(await page.locator('body').innerText()).slice(-1800)}`, {cause:error});
  }
  await result.saveAs(destination);
  return inspectCompositionPackage(await readFile(destination));
}

async function pageWithFailingLayout(t, session, requests) {
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  await page.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}));
  // Install before the first document request so even startup writes are seen.
  await page.route('**/api/studio/audio-layout',async route=>{
    requests.count++;
    await route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:'Layout storage unavailable'})});
  });
  await page.goto(session.url);
  await page.locator('main[data-preview-current="true"]').waitFor();
  return page;
}

function tone() {
  const wave=Buffer.alloc(44+96000);
  wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);
  wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(48000,24);wave.writeUInt32LE(96000,28);
  wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(96000,40);
  for(let offset=44;offset<wave.length;offset+=2)wave.writeInt16LE(8192,offset);
  return wave;
}

async function state(session) {
  const response=await fetch(`${session.sessionUrl}/api/state`);
  assert(response.ok);
  return response.json();
}

test('empty Standard audio exports without requiring a layout save', {timeout:90000},async t=>{
  const f=await nativeFixture(t,'empty-audio-layout-export'),directory=join(f.root,'project');
  await f.run('new',directory);
  const session=await f.run('open',directory);
  assert.deepEqual((await state(session)).document.audio,[]);
  const requests={count:0},page=await pageWithFailingLayout(t,session,requests);
  const packed=await exportFromPage(page,join(f.root,'empty.vmg'),requests);
  assert.equal(packed.manifest.projectType,'standard');
  assert.equal(requests.count,0,'an empty audio timeline has no row preference to save');
});

test('unchanged saved Standard rows export without rewriting the sidecar', {timeout:90000},async t=>{
  const f=await nativeFixture(t,'unchanged-audio-layout-export'),directory=join(f.root,'project');
  await f.run('new',directory);await mkdir(join(directory,'assets'));
  await writeFile(join(directory,'assets/tone.wav'),tone());
  const config=JSON.parse(await readFile(join(directory,'mh.json'),'utf8'));
  config.duration=4;
  config.audio=[{src:'assets/tone.wav',start:0,duration:.5},{src:'assets/tone.wav',start:0,duration:.5}];
  await writeFile(join(directory,'mh.json'),JSON.stringify(config));
  const session=await f.run('open',directory);
  const expected={version:2,clips:standardAudioEntries(config.audio).map((entry,index)=>({key:entry.key,row:1-index,source:entry.source}))};
  const saved=await fetch(`${session.sessionUrl}/api/studio/audio-layout`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(expected)});
  assert(saved.ok,JSON.stringify(await saved.json()));
  assert.deepEqual((await state(session)).audioLayout,expected);
  const requests={count:0},page=await pageWithFailingLayout(t,session,requests);
  const toggle=page.locator('.studio-timeline-toggle');
  if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
  await page.locator('[data-audio-clip="1"]').waitFor();
  await f.until(async()=>await page.locator('[data-audio-clip="0"]').getAttribute('data-lane')==='1'
    && await page.locator('[data-audio-clip="1"]').getAttribute('data-lane')==='0','saved rows displayed');
  const packed=await exportFromPage(page,join(f.root,'unchanged.vmg'),requests);
  assert.deepEqual(packed.manifest.editor?.audioLayout,expected);
  assert.equal(requests.count,0,'already saved rows must not be rewritten without a local edit');
});
