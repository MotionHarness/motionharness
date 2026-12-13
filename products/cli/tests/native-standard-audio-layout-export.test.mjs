import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {inspectCompositionPackage} from '../../../packages/project-format/dist/index.js';
import {standardAudioEntries} from '../../../packages/studio/dist/standard/audio-keys.js';
import {nativeFixture,openBrowserPage,sessionApi} from './native-harness.mjs';
import {testTone} from './synthetic-media.mjs';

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
  const {page}=await openBrowserPage(t,{
    viewport:{width:1440,height:900},
    locale:'zh-CN',
    initScript:()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}),
  });
  await page.route('**/api/studio/audio-layout',async route=>{
    requests.count++;
    await route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:'Layout storage unavailable'})});
  });
  await page.goto(session.url);
  await page.locator('main[data-preview-current="true"]').waitFor();
  return page;
}

test('empty Standard audio exports without requiring a layout save', {timeout:90000},async t=>{
  const f=await nativeFixture(t,'empty-audio-layout-export');
  const session=await f.standardProject('project');
  assert.deepEqual((await sessionApi(session).state()).document.audio,[]);
  const requests={count:0},page=await pageWithFailingLayout(t,session,requests);
  const packed=await exportFromPage(page,join(f.root,'empty.vmg'),requests);
  assert.equal(packed.manifest.projectType,'standard');
  assert.equal(requests.count,0,'an empty audio timeline has no row preference to save');
});

test('unchanged saved Standard rows export without rewriting the sidecar', {timeout:90000},async t=>{
  const f=await nativeFixture(t,'unchanged-audio-layout-export');
  const audio=[{src:'assets/tone.wav',start:0,duration:.5},{src:'assets/tone.wav',start:0,duration:.5}];
  const session=await f.standardProject('project',{config:{duration:4,audio},files:{'assets/tone.wav':testTone({seconds:1,sample:()=>8192})}});
  const api=sessionApi(session);
  const expected={version:2,clips:standardAudioEntries(audio).map((entry,index)=>({key:entry.key,row:1-index,source:entry.source}))};
  await api.post('/studio/audio-layout',expected);
  assert.deepEqual((await api.state()).audioLayout,expected);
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
