import assert from 'node:assert/strict';
import {access,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const withQuery=(session,query)=>session.url.replace(/\/$/,'')+'/?'+query;
const welcome=page=>page.locator('.studio-quick-start-welcome');
const guide=page=>page.locator('.studio-quick-start[data-stage="workflow"]');
const spotlight=page=>page.locator('.studio-quick-start-spotlight');
const ready=page=>page.locator('main[data-preview-current="true"]').waitFor();

async function visitOverview(page,en=false){
 const intro=welcome(page);
 await intro.getByRole('button',{name:en?'Start the tutorial':'进入新手教程',exact:true}).click();
 await intro.waitFor({state:'detached'});
 const panel=page.locator('.studio-quick-start[data-stage="overview"]');
 const sequence=en?['project','preview','tools','agent','dock','timeline','export']:['project','preview','agent','dock','timeline','export'];
 for(const area of sequence){
  await page.locator('.studio-quick-start[data-stage="overview"][data-step="'+area+'"]').waitFor();
  await page.locator('.studio-quick-start-spotlight[data-area="'+area+'"]').waitFor();
  assert.ok(await panel.getByRole('button',{name:en?'Skip':'跳过',exact:true}).isVisible());
  assert.equal(await guide(page).count(),0);
  if(en)assert.equal(await spotlight(page).evaluate(layer=>layer.getAnimations({subtree:true}).length),0);
  if(area==='preview'){
   await page.waitForFunction(()=>{
    const frame=document.querySelector('.studio-quick-start-outline')?.getBoundingClientRect();
    const board=document.querySelector('.studio-board-shell')?.getBoundingClientRect();
    const dock=document.querySelector('.studio-right-dock')?.getBoundingClientRect();
    const controls=document.querySelector('.studio-stage-float')?.getBoundingClientRect();
    if(!frame||!board||!dock||!controls)return false;
    const right=dock.width?dock.left:board.right;
    return [frame.left-board.left,frame.top-board.top,right-frame.right,board.bottom-frame.bottom].every(gap=>gap>=0&&gap<12)
     &&frame.bottom>=controls.bottom;
   });
  }
  const last=area==='export';
  await panel.getByRole('button',{name:en?(last?'Start walkthrough':'Next'):(last?'开始操作指引':'下一步'),exact:true}).click();
 }
 await spotlight(page).waitFor({state:'detached'});
 assert.equal(await page.locator('[data-slot="dialog-overlay"]').count(),0,'workflow does not dim the editor');
}

async function step(page,{name,heading,target,skip}){
 const card=page.locator('.studio-quick-start[data-stage="workflow"][data-step="'+name+'"]');
 await card.getByRole('heading',{name:heading,exact:true}).waitFor();
 assert.ok(await card.getByRole('button',{name:skip,exact:true}).isVisible());
 await page.waitForFunction(({name,target})=>{
  const panel=document.querySelector('.studio-quick-start[data-step="'+name+'"]');
  const control=document.querySelector('[data-quick-start-anchor="'+target+'"][data-quick-start-highlight]');
  if(!panel||!control)return false;
  const p=panel.getBoundingClientRect(),a=control.getBoundingClientRect();
  return p.width>0&&a.width>0&&p.left>=0&&p.top>=0&&p.right<=innerWidth+1&&p.bottom<=innerHeight+1&&
   (p.right<=a.left||a.right<=p.left||p.bottom<=a.top||a.bottom<=p.top);
 },{name,target});
 return guide(page);
}

test('The guide starts on the first ready project and stays dismissed across projects',{timeout:180000},async t=>{
 const fixture=await nativeFixture(t,'studio-welcome',{firstUse:true});
 const record=join(fixture.env.MH_SETTINGS_DIR,'studio-welcome.json');
 const standardDirectory=join(fixture.root,'first-motion');
 await fixture.run('new',standardDirectory);
 await writeFile(join(standardDirectory,'src','scene.js'),`export default function ({root}) {
  const card = document.createElement('div');
  card.textContent = 'My first motion';
  root.style.cssText += ';background:#181818;display:grid;place-items:center;color:white;font:76px system-ui';
  root.append(card);
  return { prepareFrame(time) { card.style.transform = 'translateY(' + 24 * Math.cos(time * 3) + 'px)'; }, dispose() { card.remove(); } };
 };`);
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
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:800},reducedMotion:'no-preference'});
 const proPage=await browser.newPage({locale:'en-US',viewport:{width:390,height:700},reducedMotion:'reduce'});
 for(const tab of [page,proPage])tab.on('pageerror',error=>errors.push(error.message));
 await page.goto(withQuery(standard,'lang=zh-CN'));
 await proPage.goto(withQuery(pro,'lang=en'));
 await ready(page);
 await ready(proPage);
 await welcome(page).getByRole('heading',{name:'欢迎使用 MotionHarness',exact:true}).waitFor();
 await welcome(proPage).getByRole('heading',{name:'Welcome to MotionHarness',exact:true}).waitFor();
 await welcome(page).locator('.studio-welcome-slogan[data-revealed]').waitFor();
 await welcome(proPage).locator('.studio-welcome-slogan[data-revealed]').waitFor();
 assert.ok(await welcome(page).getByRole('button',{name:'跳过',exact:true}).isVisible());
 assert.match(await page.locator('[data-slot="dialog-overlay"]').evaluate(layer=>getComputedStyle(layer).backgroundColor),/0\.9\)/);
 assert.equal(await spotlight(page).count(),0);
 assert.equal(await proPage.locator('[data-studio-shell]').getAttribute('data-dock-collapsed'),'true');
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){
  const directory=process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR;
  await mkdir(directory,{recursive:true});
  await proPage.screenshot({path:join(directory,'quick-start-welcome-en-narrow.png'),animations:'disabled'});
 }
 await proPage.route('**/api/studio/welcome/acknowledge',route=>route.fulfill({status:409,json:{error:'Settings unavailable'}}),{times:1});
 await welcome(proPage).getByRole('button',{name:'Skip',exact:true}).click();
 await welcome(proPage).waitFor({state:'detached'});
 await assert.rejects(access(record),{code:'ENOENT'});
 await visitOverview(page);
 const zh=await step(page,{name:'play',heading:'预览视频',target:'play',skip:'跳过'});

 // Real controls remain usable, and moving through the prompts does not edit the document.
 const play=page.locator('[data-quick-start-anchor="play"]');
 await play.click();
 await page.locator('[data-quick-start-anchor="play"][data-playing]').waitFor();
 await play.click();
 const next=()=>zh.getByRole('button',{name:'下一步',exact:true}).click();
 await next();
 await step(page,{name:'write',heading:'写下修改',target:'write',skip:'跳过'});
 assert.equal(await page.locator('[data-telemetry-id="markers.compose"]').evaluate(input=>input===document.activeElement),false);
 assert.equal(await page.locator('.studio-agent-pair').getAttribute('data-state'),'rest');
 await next();
 await step(page,{name:'pick',heading:'精确调整',target:'pick',skip:'跳过'});
 const pick=page.locator('[data-quick-start-anchor="pick"]');
 await pick.click();
 await page.locator('[data-quick-start-anchor="pick"][aria-pressed="true"]').waitFor();
 await pick.click();
 await next();
 await step(page,{name:'handoff',heading:'交给 Agent',target:'copy',skip:'跳过'});
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
  writeText:async value=>{window.copiedMarkerPrompt=value;},
 }}));
 await page.getByRole('button',{name:'复制读取提示词',exact:true}).click();
 await page.locator('[data-quick-start-anchor="copy"]').getByText('已复制',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.copiedMarkerPrompt),'请读取工程中的 AI 标记，按评论逐项修改。');
 await assert.rejects(access(record),{code:'ENOENT'},'copying the prompt does not confirm the guide');
 await next();
 await step(page,{name:'export',heading:'收尾',target:'export',skip:'跳过'});

 await zh.getByRole('button',{name:'跳过',exact:true}).click();
 await zh.waitFor({state:'detached'});
 await fixture.until(async()=>{
  try{return JSON.parse(await readFile(record,'utf8')).acknowledged===true;}
  catch(error){if(error.code!=='ENOENT')throw error;return false;}
 },'skip is saved in the local user settings');
 assert.equal(await readFile(join(standardDirectory,'document.json'),'utf8'),documentBefore);

 await page.reload();
 await ready(page);
 assert.equal(await welcome(page).count(),0);
 assert.equal(await guide(page).count(),0);
 const compose=page.locator('[data-telemetry-id="markers.compose"]');
 await compose.fill('Please shorten this pause');
 await compose.press('Enter');
 await fixture.until(async()=>{
  const result=await fixture.run('marker','list','--project',standardDirectory);
  return JSON.stringify(result).includes('Please shorten this pause');
 },'an Agent can read a marker made after skipping');

 await proPage.goto(withQuery(pro,'lang=en'));
 await ready(proPage);
 assert.equal(await welcome(proPage).count(),0);
 const menu=proPage.getByRole('button',{name:'Project menu',exact:true});
 await menu.click();
 await proPage.getByRole('menuitem',{name:'Get started',exact:true}).click();
 await visitOverview(proPage,true);
 const replay=await step(proPage,{name:'play',heading:'Preview the video',target:'play',skip:'Skip'});
 const advance=()=>replay.getByRole('button',{name:'Next',exact:true}).click();
 await advance();
 await step(proPage,{name:'write',heading:'Write a note',target:'write',skip:'Skip'});
 await advance();
 await step(proPage,{name:'pick',heading:'Make precise adjustments',target:'pick',skip:'Skip'});
 assert.equal(await proPage.locator('[data-studio-shell]').getAttribute('data-dock-collapsed'),'true');
 await advance();
 await step(proPage,{name:'handoff',heading:'Send it to your agent',target:'copy',skip:'Skip'});
 assert.equal(await proPage.locator('[data-studio-shell]').getAttribute('data-dock-collapsed'),'false');
 const dockHandle=proPage.locator('[data-quick-start-anchor="notes-handle"]');
 await dockHandle.click();
 await step(proPage,{name:'handoff',heading:'Send it to your agent',target:'notes-handle',skip:'Skip'});
 await dockHandle.click();
 await step(proPage,{name:'handoff',heading:'Send it to your agent',target:'copy',skip:'Skip'});
 await proPage.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}}));
 await proPage.locator('[data-quick-start-anchor="copy"]').click();
 await proPage.getByRole('button',{name:'Copied',exact:true}).waitFor();
 await advance();
 await step(proPage,{name:'export',heading:'Finish up',target:'export',skip:'Skip'});
 await replay.getByRole('button',{name:'Done',exact:true}).click();
 await replay.waitFor({state:'detached'});
 assert.equal(await proPage.locator('[data-quick-start-highlight]').count(),0);
 await proPage.waitForFunction(()=>document.activeElement?.getAttribute('data-telemetry-id')==='topbar.project-menu');

 await page.close();await proPage.close();
 await fixture.run('daemon','stop');
 fixture.env.MH_DAEMON_DIR=join(fixture.root,'new-daemon');
 const reopened=await fixture.run('open',pro.directory);
 const fresh=await browser.newPage({locale:'en-US'});
 fresh.on('pageerror',error=>errors.push(error.message));
 await fresh.goto(reopened.url);
 await ready(fresh);
 assert.equal(await welcome(fresh).count(),0);
 assert.equal(await guide(fresh).count(),0);
 assert.deepEqual(errors,[]);
});
