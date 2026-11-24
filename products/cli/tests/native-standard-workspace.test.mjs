import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const control = (page, id) => page.locator(`[data-telemetry-id="${id}"]`);
const screenshots = fileURLToPath(new URL('../../../.tmp/native-tests/standard-workspace-screenshots/', import.meta.url));
async function screenshot(page, name) {
  await page.evaluate(async()=>{await Promise.all(document.getAnimations().filter(animation=>Number(animation.effect?.getComputedTiming().iterations)!==Infinity).map(animation=>animation.finished.catch(()=>{})));});
  await mkdir(screenshots, {recursive:true});
  // Capture the workspace chrome only, with scene pixels masked out.
  await page.screenshot({path:join(screenshots, name), mask:[page.locator('.standard-stage')], maskColor:'#d8d8d5'});
}
// Geometry alone cannot detect a head hidden behind the sticky ruler.
async function assertVisiblePlayhead(page) {
  const ruler=page.locator('.studio-standard-ruler'), bounds=await ruler.boundingBox();
  await ruler.click({position:{x:Math.round(bounds.width*.43),y:26}});
  const line=page.locator('.studio-standard-playhead'), rect=await line.boundingBox();
  const x=Math.round(rect.x+rect.width/2-bounds.x);
  const ink=await line.evaluate(node=>getComputedStyle(node).backgroundColor.match(/\d+/g).map(Number));
  const pixels=PNG.sync.read(await ruler.screenshot({scale:'css'})), y=3;
  let matches=0;
  for(let dx=-5;dx<=5;dx++) {
    const offset=(y*pixels.width+x+dx)*4;
    if(ink.every((channel,i)=>Math.abs(channel-pixels.data[offset+i])<12))matches++;
  }
  assert(matches>=6,'the ruler must paint a head wider than the line at the current time');
}
async function projectMenu(page, item, group) {
  const menu = page.locator('[data-slot="dropdown-menu-content"]');
  // Radix keeps a closed menu mounted during its exit animation. Wait for
  // that interaction to finish before opening the next menu.
  await menu.waitFor({state:'detached'});
  await control(page, 'topbar.project-menu').click();
  if (group) await page.locator(`[data-project-menu-group="${group}"]`).press('ArrowRight');
  await control(page, item).click();
  await menu.waitFor({state:'detached'});
}

async function workspace(t, name) {
  const f = await nativeFixture(t, name), directory = join(f.root, 'project');
  await f.run('new', directory);
  const session = await f.run('open', directory);
  const browser = await chromium.launch({executablePath:findBrowserExecutable(), headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1280, height:800}, locale:'zh-CN'});
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  const request = async (path, body) => {
    const response = await fetch(`${session.sessionUrl}/api/${path}`, body === undefined ? {} : {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    });
    const value = await response.json();
    assert(response.ok, JSON.stringify(value));
    return value;
  };
  await page.goto(session.url);
  await page.locator('[data-studio-shell][data-mode="standard"]').waitFor();
  await page.locator('[data-preview-current="true"]').first().waitFor();
  return {f, page, request, errors, directory};
}

test('floating glass stays stable on marker hover and only blurs its backdrop', {timeout:120000}, async t => {
  const {f,page,request}=await workspace(t,'floating-glass');
  await page.emulateMedia({reducedMotion:'reduce'});
  const state=await request('state');
  await request('markers',{origin:'studio',operation:'upsert',expectedRevision:state.document.revision,expectedBuildId:state.buildId,
    markers:[{id:'glass-range',timeSpace:'project',start:1,end:2,label:'Inspect this interval',origin:'user',onResolve:'keep'}]});
  const mark=page.locator('.studio-time-marker[data-time-marker-id="glass-range"]'),tag=mark.locator('.studio-mark-body');
  await control(page,'markers.compose').click();
  await page.locator('.studio-agent-pair[data-state="open"]').waitFor();
  for(const [selector,offsetY] of [['.studio-agent-pair',43],['.studio-stage-hud',7]]) {
    await page.mouse.move(5,5);
    const closed=(await tag.boundingBox()).width;
    const pane=page.locator(selector);
    // Put the same fine stripes behind the pane and inside it, below its tint.
    // Only the first set should be part of the blurred backdrop.
    const clip=await pane.evaluate((node,offsetY)=>{
      const r=node.getBoundingClientRect(),parent=node.parentElement.getBoundingClientRect();
      const x=Math.round(r.x+r.width*.6),y=Math.round(r.y+offsetY);
      for(const inside of [false,true]) {
        const probe=document.createElement('i');
        probe.dataset.glassProbe=inside?'inside':'behind';
        Object.assign(probe.style,{position:'absolute',pointerEvents:'none',width:'48px',height:'26px',
          left:(x-(inside?r:parent).x-4)+'px',top:(y-(inside?r:parent).y-10)+'px',
          zIndex:inside?'-2':'auto',visibility:inside?'hidden':'visible',
          background:inside?'repeating-linear-gradient(90deg, black 0 2px, white 2px 4px)':'black'});
        if(inside)node.prepend(probe);else node.before(probe);
      }
      return {x,y,width:40,height:4};
    },offsetY);
    const sample=async()=>{
      const im=PNG.sync.read(await page.screenshot({clip,scale:'css'}));
      const row=Array.from({length:im.width},(_,x)=>im.data[(2*im.width+x)*4]);
      return {row,mean:row.reduce((sum,v)=>sum+v,0)/row.length,contrast:Math.max(...row)-Math.min(...row)};
    };
    const black=await sample();
    const inside=pane.locator('[data-glass-probe="inside"]');
    const stripes=await inside.evaluate(n=>n.style.backgroundImage);
    await page.locator('[data-glass-probe="behind"]').evaluate((n,stripes)=>n.style.backgroundImage=stripes,stripes);
    const behind=await sample();
    assert(behind.mean>black.mean+20,`${selector} still transmits the picture`);
    assert(behind.contrast<10,`${selector} blurs the fine stripes behind it`);
    await mark.hover();
    await f.until(async()=>(await tag.boundingBox()).width>closed+20,'the interval note expands on hover');
    const hovered=await sample();
    assert(hovered.row.every((v,i)=>Math.abs(v-behind.row[i])<=1),`${selector} changes during timeline hover`);
    await inside.evaluate(n=>n.style.visibility='visible');
    assert((await sample()).contrast>45,`${selector} must not blur its own paint`);
    await page.locator('[data-glass-probe]').evaluateAll(nodes=>nodes.forEach(n=>n.remove()));
  }
  // Floating controls paint after the dock. If the board flattens the picture
  // and controls together, the dock blurs this edge as part of its backdrop;
  // overlapping filter surfaces also leave damage when timeline notes repaint.
  const clip=await page.locator('.studio-stage-hud').evaluate(node=>{
    const hud=node.getBoundingClientRect(),dock=document.querySelector('.studio-right-dock').getBoundingClientRect();
    const x=Math.round(dock.x+12),y=Math.round(hud.y+12),probe=document.createElement('i');
    probe.dataset.glassProbe='floating';
    Object.assign(probe.style,{position:'absolute',pointerEvents:'none',left:(x-hud.x)+'px',top:(y-hud.y)+'px',width:'48px',height:'20px',
      background:'repeating-linear-gradient(90deg, black 0 2px, white 2px 4px)'});
    node.append(probe);
    return {x:x+4,y:y+6,width:40,height:4};
  });
  try {
    const pixels=PNG.sync.read(await page.screenshot({clip,scale:'css'}));
    const row=Array.from({length:pixels.width},(_,x)=>pixels.data[(pixels.width+x)*4]);
    assert(Math.max(...row)-Math.min(...row)>200,'the dock must not blur floating controls into its backdrop');
  } finally {
    await page.locator('[data-glass-probe="floating"]').evaluate(node=>node.remove());
  }
});

test('Standard shares project chrome, switches and retains its theme and changes interface language from the mark menu', {timeout:120000}, async t => {
  const {f, page, request, errors} = await workspace(t, 'standard-workspace-chrome');
  const shell = page.locator('[data-studio-shell][data-mode="standard"]');
  for (const id of ['topbar.project-menu', 'toolbar.undo', 'toolbar.redo', 'toolbar.export', 'markers.compose', 'markers.point']) {
    assert(await control(page, id).isVisible(), `${id} is available in Standard`);
  }
  const before = await request('state');
  assert.equal(await shell.getAttribute('data-studio-theme'), 'dark');
  await assertVisiblePlayhead(page);
  const frame = page.locator('.standard-stage iframe').first();
  const frameElement = await frame.elementHandle();
  await projectMenu(page, 'topbar.theme');
  await f.until(async () => (await shell.getAttribute('data-studio-theme')) === 'light', 'light chrome');
  assert(await frameElement.evaluate(node => node.isConnected), 'switching theme keeps the authored frame mounted');
  assert.equal(await page.locator('[data-studio-portal]').getAttribute('data-mh-ui-theme'), 'light');
  await page.reload();
  await shell.waitFor();
  assert.equal(await shell.getAttribute('data-studio-theme'), 'light');
  await assertVisiblePlayhead(page);
  const after = await request('state');
  assert.equal(after.sourceHash,before.sourceHash);
  assert.equal(after.document.revision,before.document.revision);
  assert.equal(after.uiPreferences.markerDefaultOnResolve,before.uiPreferences.markerDefaultOnResolve);
  await screenshot(page, 'desktop.png');
  const chooseLanguage = async (item, label) => {
    await page.locator('[data-slot="dropdown-menu-content"]').waitFor({state:'detached'});
    await control(page, 'topbar.project-menu').click();
    await control(page, 'topbar.language').click();
    await control(page, item).click();
    await f.until(async () => await control(page, 'topbar.project-menu').getAttribute('aria-label') === label, `menu reads ${label}`);
  };
  await chooseLanguage('language.en', 'Project menu');
  await chooseLanguage('language.zh-cn', '工程菜单');
  await page.setViewportSize({width:640, height:800});
  await screenshot(page, 'narrow.png');
  await projectMenu(page, 'project.settings', 'project');
  await page.locator('dl.standard-project-facts').waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});

test('Standard explains project types, opens Pro creation and exposes shared history, settings and viewport tools', {timeout:120000}, async t => {
  const {f, page, request, errors} = await workspace(t, 'standard-workspace-navigation');
  const before = await request('state');
  const type = control(page, 'topbar.project-type');
  const explanation = page.getByRole('tooltip');
  const checkExplanation = async () => {
    await explanation.waitFor();
    const text = await explanation.innerText();
    assert.match(text, /点击 PRO/);
    assert.match(text, /选择要拆分的内容/);
    assert.match(text, /保留原 Standard 工程/);
    assert.match(text, /Agent.*可编辑图层/);
  };
  await type.hover();
  await checkExplanation();
  await page.mouse.move(0, 0);
  await page.keyboard.press('Escape');
  await explanation.waitFor({state:'hidden'});
  await type.focus();
  await checkExplanation();
  await page.keyboard.press('Escape');
  await control(page, 'topbar.project-menu').focus();

  let submitted;
  const destination = join(f.root, 'new-pro');
  await page.route('**/api/project/pick-path', async route => {
    assert.equal(route.request().postDataJSON().kind,'destination');
    await route.fulfill({json:{path:destination}});
  });
  await page.route('**/api/project/launch', async route => {
    submitted = route.request().postDataJSON();
    await route.fulfill({status:400, contentType:'application/json', body:JSON.stringify({error:'UI verification: creation intercepted'})});
  });
  await projectMenu(page, 'project.create-pro', 'new');
  const dialog = page.getByRole('dialog', {name:'新建工程', exact:true});
  await dialog.waitFor();
  assert.equal((await dialog.getByRole('combobox', {name:'工程类型', exact:true}).innerText()).trim(), 'Pro');
  await dialog.getByRole('button', {name:'选择保存位置…'}).click();
  await dialog.getByRole('button', {name:'新建工程', exact:true}).click();
  await dialog.getByRole('alert').waitFor();
  assert.deepEqual(submitted, {operation:'create', directory:destination, projectType:'pro', origin:'studio'});
  await dialog.getByRole('button', {name:'取消', exact:true}).click();
  await page.unroute('**/api/project/launch');
  await page.unroute('**/api/project/pick-path');
  const after = await request('state');
  assert.equal(after.projectType, 'standard');
  assert.equal(after.sourceHash, before.sourceHash);
  assert.equal(after.document.revision, before.document.revision);

  await projectMenu(page, 'project.history');
  await page.locator('.studio-unified-history').waitFor();
  assert(await page.getByLabel('Checkpoint label', {exact:true}).isVisible());
  await projectMenu(page, 'project.settings', 'project');
  const facts = page.locator('dl.standard-project-facts');
  await facts.waitFor();
  const details = await facts.innerText();
  assert(details.includes(`${after.document.settings.width} × ${after.document.settings.height}`));
  assert(details.includes(`${after.document.settings.duration} s`));
  assert(details.includes(after.schema.entry));
  assert.equal(await facts.locator('input,select,textarea,[contenteditable="true"]').count(), 0);
  await page.keyboard.press('Escape');
  await facts.waitFor({state:'hidden'});

  assert.equal(await page.locator('.studio-toolrail').isVisible(),false,'original Standard hides the Pro toolrail');
  assert.deepEqual(await page.locator('.studio-dock-tabs > button:visible').evaluateAll(tabs=>tabs.map(tab=>tab.dataset.telemetryId)),['dock.notes','dock.history'],'Standard has notes and versions, no Pro inspector tabs');
  assert.equal((await page.locator('.studio-timeline-panel').boundingBox()).height,168);
  assert.equal(await page.locator('.studio-author-toolbar').count(),0,'no added canvas toolbar');
  const stage=page.locator('.standard-monitor .standard-stage'),monitor=page.locator('.standard-monitor');
  const fitted=await stage.boundingBox();assert(fitted);
  await monitor.click({button:'right',position:{x:20,y:20}});
  await page.getByRole('menuitem',{name:'200%',exact:true}).click();
  await page.locator('[data-slot="dropdown-menu-content"]').waitFor({state:'detached'});
  await f.until(async()=> (await stage.boundingBox()).width>fitted.width*1.9,'context zoom changes actual frame');
  await monitor.click({button:'right',position:{x:20,y:20}});
  await page.getByRole('menuitem',{name:'适合窗口',exact:true}).click();
  await page.locator('[data-slot="dropdown-menu-content"]').waitFor({state:'detached'});
  const restored=await stage.boundingBox();assert(Math.abs(restored.width-fitted.width)<1);assert(Math.abs(restored.x-fitted.x)<1);
  assert.deepEqual(errors, []);
});

test('Standard toolbar undo and redo mutate real marker history and preserve seeking', {timeout:120000}, async t => {
  const {f, page, request, errors} = await workspace(t, 'standard-workspace-history');
  let state = await request('state');
  await request('markers', {
    origin:'studio', operation:'upsert', expectedRevision:state.document.revision, expectedBuildId:state.buildId,
    markers:[{id:'workspace-marker', timeSpace:'project', start:1.25, label:'Workspace marker', origin:'user', onResolve:'keep'}],
  });
  const undo = control(page, 'toolbar.undo'), redo = control(page, 'toolbar.redo');
  await f.until(() => undo.isEnabled(), 'marker creation enables undo');
  await undo.click();
  await f.until(async () => !(await request('state')).document.timeMarkers?.['workspace-marker'], 'undo removes persisted marker');
  await f.until(() => redo.isEnabled(), 'undo enables redo');
  await redo.click();
  await f.until(async () => (await request('state')).document.timeMarkers?.['workspace-marker']?.label === 'Workspace marker', 'redo restores persisted marker');
  state = await request('state');
  assert.equal(state.projectType, 'standard');

  const time = page.getByLabel('Time (seconds)', {exact:true});
  await time.fill('1.25');
  await time.press('Enter');
  await page.locator('[data-preview-current="true"][data-preview-time="1.25"]').first().waitFor();
  assert.equal(await time.inputValue(), '1.25');
  const sessions = await request('studio/sessions');
  await f.until(async () => (await request('studio/sessions')).sessions.some(view => view.state?.playback?.time === 1.25), 'Studio reports sought frame');
  assert(sessions.sessions.length > 0);
  assert.deepEqual(errors, []);
});
