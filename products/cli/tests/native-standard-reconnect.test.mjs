import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

test('Standard reopens lost sessions, protects unsent notes and reconnects after the daemon returns', {timeout:180000}, async t=>{
  const f=await nativeFixture(t,'standard-reconnect'),project=join(f.root,'project');
  await f.run('new',project);
  await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:4,fps:30}));
  await writeFile(join(project,'src/scene.js'),`export default function({root}){root.style.background='#163044';return {prepareFrame(time){root.textContent=String(time);},dispose(){root.replaceChildren();}};}`);
  const original=await f.run('open',project);
  const state=async opened=>{const response=await fetch(opened.url+opened.api+'/state');assert(response.ok);return response.json();};
  const closeProject=()=>f.until(async()=>{
    try{await f.run('close',project);return true;}
    catch(error){if(/Project is (?:active|busy)/.test(error.message))return false;throw error;}
  },'close after an in-flight heartbeat or screenshot releases its lease');
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:900},locale:'en-US'});
  await page.addInitScript(()=>{
    localStorage.setItem('mh.ui.locale','en');window.documentIdentity=crypto.randomUUID();
    // Shorten only the recovery backoff and outer-page heartbeat in this fixture.
    const timeout=window.setTimeout,interval=window.setInterval;
    window.setTimeout=(callback,delay,...args)=>timeout(callback,[1500,5000,15000].includes(delay)?100:delay,...args);
    window.setInterval=(callback,delay,...args)=>interval(callback,delay===30000?500:delay,...args);
  });
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  let openRequests=0;page.on('request',request=>{if(request.url().endsWith('/open'))openRequests++;});
  const ready=()=>page.waitForSelector('main[data-preview-current="true"]');
  await page.goto(original.url);await ready();
  const time=page.getByLabel('Time (seconds)',{exact:true});await time.fill('1.25');await time.press('Enter');
  await page.waitForSelector('main[data-preview-time="1.25"]');
  const before=await state(original);
  const identity=await page.evaluate(()=>window.documentIdentity);
  const reloaded=page.waitForEvent('load');await closeProject();await reloaded;await ready();
  assert.notEqual(await page.evaluate(()=>window.documentIdentity),identity);
  assert.equal(await page.locator('main').getAttribute('data-preview-time'),'1.25');
  const replacement=await f.run('open',project);assert.notEqual(replacement.sessionId,original.sessionId);
  const stale=await fetch(original.url+original.api+'/rename',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Never replay',expectedRevision:before.document.revision,expectedBuildId:before.buildId})});
  assert.equal(stale.status,410);
  assert.deepEqual((await state(replacement)).document,before.document);

  // An unsent note stays in this document even if a replacement session is ready.
  const note=page.locator('[data-telemetry-id="markers.compose"]');await note.fill('Keep this unsent note');
  const withDraft=await page.evaluate(()=>window.documentIdentity);
  const draftRequests=openRequests;
  await closeProject();
  await page.getByText('Confirm or cancel the current edit before reopening the project.',{exact:true}).waitFor({state:'attached'});
  await f.until(()=>openRequests===draftRequests+3,'automatic recovery remains blocked by the unsent note');
  await f.until(()=>page.getByRole('button',{name:'Reopen project',exact:true}).isEnabled(),'manual retry after the draft guard');
  assert.equal(await page.evaluate(()=>window.documentIdentity),withDraft);assert.equal(await note.inputValue(),'Keep this unsent note');
  await note.press('Escape');
  const manual=page.waitForEvent('load');await page.getByRole('button',{name:'Reopen project',exact:true}).click();await manual;await ready();
  assert.equal(await page.locator('main').getAttribute('data-preview-time'),'1.25');

  // A stopped native process cannot be launched by browser JS. Once explicitly
  // restarted, page heartbeats recover even after all fast retries were used.
  const offlineRequests=openRequests;
  await f.run('daemon','stop');
  await page.getByRole('button',{name:'Reopen project',exact:true}).waitFor();
  await f.until(()=>openRequests===offlineRequests+3,'three bounded attempts while the daemon is offline');
  await page.waitForTimeout(1200);assert.equal(openRequests,offlineRequests+3);
  assert.equal(await page.locator('main[data-preview-error]').count(),0,'Project loss must not be reported as a renderer initialization failure');
  // A disconnected editor still displays its last frame and frame counter.
  const toggle=page.getByRole('button',{name:'Collapse notice'});
  await toggle.click();
  const row=await page.getByRole('button',{name:/How to fix/}).boundingBox();
  const frame=await page.locator('.studio-canvas-gate').boundingBox();
  const counter=await page.locator('.studio-gate-annot[data-at="bl"]').boundingBox();
  const toolbar=await page.locator('.studio-stage-float').boundingBox();
  assert(row&&frame&&counter&&toolbar&&Math.abs(row.x+row.width-(frame.x+frame.width-(counter.x-frame.x)))<2
    &&Math.abs(row.y+row.height/2-counter.y-counter.height/2)<1
    &&counter.x+counter.width<row.x&&row.y+row.height<=toolbar.y,
    'the compact notice shares the frame counter line with a mirrored inset and clears the toolbar');
  const resumed=page.waitForEvent('load');const restarted=await f.run('open',project);await resumed;await ready();
  assert.equal(restarted.url,original.url);assert.equal(await page.locator('main').getAttribute('data-preview-time'),'1.25');
  assert.deepEqual((await state(restarted)).document,before.document);
  assert.deepEqual(errors,[]);
});
