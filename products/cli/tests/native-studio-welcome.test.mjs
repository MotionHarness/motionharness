import assert from 'node:assert/strict';
import {access,readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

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

test('Studio home opens the full isolated tutorial, then returns to the community and remembers completion',{timeout:180000},async t=>{
 const fixture=await nativeFixture(t,'studio-welcome',{firstUse:true});
 fixture.env.MH_HUB_SITE_URL='https://hub.example.test';
 const record=join(fixture.env.MH_SETTINGS_DIR,'studio-welcome.json');
 const empty=await fixture.run('studio','home','--no-browser','--first-install');
 const getState=async home=>await (await fetch(new URL('api/state',home))).json();
 assert.deepEqual((await getState(empty.url)).recent,[]);
 const directory=join(fixture.root,'client-work');
 await fixture.run('new',directory);
 const regular=await fixture.run('open',directory);
 const doc=join(directory,'document.json'), before=await readFile(doc,'utf8');
 const initialEntries=(await getState(empty.url)).recent.map(item=>item.directory);
 assert.deepEqual(initialEntries,[directory]);
 assert.doesNotMatch(await (await fetch(regular.url)).text(),/mh-studio-welcome/);
 await assert.rejects(access(record),{code:'ENOENT'});

 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
 t.after(()=>browser.close());
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:800},reducedMotion:'no-preference'});
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 const templateId='T3mp9AbC', versionId='V4rs7EfG';
 const version={id:versionId,templateId,state:'published',createdAt:1,sourceSha256:'a'.repeat(64),manifestSha256:'b'.repeat(64),
  version:1,title:'固定版本雪景',description:'雪景',license:'MIT',attribution:'作者',projectType:'standard'};
 await page.route('**/api/hub/catalog*',route=>route.fulfill({json:{items:[],nextCursor:null}}));
 await page.route('**/api/hub/template?*',route=>route.fulfill({json:{id:templateId,currentVersionId:versionId,ownerUserId:'creator',
  coverUrl:'https://static.example.org/cover.png',version}}));
 const pinned=await fixture.run('studio','home','--no-browser','--template','https://hub.example.test/templates/t/'+templateId+'/?version='+versionId);
 const pinnedUrl=new URL(pinned.url);pinnedUrl.searchParams.set('lang','zh-CN');
 await page.goto(pinnedUrl.href);
 await ready(page);
 const demo=page.url();
 assert.notEqual(demo,regular.url);
 assert.match(await page.locator('meta[name="mh-studio-tutorial"]').getAttribute('content'),/^demo$/);
 assert.deepEqual((await getState(empty.url)).recent.map(item=>item.directory),initialEntries);
 await welcome(page).getByRole('heading',{name:'欢迎使用 MotionHarness',exact:true}).waitFor();
 await welcome(page).locator('.studio-welcome-slogan[data-revealed]').waitFor();
 assert.match(await page.locator('[data-slot="dialog-overlay"]').evaluate(layer=>getComputedStyle(layer).backgroundColor),/0\.9\)/);
 await visitOverview(page);
 const zh=await step(page,{name:'play',heading:'预览视频',target:'play',skip:'跳过'});
 const play=page.locator('[data-quick-start-anchor="play"]');
 await play.click();
 await page.locator('[data-quick-start-anchor="play"][data-playing]').waitFor();
 await play.click();
 const next=()=>zh.getByRole('button',{name:'下一步',exact:true}).click();
 await next();
 await step(page,{name:'write',heading:'写下修改',target:'write',skip:'跳过'});
 assert.equal(await zh.locator('p').innerText(),'看到不满意的地方，可点击该输入框，使用AI标记功能输入你的提示词，写完按回车保存。');
 const compose=page.locator('[data-telemetry-id="markers.compose"]');
 await compose.fill('Tutorial-only mark');
 await compose.press('Enter');
 await page.getByText('Tutorial-only mark',{exact:false}).first().waitFor();
 await next();
 await step(page,{name:'pick',heading:'精确调整',target:'pick',skip:'跳过'});
 const pick=page.locator('[data-quick-start-anchor="pick"]');
 await pick.click();
 await page.locator('[data-quick-start-anchor="pick"][aria-pressed="true"]').waitFor();
 await pick.click();
 await next();
 await step(page,{name:'handoff',heading:'交给 Agent',target:'copy',skip:'跳过'});
 assert.equal(await zh.locator('p').innerText(),'保存后，可直接发送给当前工程 Agent，它会自主读取标记，并进行修改。');
 await next();
 await step(page,{name:'export',heading:'收尾',target:'export',skip:'跳过'});
 assert.equal(await zh.locator('p').innerText(),'工程结束后，点击导出即可存储视频文件。');
 await zh.getByRole('button',{name:'完成',exact:true}).click();
 await page.getByRole('heading',{name:version.title,exact:true}).waitFor();
 assert.equal(await page.getByRole('textbox',{name:'你想怎么改？'}).count(),0);
 await fixture.until(async()=>{try{return JSON.parse(await readFile(record,'utf8')).acknowledged;}catch{return false;}},'tutorial completion saved');
 assert.equal((await fetch(demo)).status,404,'the tutorial capability is revoked');
 assert.deepEqual(await readdir(join(fixture.env.MH_DAEMON_DIR,'tutorial')),[],'tutorial files released');
 assert.equal(await readFile(doc,'utf8'),before,'the business project and its marker history stayed untouched');
 assert.deepEqual((await getState(empty.url)).recent.map(item=>item.directory),initialEntries);

 await page.getByRole('button',{name:'最近工程',exact:true}).click();
 await page.getByRole('heading',{name:'最近工程',exact:true}).waitFor();
 await page.getByRole('button',{name:/^打开工程 /}).filter({hasText:directory}).click();
 await ready(page);
 assert.equal(await welcome(page).count(),0);
 const newHome=await fixture.run('studio','home','--no-browser','--first-install');
 assert.equal(newHome.status,'alreadyAcknowledged');
 await page.getByRole('button',{name:'工程菜单',exact:true}).click();
 await page.locator('[data-project-menu-group="help"]').press('ArrowRight');
 await page.getByRole('menuitem',{name:'快速上手',exact:true}).click();
 for(const stage of ['welcome','overview','workflow']){
  await ready(page);
  await welcome(page).waitFor();
  const tutorialUrl=page.url();
  let card=welcome(page);
  if(stage==='overview'){
   await card.getByRole('button',{name:'进入新手教程',exact:true}).click();
   card=page.getByRole('region',{name:'认识 Studio',exact:true});
  }else if(stage==='workflow'){
   await visitOverview(page);
   card=guide(page);
  }
  await card.getByRole('button',{name:'跳过',exact:true}).click();
  await card.waitFor({state:'detached'});
  assert.equal(await page.locator('.studio-quick-start-welcome,.studio-quick-start,.studio-quick-start-spotlight').count(),0);
  const note='Skipped '+stage;
  await compose.fill(note);
  await compose.press('Enter');
  await page.getByRole('tab',{name:'待处理 1',exact:true}).waitFor();
  await page.getByRole('region',{name:'修改单',exact:true}).getByText(note,{exact:true}).waitFor();
  assert.equal(page.url(),tutorialUrl,'skipping leaves the same editable project open');
  if(stage!=='workflow'){
   await page.getByRole('button',{name:'退出教程',exact:true}).click();
   await page.getByRole('button',{name:'最近工程',exact:true}).click();
   await page.getByRole('button',{name:'打开 / 导入',exact:true}).click();
   await page.getByRole('menuitem',{name:'快速上手教程',exact:true}).click();
  }
 }
 await page.route('**/api/studio/welcome/acknowledge',route=>route.fulfill({status:409,json:{error:'Settings unavailable'}}),{times:1});
 await page.getByRole('button',{name:'退出教程',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'Settings unavailable'}).waitFor();
 await page.getByRole('button',{name:'重试退出',exact:true}).click();
 await page.locator('.hub-heading h1').waitFor();
 assert.deepEqual(errors,[]);
});

for(const enabled of [false,true]) test(`the first tutorial saves telemetry enabled=${enabled} and replay respects it`, {timeout:120000}, async t=>{
 const fixture=await nativeFixture(t,'tutorial-telemetry',{firstUse:true});
 const uploads=[];
 const receiver=createServer(async (request,response)=>{
  const chunks=[];
  for await(const chunk of request)chunks.push(chunk);
  uploads.push(JSON.parse(Buffer.concat(chunks)));
  response.setHeader('Content-Type','application/json');
  response.end(JSON.stringify({accepted:uploads.at(-1).events.length}));
 });
 receiver.listen(0,'127.0.0.1');await once(receiver,'listening');
 t.after(async()=>{receiver.closeAllConnections();await new Promise(resolve=>receiver.close(resolve));});
 fixture.env.MH_TELEMETRY_ENDPOINT=`http://127.0.0.1:${receiver.address().port}/v1/events`;
 const home=new URL((await fixture.run('studio','home','--no-browser','--first-install')).url);
 home.searchParams.set('lang','zh-CN');
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:800},reducedMotion:'reduce'});
 const status=()=>fixture.run('telemetry','status');
 await page.goto(home.href);await ready(page);
 await welcome(page).getByRole('heading',{name:'欢迎使用 MotionHarness',exact:true}).waitFor();
 const initial=await status();
 assert.equal(initial.enabled,false);
 assert.equal(initial.choicePending,true);
 await assert.rejects(access(join(fixture.env.MH_TELEMETRY_DATA_DIR,'installation-id')),{code:'ENOENT'});
 await welcome(page).getByRole('button',{name:'跳过',exact:true}).click();
 await welcome(page).waitFor({state:'detached'});
 assert.equal((await status()).choicePending,true);
 assert.equal(uploads.length,0);
 await page.reload();await ready(page);
 await welcome(page).getByRole('button',{name:'进入新手教程',exact:true}).click();
 const notice=page.getByRole('dialog',{name:'使用统计与诊断',exact:true});
 const allow=notice.getByRole('radio',{name:'允许统计',exact:true});
 const decline=notice.getByRole('radio',{name:'关闭统计',exact:true});
 await allow.waitFor();
 assert.equal(await allow.isChecked(),true);
 if(!enabled)await decline.check();
 assert.equal(await allow.isChecked(),enabled);
 const beforeContinue=await status();
 assert.equal(beforeContinue.enabled,false);
 assert.equal(beforeContinue.choicePending,true);
 assert.equal(uploads.length,0);
 await notice.getByRole('button',{name:'继续教程',exact:true}).click();
 await page.getByRole('region',{name:'认识 Studio',exact:true}).waitFor();
 const chosen=await status();
 assert.equal(chosen.enabled,enabled);
 assert.equal(chosen.choicePending,false);
 await page.getByRole('button',{name:'跳过',exact:true}).click();
 await page.getByRole('button',{name:'退出教程',exact:true}).click();
 await page.getByRole('button',{name:'最近工程',exact:true}).click();
 await page.getByRole('button',{name:'打开 / 导入',exact:true}).click();
 await page.getByRole('menuitem',{name:'快速上手教程',exact:true}).click();
 await ready(page);
 await welcome(page).getByRole('button',{name:'进入新手教程',exact:true}).click();
 await page.getByRole('region',{name:'认识 Studio',exact:true}).waitFor();
 assert.equal(await notice.count(),0);
 assert.equal((await status()).epoch,chosen.epoch);
 await fixture.run('daemon','status');
 if(enabled){
  await fixture.until(()=>uploads.some(batch=>batch.events.some(event=>event.event_name==='command.completed')),'events upload after approval');
 }else{
  await assert.rejects(access(join(fixture.env.MH_TELEMETRY_DATA_DIR,'installation-id')),{code:'ENOENT'});
  assert.equal(uploads.length,0);
 }
});

test('interrupted tutorial cleanup leaves completion pending and only permits finishing the closed generation', {timeout:60000,skip:process.platform==='win32'||process.getuid?.()===0},async t=>{
 const fixture=await nativeFixture(t,'studio-welcome-cleanup',{firstUse:true});
 const home=(await fixture.run('studio','home','--no-browser')).url;
 const post=async (url,value={})=>await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Origin:new URL(url).origin},body:JSON.stringify(value)});
 const started=await (await post(new URL('api/tutorial/start',home))).json();
 const url=started.studioUrl;
 const state=await (await fetch(url+'/api/state')).json();
 const {chmod,mkdir,writeFile}=await import('node:fs/promises');
 const protectedDirectory=join(state.projectDirectory,'protected-practice');
 await mkdir(protectedDirectory);
 await writeFile(join(protectedDirectory,'probe'),'cleanup check');
 await chmod(protectedDirectory,0o500);
 try {
   const failed=await post(url+'/api/studio/welcome/acknowledge');
   assert.equal(failed.status,409);
   await assert.rejects(access(join(fixture.env.MH_SETTINGS_DIR,'studio-welcome.json')),{code:'ENOENT'});
   assert.equal((await fetch(url+'/api/state')).status,409);
 } finally { await chmod(protectedDirectory,0o700); }
 const retry=await post(url+'/api/studio/welcome/acknowledge');
 assert.equal(retry.status,200);
 assert.match((await retry.json()).homeUrl,/tab=community/);
 assert.equal((await fetch(url+'/api/state')).status,404);
 assert.equal(JSON.parse(await readFile(join(fixture.env.MH_SETTINGS_DIR,'studio-welcome.json'))).acknowledged,true);
});
