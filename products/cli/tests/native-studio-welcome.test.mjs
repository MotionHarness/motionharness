import assert from 'node:assert/strict';
import {access,mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const withQuery=(session,query)=>`${session.url.replace(/\/$/,'')}/?${query}`;
const welcome=page=>page.locator('.studio-welcome-dialog');

test('Studio offers one welcome across projects, browsers and daemon restarts',{timeout:180000},async t=>{
 const fixture=await nativeFixture(t,'studio-welcome',{firstUse:true});
 const record=join(fixture.env.MH_SETTINGS_DIR,'studio-welcome.json');
 const standardDirectory=join(fixture.root,'standard');
 await fixture.run('new',standardDirectory);
 const standard=await fixture.run('open',standardDirectory);
 const pro=await fixture.project('pro');
 const theme=await fetch(pro.sessionUrl+'/api/studio/preferences',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme:'light'}),
 });
 assert.equal(theme.status,200,await theme.text());
 const documentBefore=await readFile(join(standardDirectory,'document.json'),'utf8');

 const previewPage=await fetch(withQuery(standard,'telemetry=preview'));
 assert.equal(previewPage.status,200);
 assert.doesNotMatch(await previewPage.text(),/mh-studio-welcome/);
 const preview=await fixture.run('preview','--time','.2','--output',join(fixture.root,'preview.png'),'--project',standardDirectory);
 assert.equal(preview.displayed,true);
 await assert.rejects(access(record),{code:'ENOENT'});

 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
 t.after(()=>browser.close());
 const errors=[];
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:800}});
 const proPage=await browser.newPage({locale:'en-US',viewport:{width:390,height:700}});
 for(const tab of [page,proPage])tab.on('pageerror',error=>errors.push(error.message));
 await page.goto(withQuery(standard,'lang=zh-CN'));
 await proPage.goto(withQuery(pro,'lang=en'));
 await welcome(page).getByRole('heading',{name:'用标记向 Agent 说明修改需求'}).waitFor();
 await welcome(page).getByText('请读取标记',{exact:true}).waitFor();
 await welcome(page).getByText('更多使用技巧请关注 @帧驭MotionHarness',{exact:true}).waitFor();
 await welcome(proPage).getByRole('heading',{name:'Show your Agent what to change'}).waitFor();
 await welcome(proPage).getByRole('button',{name:'Copy prompt',exact:true}).waitFor();
 await welcome(proPage).getByRole('button',{name:'Got it',exact:true}).waitFor();
 await assert.rejects(access(record),{code:'ENOENT'});

 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){
  const directory=process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR;
  await mkdir(directory,{recursive:true});
  await welcome(page).screenshot({path:join(directory,'welcome-zh.png'),animations:'disabled'});
  await proPage.screenshot({path:join(directory,'welcome-en-light-narrow.png'),animations:'disabled'});
 }

 // Keep the test off the system clipboard while checking what the button writes.
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
  writeText:async value=>{window.copiedWelcomePrompt=value;},
 }}));
 await welcome(page).getByRole('button',{name:'复制提示词',exact:true}).click();
 await welcome(page).getByRole('button',{name:'已复制',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.copiedWelcomePrompt),'请读取标记');
 await assert.rejects(access(record),{code:'ENOENT'},'copying does not confirm the welcome');

 await proPage.route('**/api/studio/welcome/acknowledge',route=>route.fulfill({status:409,json:{error:'Settings unavailable'}}),{times:1});
 await welcome(proPage).getByRole('button',{name:'Got it',exact:true}).click();
 await welcome(proPage).getByRole('alert').waitFor();
 await proPage.keyboard.press('Escape');
 await welcome(proPage).waitFor({state:'detached'});
 await assert.rejects(access(record),{code:'ENOENT'});
 await welcome(page).getByRole('button',{name:'知道了',exact:true}).click();
 await welcome(page).waitFor({state:'detached'});
 assert.equal(JSON.parse(await readFile(record,'utf8')).acknowledged,true);
 assert.equal(await readFile(join(standardDirectory,'document.json'),'utf8'),documentBefore);

 await page.reload();
 await page.locator('main[data-preview-current="true"]').waitFor();
 assert.equal(await welcome(page).count(),0);
 const compose=page.locator('[data-telemetry-id="markers.compose"]');
 await compose.fill('Please shorten this pause');
 await compose.press('Enter');
 await fixture.until(async()=>{
  const result=await fixture.run('marker','list','--project',standardDirectory);
  return JSON.stringify(result).includes('Please shorten this pause');
 },'an Agent can read the marker made after dismissing the welcome');

 await proPage.reload();
 await proPage.locator('main[data-preview-current="true"]').waitFor();
 assert.equal(await welcome(proPage).count(),0);
 await page.close();await proPage.close();
 await fixture.run('daemon','stop');
 fixture.env.MH_DAEMON_DIR=join(fixture.root,'new-daemon');
 const reopened=await fixture.run('open',pro.directory);
 const fresh=await browser.newPage({locale:'en-US'});
 fresh.on('pageerror',error=>errors.push(error.message));
 await fresh.goto(reopened.url);
 await fresh.locator('main[data-preview-current="true"]').waitFor();
 assert.equal(await welcome(fresh).count(),0);
 assert.deepEqual(errors,[]);
});
