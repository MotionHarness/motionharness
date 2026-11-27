import assert from 'node:assert/strict';
import {readFile, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const creatorForm='https://ecnm69st746d.feishu.cn/share/base/form/shrcnPfKRgKSP0gy8clsnizlOVg';

test('Recent project cards show the full path on hover and reuse a saved preview',{timeout:120000},async t=>{
 const fixture=await nativeFixture(t,'studio-recent-thumbnail');
 const directory=join(fixture.root,'a-long-project-name-'.repeat(5));
 await fixture.run('new',directory);
 const editor=await fixture.run('open',directory);
 await fixture.run('close',directory);
 const home=await fixture.run('studio','home','--no-browser');
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:320,height:780}});
 await page.goto(home.url+'?lang=en');
 const tile=page.locator('.home-project-grid > li');
 await tile.locator('.home-project-thumbnail svg').waitFor();
 assert.equal(await tile.getAttribute('data-mh-ui-corners'),'neutral');
 assert.equal(await tile.locator('.hub-type[data-type="standard"]').textContent(),'Standard');
 const path=tile.locator('.home-project-path');
 const fullPath=await realpath(directory);
 assert.equal(await path.textContent(),fullPath);
 assert.equal(await path.evaluate(element=>element.scrollWidth>element.clientWidth),true);
 await path.hover();
 const tooltip=page.getByRole('tooltip');
 await tooltip.waitFor();
 assert.equal(await tooltip.textContent(),fullPath);
 await page.keyboard.press('Escape');
 const open=tile.getByRole('button',{name:/^Open /});
 const bounds=await open.boundingBox();
 assert.ok(bounds && bounds.x+bounds.width<=320);

 await open.press('Enter');
 const editorPath=new URL(editor.url).pathname.replace(/\/$/,'');
 await page.waitForURL(url=>url.pathname.replace(/\/$/,'')===editorPath);
 const token=editorPath.split('/').at(-1);
 const thumbnail=await fixture.until(async()=>readFile(join(fixture.env.MH_DAEMON_DIR,'recent-previews',token+'.png')).catch(()=>null),'editor thumbnail is saved');
 await page.goto(home.url+'?lang=en');
 await fixture.run('close',directory);
 await page.reload();
 await page.waitForFunction(()=>document.querySelector('.home-project-thumbnail img')?.naturalWidth>0);
 const response=await fetch(new URL(editorPath+'/thumbnail',home.url));
 assert.equal(response.headers.get('content-type'),'image/png');
 assert.deepEqual(Buffer.from(await response.arrayBuffer()),thumbnail);
});

// The local daemon supplies the real home document and Vite assets. The routes
// below substitute for the remote Hub/auth boundary, including a late grant.
test('Studio handoff is pinned and copy-only; a switched credential cannot launch an old download',{timeout:120000},async t=>{
 const fixture=await nativeFixture(t,'studio-community');
 const home=await fixture.run('studio','home','--no-browser');
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
 const page=await browser.newPage({locale:'en-US'});
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
 const sourceSha256='a'.repeat(64),manifestSha256='b'.repeat(64);
 const templateId='qXD96Wq4', currentVersionId='R9ipT3mn';
 const version={templateId,state:'published',sourceSha256,manifestSha256,id:'F8qzN4ru',version:1,title:'Pinned snow',description:'Snow scene',license:'CC BY 4.0',attribution:'Author',projectType:'standard'};
 const authorName='Northern Studio '.repeat(8).trim();
 const template={id:templateId,currentVersionId,authorName,coverUrl:'https://static.example.org/cover.png',version:{...version,id:currentVersionId,version:2,title:'Newest snow'}};
 const account=(id,credential)=>({status:'signed_in',user:{id,displayName:id},credential:{id:credential}});
 let auth={status:'signed_out'}, downloads=0, imports=0, latestFavorites=[];
 let releaseOld;const holdOld=new Promise(resolve=>{releaseOld=resolve;});
 let grantStarted;const entered=new Promise(resolve=>{grantStarted=resolve;});
 await page.route('**/api/*/**',async route=>{
  const url=new URL(route.request().url());
  const action=url.pathname.split('/api/')[1], body=route.request().postDataJSON?.()??Object.fromEntries(url.searchParams);
  switch(action){
   case 'hub/catalog': {
    const {id,templateId,title,version,state,projectType}=template.version;
    return route.fulfill({json:{items:[{...template,version:{id,templateId,title,version,state,projectType}}],nextCursor:null}});
   }
   case 'hub/template': return route.fulfill({json:template});
   case 'hub/template-version': assert.ok([version.id,String(version.version)].includes(body.versionId));return route.fulfill({json:{...version,coverUrl:template.coverUrl}});
   case 'account/status':return route.fulfill({json:auth});
   case 'account/login':auth={status:'authorization_pending',interval:1,verificationUri:'https://motionharness.top/',userCode:'CODE'};
    return route.fulfill({json:auth});
   case 'account/wait':auth=account('Alice','credential-a');return route.fulfill({json:auth});
   case 'account/logout':auth={status:'signed_out'};return route.fulfill({json:auth});
   case 'hub/me':return route.fulfill({json:{userId:body.accountId,externalSourceLinksAllowed:true}});
   case 'hub/favorites':latestFavorites.push(body);return route.fulfill({json:{userId:body.accountId,items:[],unavailableTemplateIds:[]}});
   case 'hub/favorite':assert.equal(body.credentialId,'credential-a');return route.fulfill({json:{saved:body.saved}});
   case 'hub/download':downloads++;assert.equal(body.credentialId,'credential-a');grantStarted();await holdOld;return route.fulfill({json:{url:new URL('unexpected-download',home.url).href}});
   case 'project/pick-path':assert.equal(body.kind,'destination');return route.fulfill({json:{path:'/independent/new-project'}});
   case 'hub/import':imports++;assert.equal(new URL(body.link).searchParams.get('version'),String(version.version));assert.equal(body.credentialId,'credential-b');
    assert.equal(body.directory,'/independent/new-project');
    return route.fulfill({json:{directory:body.directory,openError:'Simulated Studio launch failure'}});
   default:return route.continue();
  }
 });
 await page.goto(home.url+'?tab=community&lang=en');
 const creatorApplication=page.locator('.hub-heading').getByRole('link',{name:'Apply to be a core template creator'});
 await creatorApplication.waitFor();
 const heading=page.getByRole('heading',{name:'Motion Hub',level:1});
 assert.match(await heading.locator('.hub-wordmark').evaluate(element=>getComputedStyle(element).maskImage),/^url\("data:image\/svg\+xml;base64,/);
 const activeTab=page.locator('.hub-navigation [aria-current="page"]');
 assert.equal(await activeTab.evaluate(element=>getComputedStyle(element).borderRadius),'0px');
 assert.equal(await creatorApplication.getAttribute('href'),creatorForm);
 assert.equal(await creatorApplication.getAttribute('target'),'_blank');
 const templateCard=page.getByRole('link',{name:/Newest snow/});
 const author=templateCard.locator('.hub-card-author');
 await author.waitFor();
 assert.equal(await page.locator('.hub-template-tile').filter({has:templateCard}).getAttribute('data-mh-ui-corners'),'neutral');
 assert.equal(await author.getAttribute('title'),authorName);
 assert.deepEqual(await templateCard.locator('.hub-card-meta').evaluate(row=>{
   const tag=row.querySelector('.hub-type').getBoundingClientRect();
   const name=row.querySelector('.hub-card-author');
   const authorBounds=name.getBoundingClientRect();
   return {
     onRight:Math.abs(authorBounds.right-row.getBoundingClientRect().right)<1,
     sameRow:Math.abs((authorBounds.top+authorBounds.bottom)-(tag.top+tag.bottom))<2,
     clipped:name.scrollWidth>name.clientWidth,
   };
 }),{onRight:true,sameRow:true,clipped:true});
 await templateCard.click();
 await page.getByRole('heading',{name:'Newest snow'}).waitFor();
 await page.goBack();
 await page.getByRole('link',{name:/Newest snow/}).waitFor();
 const versionRoute=home.url+'?tab=community&template='+templateId+'&version=';
 await page.goto(versionRoute+version.version+'&lang=en');
 await page.getByRole('heading',{name:version.title}).waitFor();
 await page.getByRole('textbox',{name:'What would you like to change?'}).fill('Make the snow quieter.');
 await page.getByRole('button',{name:'Copy for Agent',exact:true}).click();
 assert.match(await page.evaluate(()=>window.copied),new RegExp('https://motionharness\\.top/templates/t/'+template.id+'/?\\?version='+version.version+'\\b'));
 assert.match(await page.evaluate(()=>window.copied),/mh hub import/);
 assert.match(await page.evaluate(()=>window.copied),/Make the snow quieter/);
 assert.equal(imports+downloads,0);
 await page.goto(versionRoute+version.id+'&lang=en');
 await page.getByRole('heading',{name:version.title}).waitFor();
 assert.equal(await page.getByRole('textbox',{name:'What would you like to change?'}).inputValue(),'Make the snow quieter.');
 await page.getByRole('button',{name:'Create and open a local project…'}).click();
 await page.keyboard.press('Escape');
 await page.getByRole('dialog').waitFor({state:'hidden'});
 await page.getByRole('button',{name:'Create and open a local project…'}).click();
 await page.getByRole('button',{name:'Sign in and authorize in browser'}).click();
 await page.getByText('CODE',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Choose save location…'}).click();
 const launchPath=page.getByRole('dialog').getByText('/independent/new-project',{exact:true});
 await launchPath.waitFor();
 assert.equal(imports+downloads,0,'authorizing does not import before directory confirmation');
 await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Save template',exact:true}).click();
 await page.getByRole('button',{name:'Remove from favorites',exact:true}).waitFor();
 await page.getByText('More actions',{exact:true}).click();
 await page.getByRole('button',{name:'Download original template .vmg'}).click();
 await entered;
 await page.getByRole('button',{name:'Alice',exact:true}).click();
 await page.getByRole('button',{name:'Sign out'}).click();
 await page.getByRole('button',{name:'Sign in and authorize in browser'}).waitFor();
 auth=account('Alice','credential-b'); // Same account, different login.
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await page.getByRole('button',{name:'Sign out'}).waitFor();
 await page.keyboard.press('Escape');
 releaseOld();
 await page.getByRole('button',{name:'Create and open a local project…'}).click();
 await launchPath.waitFor(); // Keep the directory across same-account credential changes.
 await page.getByRole('button',{name:'Create and open',exact:true}).click();
 await page.getByText('Simulated Studio launch failure',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Copy Agent instructions for this project'}).click();
 assert.match(await page.evaluate(()=>window.copied),/\/independent\/new-project/);
 assert.match(await page.evaluate(()=>window.copied),/Make the snow quieter/);
 assert.equal(downloads,1);assert.equal(imports,1);assert.equal(browser.contexts()[0].pages().length,1);
 assert.deepEqual([...new Set(latestFavorites.map(value=>value.credentialId))],['credential-a','credential-b']);
 assert.deepEqual(errors,[]);
});

test('both Studio editors share one control for account information and the community shortcut',{timeout:120000},async t=>{
 const fixture=await nativeFixture(t,'studio-review-results');
 const directory=join(fixture.root,'standard');
 await fixture.run('new',directory);
 const standard=await fixture.run('open',directory);
 const pro=await fixture.project('pro');
 const home=await fixture.run('studio','home','--no-browser');
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
 const context=await browser.newContext({locale:'en-US',viewport:{width:1440,height:900}});
 const draftId='832e0147-0513-4c25-8960-d3dab5d31bb9';
 const templateId='nK7rM2ps';
 const rejected='J6rvS3xk', published='T7hrK2mp';
 const user={id:'c58eec60-7794-4f9f-b149-27e86f4c4df4',displayName:'Studio author',avatarUrl:new URL('avatar.png',home.url).href};
 const credential={id:'author-device'};
 let signedIn=false;
 const read=new Set();
 await context.route('**/home/*/api/**',async route=>{
  const url=new URL(route.request().url());
  switch(url.pathname.split('/api/')[1]){
   case 'account/status':return route.fulfill({json:signedIn?{status:'signed_in',user,credential}:{status:'signed_out'}});
   case 'hub/catalog':return route.fulfill({json:{items:[],nextCursor:null}});
   case 'hub/submissions':
    assert.equal(url.searchParams.get('accountId'),user.id);
    if(!url.searchParams.has('includeReviewReceipts'))return route.fulfill({json:{items:[]}});
    assert.equal(url.searchParams.get('includeReviewReceipts'),'true');
    return route.fulfill({json:{
     items:[
      {id:rejected,templateId,title:'Glass diagram',state:'rejected',reviewReason:'Credit the icon artwork.'},
      {id:published,templateId,title:'Winter scene',state:'published',currentVersionId:published},
     ],
     readReviewIds:[...read],localDrafts:{[rejected]:draftId},
    }});
   case 'hub/review-read': {
    const {id,accountId,credentialId}=route.request().postDataJSON();
    assert.equal(accountId,user.id);assert.equal(credentialId,credential.id);
    read.add(id);
    return route.fulfill({json:{readReviewIds:[...read]}});
   }
   default:return route.continue();
  }
 });
 await context.route(user.avatarUrl,route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2NkYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==','base64')}));
 const page=await context.newPage();
 const openPopup=async click=>{
  const [opened]=await Promise.all([context.waitForEvent('page'),click()]);
  return opened;
 };
 for(const editor of [standard,pro]){
  signedIn=false;
  await page.goto(editor.url);
  const topbar=page.getByRole('banner');
  const cluster=topbar.locator('.studio-hub-actions');
  const joinBeta=cluster.getByRole('button',{name:/Join.*beta|加入内测群/i});
  const group=cluster.getByRole('group',{name:/Template community and account|模板社区与账号/});
  const community=group.getByRole('button',{name:/^Template community$|^模板社区$/});
  const account=group.getByRole('button',{name:/^Account information|^账号信息/});
  await joinBeta.waitFor();
  await account.waitFor();
  const [betaBounds,groupBounds,avatarBounds,communityBounds]=await Promise.all([
   joinBeta.boundingBox(),group.boundingBox(),account.boundingBox(),community.boundingBox(),
  ]);
  assert.equal(groupBounds.height,betaBounds.height);
  assert.equal(avatarBounds.height,communityBounds.height);
  assert.equal(avatarBounds.y,communityBounds.y);
  assert.equal(avatarBounds.x+avatarBounds.width,communityBounds.x,'the actions meet at the divider');
  assert.equal(await community.evaluate(element=>getComputedStyle(element).borderInlineStartWidth),'1px');
  assert.equal(await account.evaluate(element=>getComputedStyle(element).borderInlineEndWidth),'0px');
  assert.match(await joinBeta.evaluate(element=>getComputedStyle(element).backgroundColor),/^rgba\(255, 255, 255, 0\.0\d+\)$/);
  const actions=[
   joinBeta,group,
   topbar.locator('[data-telemetry-id="toolbar.undo"]'),
   topbar.locator('[data-telemetry-id="toolbar.redo"]'),
   topbar.locator('[data-telemetry-id="toolbar.export"]'),
  ];
  for(const width of [1440,720]){
   await page.setViewportSize({width,height:900});
   const bounds=await Promise.all(actions.map(action=>action.boundingBox()));
   for(const [index,box] of bounds.entries()){
    assert.ok(box,actions[index].toString());
    assert.equal(box.height,betaBounds.height,actions[index].toString());
    if(index>0){
     const previous=bounds[index-1];
     assert.ok(Math.abs(box.x-previous.x-previous.width-6)<0.1,actions[index].toString());
     assert.equal(box.y,previous.y,actions[index].toString());
    }
   }
  }
  await page.setViewportSize({width:1440,height:900});
  if(editor===pro){
   const addKeyframe=page.locator('.studio-add-keyframe');
   await addKeyframe.waitFor();
   assert.match(await addKeyframe.evaluate(element=>getComputedStyle(element).backgroundColor),/^rgba\(255, 255, 255, 0\.0\d+\)$/);
  }
  const original=page.url();
  await community.click();
  const communityPage=await openPopup(()=>page.getByRole('menuitem',{name:/Open template community|进入模板社区/}).click());
  await communityPage.waitForURL('**/?tab=community*');
  await communityPage.close();
  assert.equal(page.url(),original);
  if(editor===standard){
   await account.press('Enter');
   await page.getByRole('menu').getByText(/Signed out|尚未登录/).waitFor();
   assert.equal(page.url(),original);
   const accountPage=await openPopup(()=>page.getByRole('menuitem',{name:/^Sign in$|^登录$/}).click());
   await accountPage.waitForURL('**/?account=1*');
   await accountPage.getByRole('dialog').waitFor();
   await accountPage.close();
  }
  signedIn=true;
  await page.bringToFront();
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await account.locator('img').waitFor();
  await group.getByRole('button',{name:editor===standard?/^(Account information|账号信息).*2/:/^(Account information|账号信息).*1/}).waitFor();
  assert.equal(await account.textContent(),'');
  assert(!String(await account.getAttribute('title')).includes(user.id));
  await account.click();
  const menu=page.getByRole('menu');
  const id=menu.getByText('ID '+user.id,{exact:true});
  await id.waitFor();
  assert.equal(await id.evaluate(element=>getComputedStyle(element).fontSize),'10px');
  const rejection=menu.getByRole('menuitem',{name:/Glass diagram/});
  assert.match(await rejection.innerText(),/Credit the icon artwork/);
  if(editor===standard){
   const rejectedDraft=await openPopup(()=>rejection.click());
   await rejectedDraft.waitForURL('**/?tab=publish&draft='+draftId);
   await rejectedDraft.close();
   await fixture.until(()=>read.has(rejected),'the rejection is marked read');
  } else {
   const approval=await openPopup(()=>menu.getByRole('menuitem',{name:/Winter scene/}).click());
   await approval.waitForURL('**/?tab=community&template='+templateId+'&version='+published);
   await approval.close();
   await fixture.until(()=>read.has(published),'the approval is marked read');
   await page.waitForFunction(()=>!document.querySelector('.studio-hub-account .studio-hub-unread'));
   signedIn=false;
   await page.bringToFront();
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await menu.waitFor({state:'hidden'});
   await page.locator('.studio-hub-account img').waitFor({state:'detached'});
   await account.waitFor();
   assert.equal(await account.count(),1);
  }
 }
 assert.deepEqual([...read],[rejected,published]);
});

test('Studio resumes the same frozen draft after a lost submission reply',{timeout:120000},async t=>{
 const fixture=await nativeFixture(t,'studio-publication-ui');
 const home=await fixture.run('studio','home','--no-browser');
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
 const context=await browser.newContext({locale:'en-US'});
 await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
 const page=await context.newPage();
 const id='7db79770-e39c-4668-93ca-dfff361ae358', nextId='27ea58d5-fa21-4798-8d64-4d95138be56d';
 const owner='creator', templateId='Pa3mV8cz', otherTemplate='uQ7xN5rv';
 let accountId=owner, credential='creator-device', failChoices=false;
 let metadata={title:'Winter package',description:'',license:'',attribution:'',externalSourceUrl:'https://github.com/example/example'};
 const project='/original/project';
 let draft={id,revision:1,metadata,source:project,directory:project,
  preparationStatus:{state:'idle',guided:true}};
 let attempts=0, creates=0, previews=0, startedPreparations=0, abandonedPreparations=0;
 let readyToPreview=false, agentStarted=false, awaitingReview=false, reject=false;
 const previewUrl=new URL(home.url);
 previewUrl.hostname=previewUrl.hostname==='localhost'?'127.0.0.1':'localhost';
 previewUrl.pathname='/s/mock-preview/preview/publication';
 const json=(route,value)=>route.fulfill({json:value});
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  const action=url.pathname.split('/api/')[1];
  const body=route.request().postDataJSON?.()??Object.fromEntries(url.searchParams);
  switch(action){
   case 'account/status': return json(route,{status:'signed_in',user:{id:accountId},credential:{id:credential}});
   case 'hub/me': return json(route,{userId:accountId,externalSourceLinksAllowed:false});
   case 'hub/submissions':
    assert.equal(body.accountId,accountId);assert.equal(body.credentialId,credential);
    if(failChoices){failChoices=false;return route.fulfill({status:503,json:{error:'Templates are temporarily unavailable'}});}
    const entry=(templateId,title,version)=>({templateId,title,version});
    return json(route,{items:accountId===owner?[
      entry(templateId,'Old title',1),
      entry(templateId,'My winter template',2),
    ]:[entry(otherTemplate,'Another account template',1)]});
   case 'publish/get': assert.equal(body.id,draft.id);return json(route,draft);
   case 'publish/list':return json(route,{items:creates?[draft]:[]});
   case 'project/pick-path':
    assert.equal(body.kind,'directory');
    return json(route,{path:project});
   case 'publish/create':
    assert.equal(++creates,1);assert.equal(body.source,project);assert.equal(body.guided,true);
    return json(route,draft);
   case 'publish/next-version':
    assert.deepEqual(body,{id,revision:draft.revision,accountId:owner,credentialId:credential});
    assert.equal(draft.submission.state,'rejected');
    draft={id:nextId,revision:1,metadata,source:project,directory:project};
    return json(route,draft);
   case 'publish/start-preparation':
    assert.equal(body.id,draft.id);assert.match(body.prompt,/Consolidate duplicated logic/);assert.match(body.prompt,/Keep the changes local/);
    assert.match(body.prompt,/Changes are saved directly to that project/);
    startedPreparations++;
    agentStarted=false;
    draft={...draft,preparationStatus:{state:'waiting',markerId:'note-'+startedPreparations,requestVersion:startedPreparations,guided:true}};
    return json(route,draft);
   case 'publish/abandon-preparation':
    assert.deepEqual(body,{id,revision:draft.revision,markerId:'note-1',requestVersion:1});
    abandonedPreparations++;
    draft={...draft,preparationStatus:{state:'idle',guided:true}};
    return json(route,draft);
   case 'publish/preparation-status':
    if(draft.preparationStatus.markerId){
     draft={...draft,preparationStatus:{...draft.preparationStatus,state:readyToPreview?'ready':agentStarted?'working':'waiting'}};
    }
    return json(route,draft.preparationStatus);
   case 'publish/status':
    assert.equal(body.accountId,owner);assert.equal(body.credentialId,credential);
    if(reject)draft={...draft,submission:{...draft.submission,state:'rejected',version:3,reviewReason:'Credit the icon artwork.'}};
    else if(awaitingReview)draft={...draft,submission:{...draft.submission,state:'pending_review'}};
    return json(route,draft);
   case 'publish/metadata':
    assert.equal(body.revision,draft.revision);
    metadata=body.metadata;assert.equal(metadata.externalSourceUrl,undefined);assert.equal(metadata.templateId,templateId);
    draft={...draft,revision:draft.revision+1,metadata,verification:{...draft.verification,revision:draft.revision+1}};
    return json(route,draft);
   case 'publish/preview':
    assert.equal(body.revision,draft.revision);
    previews++;
    draft={...draft,inspection:{key:'copy-a',packageBytes:2170000,limitBytes:3000000,limitConfirmed:true},
      verification:{key:'copy-a',revision:draft.revision,packageBytes:2170000,sha256:'abc'}};
    return json(route,{...draft,previewUrl:previewUrl.href,previewToken:'mock-preview'});
   case 'publish/close-preview':
   case 'publish/retain-preview':
    return json(route,{ok:true});
   case 'publish/frame':
    assert.equal(body.previewToken,'mock-preview');
    assert.equal(body.time,1.5);
    draft={...draft,cover:{time:body.time,sha256:'still'},coverUrl:new URL('publish/cover/'+id,home.url).href};
    return json(route,draft);
   case 'publish/freeze':
    assert.equal(body.revision,draft.revision);
    assert.equal(draft.verification.revision,body.revision);
    draft={...draft,frozen:{revision:body.revision,packageBytes:2170000,sha256:'abc'}};
    return json(route,draft);
   case 'publish/submit':
    assert.equal(body.revision,draft.frozen.revision);assert.equal(body.accountId,owner);assert.equal(body.credentialId,credential);
    assert.equal(draft.metadata.license,'');
    attempts++;
    if(attempts===1){
     draft={...draft,submissionAttempt:{owner,state:'pending'}};
     return route.fulfill({status:503,json:{error:'Submission reply was lost'}});
    }
    assert.equal(draft.submissionAttempt.state,'pending');
    draft={...draft,submissionAttempt:{owner,state:'accepted'},submission:{id,templateId,state:'processing',license:'MIT'}};
    return json(route,draft);
   default:
    if(url.pathname===previewUrl.pathname)return route.fulfill({contentType:'text/html',body:`<h1>Publishing preview</h1><script>
      parent.postMessage({type:'publication-preview-mounted'}, ${JSON.stringify(new URL(home.url).origin)});
      parent.postMessage({type:'publication-preview-position',time:1.5,completed:1.5,duration:4,playing:false}, ${JSON.stringify(new URL(home.url).origin)});
      </script>`});
    if(url.pathname.endsWith('/publish/cover/'+id))return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2NkYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==','base64')});
    return route.continue();
  }
 });
 await page.goto(home.url+'?tab=publish&lang=en');
 const create=page.getByRole('button',{name:'Prepare submission'});
 await create.waitFor();
 const brand=page.getByRole('button',{name:'MotionHarness Studio',exact:true});
 assert.equal(await brand.locator('.home-brand-lettering').getAttribute('viewBox'),'0 0 334 148');
 assert.equal(await page.locator('header .hub-wordmark').count(),0);
 const cornerInk=locator=>locator.evaluate(element=>getComputedStyle(element,'::after').backgroundImage);
 const cornerMarks=locator=>locator.evaluate(element=>{
  const style=getComputedStyle(element,'::after');
  return {
   color:style.borderTopColor, thickness:style.borderTopWidth, offset:style.inset,
   positions:style.maskPosition.replace(/\b0px\b/g,'0%'), sizes:style.maskSize.split(', '), opacity:style.opacity,
  };
 });
 const radius=locator=>locator.evaluate(element=>getComputedStyle(element).borderRadius);
 const account=page.getByRole('button',{name:owner,exact:true});
 assert.equal(await account.getAttribute('data-active'),'true');
 assert.match(await cornerInk(account),/rgb\(255, 106, 26\)/);
 const accountStyle=await account.evaluate(element=>{
  const style=getComputedStyle(element);
  const corners=getComputedStyle(element,'::after');
  return {
   fill:style.backgroundColor, radius:style.borderRadius,
   positions:corners.backgroundPosition.replace(/\b0px\b/g,'0%'),
  };
 });
 assert.match(accountStyle.fill,/^rgba\(255, 255, 255, 0\.0\d+\)$/);
 assert.equal(accountStyle.radius,'0px');
 assert.equal(accountStyle.positions,'0% 0%, 0% 0%, 100% 100%, 100% 100%');
 assert.equal(await create.isDisabled(),true);
 await page.getByRole('button',{name:'Choose project folder…'}).click();
 await page.getByText(project,{exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Choose .vmg file…'}).count(),0);
 assert.equal(creates,0);
 await create.click();
 await page.getByRole('heading',{name:'Winter package'}).waitFor();
 const preparation=page.getByRole('region',{name:'Prepare your template'});
 await preparation.getByText(/remove any personal information, keys, and private assets/).waitFor();
 const promptTrigger=preparation.getByRole('button',{name:'Preview the agent preparation prompt'});
 const promptTitle='Agent preparation prompt (Preview only. Select Start preparation.)';
 const prompt=preparation.getByRole('region',{name:promptTitle,exact:true});
 await promptTrigger.getByText(promptTitle,{exact:true}).waitFor();
 assert.equal(await radius(promptTrigger),'0px');
 const excerpt=promptTrigger.locator('.hub-prompt-excerpt');
 const excerptStyle=await excerpt.evaluate(element=>{
  const style=getComputedStyle(element);
  return {clamp:style.webkitLineClamp,color:style.color};
 });
 assert.equal(excerptStyle.clamp,'2');
 assert.equal(excerptStyle.color,await promptTrigger.locator('.hub-prompt-label').evaluate(element=>getComputedStyle(element).color));
 assert.equal(await prompt.isVisible(),false);
 await promptTrigger.hover();
 await prompt.waitFor();
 assert.equal(await radius(prompt),'0px');
 await prompt.getByText(promptTitle,{exact:true}).waitFor();
 assert.match(await prompt.textContent(),/Consolidate duplicated logic/);
 assert.match(await prompt.textContent(),/Prefer lossless compression/);
 assert.equal(await prompt.evaluate(element=>element.dispatchEvent(new Event('copy',{bubbles:true,cancelable:true}))),false);
 await page.mouse.move(12,12);
 await prompt.waitFor({state:'hidden'});
 assert.equal(await page.getByRole('textbox',{name:'Template title'}).count(),0);
 const start=preparation.getByRole('button',{name:'Start preparation'});
 const prepared=preparation.getByRole('button',{name:'Prepared, continue'});
 const [startBounds,preparedBounds]=await Promise.all([start.boundingBox(),prepared.boundingBox()]);
 assert.equal(startBounds.height,preparedBounds.height);
 assert.equal(startBounds.y,preparedBounds.y);
 const [primarySurface,neutralSurface]=await Promise.all([start,prepared].map(button=>button.evaluate(element=>{
  const style=getComputedStyle(element);
  return {border:style.borderTopWidth,radius:style.borderTopLeftRadius,fill:style.backgroundColor,ink:style.color,background:style.backgroundImage,shadow:style.boxShadow};
 })));
 assert.equal(primarySurface.border,'1px');
 assert.equal(neutralSurface.border,primarySurface.border);
 assert.equal(neutralSurface.radius,primarySurface.radius);
 assert.match(primarySurface.background,/^linear-gradient\(/);
 assert.equal(primarySurface.ink,'rgb(255, 255, 255)');
 assert.doesNotMatch(primarySurface.shadow,/inset|0px 0px 0px 1px/,'the painted edge stays inside the button height');
 assert.equal(neutralSurface.background,'none');
 assert.equal(neutralSurface.fill,'rgb(242, 242, 239)');
 assert.equal(neutralSurface.ink,'rgb(11, 11, 12)');
 assert.equal(neutralSurface.shadow,'none');
 await start.hover();
 const tooltip=page.locator('[data-slot="tooltip-content"].publish-preparation-tooltip');
 await tooltip.waitFor();
 const benefit=tooltip.getByRole('listitem').filter({hasText:'Consolidates duplicate logic and calculations in the original project.'});
 const risk=tooltip.getByRole('listitem').filter({hasText:'assets containing personal information may be removed.'});
 assert.equal(await benefit.evaluate(item=>getComputedStyle(item).color),'rgb(79, 209, 139)');
 assert.equal(await risk.evaluate(item=>getComputedStyle(item).color),'rgb(255, 106, 92)');
 await start.click();
 await preparation.getByText('Waiting for the agent',{exact:true}).waitFor();
 await preparation.getByRole('button',{name:'Copy reading instructions'}).click();
 await preparation.getByText('Reading instructions copied.',{exact:true}).waitFor();
 assert.match(await page.evaluate(()=>window.copied),/note-1/);
 assert.ok((await page.evaluate(()=>window.copied)).includes(project));
 agentStarted=true;
 await preparation.getByText('Preparing',{exact:true}).waitFor();
 const draftUrl=page.url();
 await preparation.getByRole('button',{name:'Abandon preparation'}).click();
 await start.waitFor();
 assert.equal(page.url(),draftUrl);
 assert.equal(await preparation.getByRole('button',{name:'Copy reading instructions'}).count(),0);
 assert.equal(abandonedPreparations,1);
 await page.reload();
 await start.click();
 await preparation.getByText('Waiting for the agent',{exact:true}).waitFor();
 assert.match(await preparation.getByRole('textbox',{name:'Instructions to send to the agent'}).inputValue(),/note-2/);
 assert.equal(startedPreparations,2);
 readyToPreview=true;
 await page.getByText('Preparation complete. Preview and review the submission details.',{exact:true}).waitFor();
 await page.frameLocator('iframe[title="Publishing preview"]').getByRole('heading',{name:'Publishing preview'}).waitFor();
 const previewRail=page.locator('.publish-rail');
 const target=page.getByRole('combobox',{name:'Submission type'});
 const preparedNotice=page.locator('.publish-prepared');
 const panels=[
  page.locator('.home-panel:has(> .publish-quota)'),
  page.locator('.publish-details'),
  previewRail,
 ];
 const neutralCorners={
  color:'rgba(255, 255, 255, 0.35)', thickness:'1px', offset:'0px', opacity:'1',
  positions:'0% 0%, 100% 100%', sizes:['12px 12px','12px 12px'],
 };
 for(const panel of panels) assert.deepEqual(await cornerMarks(panel),neutralCorners,panel.toString());
 assert.deepEqual(await cornerMarks(preparedNotice),{...neutralCorners,sizes:['8px 8px','8px 8px']});
 await previewRail.getByRole('heading',{name:'Publishing preview'}).hover();
 assert.deepEqual(await cornerMarks(previewRail),neutralCorners);
 assert.equal(await target.getAttribute('data-mh-ui-corners'),null);
 const frames=[
  preparedNotice,
  ...panels,
  page.getByRole('textbox',{name:'Template title',exact:true}),
  page.getByRole('textbox',{name:'Template description',exact:true}),
  page.locator('.hub-license [data-slot="panel-section"]'),
  target,
 ];
 for(const frame of frames) assert.equal(await radius(frame),'0px',frame.toString());
 assert.equal(previews,1);
 const capture=page.getByRole('button',{name:'Capture cover'});
 const [captureBounds,refreshBounds]=await Promise.all([
  capture.boundingBox(),
  page.getByRole('button',{name:'Refresh preview'}).boundingBox(),
 ]);
 assert.equal(captureBounds.height,refreshBounds.height);
 assert.equal(await radius(capture),primarySurface.radius);
 assert.equal(await page.getByRole('button',{name:/Open prepared project|Save as project/}).count(),0);
 assert.equal(await page.getByText('Copy location',{exact:true}).count(),0);
 await target.getByRole('option',{name:/My winter template/}).waitFor({state:'attached'});
 assert.equal(await target.getByRole('option',{name:/Old title/}).count(),0);
 await target.selectOption(templateId);
 assert.equal(await page.getByRole('textbox',{name:/external.*link/i}).count(),0);
 const save=page.getByRole('button',{name:'Save submission details'});
 assert.equal(await save.getAttribute('data-variant'),'secondary');
 await save.click();
 await page.getByText('Submission details saved.',{exact:true}).waitFor();
 assert.equal(previews,1);
 const licenseDisclosure=page.locator('.hub-license summary');
 const license=page.getByRole('textbox',{name:'License',exact:true});
 await licenseDisclosure.getByText('MIT by default',{exact:true}).waitFor();
 await page.getByRole('link',{name:'Full MIT license'}).waitFor();
 assert.equal(await license.isVisible(),false);
 assert.equal(await page.getByRole('textbox',{name:/Attribution|Asset credits/}).count(),0);
 await licenseDisclosure.press('Enter');
 assert.equal(await license.inputValue(),'');
 assert.equal(await radius(license),'0px');
 await page.getByText('If left blank, the default is MIT',{exact:true}).waitFor();
 await licenseDisclosure.press('Enter');
 assert.equal(await license.isVisible(),false);
 const creatorApplication=page.getByRole('link',{name:'Apply to be a core template creator'});
 assert.equal(await creatorApplication.count(),0);
 accountId='someone-else';credential='other-device';
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await target.getByRole('option',{name:/Another account template/}).waitFor({state:'attached'});
 assert.equal(await target.getByRole('option',{name:/My winter template/}).count(),0);
 assert.equal(await target.inputValue(),templateId,'retain the saved target without exposing the old account title');
 assert.equal(await page.getByRole('button',{name:'Confirm preview and lock upload package'}).isDisabled(),true);
 accountId=owner;credential='creator-new-device';failChoices=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await page.getByRole('alert').filter({hasText:'The template service is unavailable.'}).waitFor();
 await page.getByRole('button',{name:'Retry loading your templates'}).click();
 await target.getByRole('option',{name:/My winter template/}).waitFor({state:'attached'});
 assert.equal(await target.inputValue(),templateId);
 assert.equal(await page.getByRole('button',{name:'Upload and submit for manual review'}).isDisabled(),true);
 await page.frameLocator('iframe[title="Publishing preview"]').getByRole('heading',{name:'Publishing preview'}).waitFor();
 await page.getByRole('button',{name:'Confirm preview and lock upload package'}).click();
 await page.getByText(/Validated upload package is locked/).waitFor();
 await page.getByRole('button',{name:'Capture cover'}).click();
 const frameDownload=page.getByRole('link',{name:'Download captured frame'});
 await frameDownload.waitFor();
 assert.equal(await frameDownload.getAttribute('download'),'template-frame.png');
 await page.getByText('At 1.5 s',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Upload and submit for manual review'}).press('Enter');
 await page.getByText('Submission reply was lost',{exact:true}).waitFor();
 await page.reload();
 await page.getByRole('button',{name:'Resume the same submission'}).click();
 const leaveHint='You can leave this page and wait for the review notification.';
 await previewRail.getByRole('status').filter({hasText:'The package is uploaded.'}).filter({hasText:leaveHint}).waitFor();
 const capturedFrame=previewRail.locator('.publish-captured-frame');
 assert.equal(await capturedFrame.evaluate(element=>getComputedStyle(element).borderBlockStartWidth),'0px');
 awaitingReview=true;
 await previewRail.getByRole('button',{name:'Refresh status'}).click();
 const awaitingStatus=previewRail.getByRole('status').filter({hasText:'System checks passed.'}).filter({hasText:leaveHint});
 await awaitingStatus.waitFor();
 assert.equal(await creatorApplication.count(),0);
 const localizedDraft=new URL(page.url());
 localizedDraft.searchParams.set('lang','zh-CN');
 await page.goto(localizedDraft.href);
 await previewRail.getByRole('status').filter({hasText:'您可以退出当前页面，等待审核通知。'}).waitFor();
 localizedDraft.searchParams.set('lang','en');
 await page.goto(localizedDraft.href);
 await awaitingStatus.waitFor();
 await licenseDisclosure.getByText('MIT',{exact:true}).waitFor();
 assert.equal(await license.isVisible(),false);
 await licenseDisclosure.press('Enter');
 assert.equal(await license.inputValue(),'MIT');
 assert.equal(await license.isDisabled(),true);
 assert.equal(attempts,2);
 reject=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await page.getByText('Credit the icon artwork.',{exact:true}).waitFor();
 assert.equal(await previewRail.getByText(leaveHint).count(),0);
 await page.getByRole('button',{name:'Back to publishing workspace'}).click();
 assert.equal(new URL(page.url()).searchParams.get('tab'),'publish');
 assert.equal(new URL(page.url()).searchParams.has('draft'),false);
 assert.equal(await page.getByRole('button',{name:'Open publishing copy'}).count(),0);
 await page.getByRole('button',{name:'Resume',exact:true}).click();
 await page.getByRole('button',{name:'Prepare a new version'}).click();
 await page.waitForURL('**/?*draft='+nextId+'*');
 await target.getByRole('option',{name:/My winter template/}).waitFor({state:'attached'});
 assert.equal(await target.inputValue(),templateId,'new version is preselected by title');
});
