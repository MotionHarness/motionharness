import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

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
 const templateId='2ed196eb-23da-4d2b-8343-61dd17c93270', currentVersionId='27fa56e8-9547-4aa0-9888-c973e3acd3be';
 const version={templateId,state:'published',sourceSha256,manifestSha256,id:'d4c93723-81e5-405d-9031-fb5a207332f3',version:1,title:'Pinned snow',description:'Snow scene',license:'CC BY 4.0',attribution:'Author',projectType:'standard'};
 const template={id:templateId,currentVersionId,coverUrl:'https://static.example.org/cover.png',version:{...version,id:currentVersionId,version:2,title:'Newest snow'}};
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
   case 'hub/template-version': assert.equal(body.versionId,String(version.version));return route.fulfill({json:{...version,coverUrl:template.coverUrl}});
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
   case 'hub/import':imports++;assert.match(body.link,new RegExp('\\?version='+version.version+'$'));assert.equal(body.credentialId,'credential-b');
    assert.equal(body.directory,'/independent/new-project');
    return route.fulfill({json:{directory:body.directory,openError:'Simulated Studio launch failure'}});
   default:return route.continue();
  }
 });
 await page.goto(home.url+'?tab=community&lang=en');
 await page.getByRole('link',{name:/Newest snow/}).click();
 await page.getByRole('heading',{name:'Newest snow'}).waitFor();
 await page.goBack();
 await page.getByRole('link',{name:/Newest snow/}).waitFor();
 await page.goto(home.url+'?tab=community&template='+templateId+'&version='+version.version+'&lang=en');
 await page.getByRole('heading',{name:version.title}).waitFor();
 await page.getByRole('textbox',{name:'What would you like to change?'}).fill('Make the snow quieter.');
 await page.getByRole('button',{name:'Copy for Agent',exact:true}).click();
 assert.match(await page.evaluate(()=>window.copied),new RegExp('https://motionharness\\.top/templates/t/'+template.id+'/?\\?version='+version.version+'\\b'));
 assert.match(await page.evaluate(()=>window.copied),/mh hub import/);
 assert.match(await page.evaluate(()=>window.copied),/Make the snow quieter/);
 assert.equal(imports+downloads,0);
 await page.reload();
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

test('Studio resumes the same frozen draft after a lost submission reply',{timeout:120000},async t=>{
 const fixture=await nativeFixture(t,'studio-publication-ui');
 const home=await fixture.run('studio','home','--no-browser');
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
 const context=await browser.newContext({locale:'en-US'});
 const page=await context.newPage();
 const id='7db79770-e39c-4668-93ca-dfff361ae358', nextId='27ea58d5-fa21-4798-8d64-4d95138be56d';
 const owner='creator', templateId='813d2b74-93e1-4e97-982f-8c25a4f0fb4a', otherTemplate='2812ffee-eda5-4947-9961-e3714267c8fc';
 let accountId=owner, credential='creator-device', failChoices=false;
 let metadata={title:'Winter package',description:'',license:'CC BY 4.0',attribution:'',externalSourceUrl:'https://github.com/example/example'};
 let draft={id,revision:1,metadata,source:'/original/project',directory:'/managed/publishing-copy',sourceChanged:false,
  inspection:{originalPackageBytes:2500000,packageBytes:2170000,limitBytes:3000000,items:[{path:'assets/snow.png',name:'snow.png',kind:'image',bytes:123}]}};
 let attempts=0, creates=0, replacements=0;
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
   case 'publish/list':return json(route,{items:[]});
   case 'project/pick-path':
    assert(['file','vmg','directory'].includes(body.kind));
    return json(route,{path:body.kind==='file'?'/selected/new snow.png':body.kind==='vmg'?'/selected/source.vmg':null});
   case 'publish/create':
    if(creates++===0){assert.equal(body.source,'/selected/source.vmg');return json(route,draft);}
    assert.equal(body.source,'/original/project');
    draft={id:nextId,revision:1,metadata:{...metadata,templateId:null},source:'/original/project',directory:'/managed/next-copy',sourceChanged:false};
    return json(route,draft);
   case 'publish/preferences':assert.equal(body.preferences.replacements['assets/snow.png'],'/selected/new snow.png');return json(route,draft);
   case 'publish/process':
    assert.deepEqual(body.items,[{path:'assets/snow.png',action:'replace',source:'/selected/new snow.png'}]);
    replacements++;return json(route,draft);
   case 'publish/status':
    assert.equal(body.accountId,owner);assert.equal(body.credentialId,credential);
    draft={...draft,submission:{...draft.submission,state:'published',version:3}};
    return json(route,draft);
   case 'publish/metadata':
    assert.equal(body.revision,draft.revision);
    metadata=body.metadata;assert.equal(metadata.externalSourceUrl,null);assert.equal(metadata.templateId,templateId);
    draft={...draft,revision:draft.revision+1,metadata};
    return json(route,draft);
   case 'publish/preview':
    assert.equal(body.revision,draft.revision);
    draft={...draft,verification:{revision:draft.revision,packageBytes:2170000,sha256:'abc'},evidenceUrl:new URL('sample-frames',home.url).href};
    return json(route,{...draft,studioUrl:new URL('sample-preview',home.url).href});
   case 'publish/freeze':
    assert.equal(body.revision,draft.revision);
    assert.equal(draft.verification.revision,body.revision);
    draft={...draft,frozen:{revision:body.revision,packageBytes:2170000,sha256:'abc'}};
    return json(route,draft);
   case 'publish/submit':
    assert.equal(body.revision,draft.frozen.revision);assert.equal(body.accountId,owner);assert.equal(body.credentialId,credential);
    attempts++;
    if(attempts===1){
     draft={...draft,submissionAttempt:{owner,state:'pending'}};
     return route.fulfill({status:503,json:{error:'Submission reply was lost'}});
    }
    assert.equal(draft.submissionAttempt.state,'pending');
    draft={...draft,submissionAttempt:{owner,state:'accepted'},submission:{id,templateId,state:'pending_review'}};
    return json(route,draft);
   default:
    if(url.pathname.endsWith('sample-preview'))return route.fulfill({contentType:'text/html',body:'<h1>Reopened preview</h1>'});
    return route.continue();
  }
 });
 await page.goto(home.url+'?tab=publish&lang=en');
 const create=page.getByRole('button',{name:'Create and inspect publishing copy'});
 await page.getByRole('button',{name:'Choose project folder…'}).click();
 await page.getByRole('button',{name:'Choose project folder…'}).waitFor();
 assert.equal(await create.isDisabled(),true);
 await page.getByRole('button',{name:'Choose .vmg file…'}).click();
 await page.getByText('/selected/source.vmg',{exact:true}).waitFor();
 assert.equal(creates,0);
 await create.click();
 await page.getByRole('heading',{name:'Winter package'}).waitFor();
 await page.getByRole('button',{name:'Choose replacement file for snow.png'}).click();
 await page.getByText('/selected/new snow.png',{exact:true}).waitFor();
 assert.equal(replacements,0);
 const processed=page.waitForResponse('**/api/publish/process');
 await page.getByRole('button',{name:'Replace',exact:true}).click();
 await processed;
 assert.equal(replacements,1);
 const target=page.getByRole('combobox',{name:'Submission type'});
 await target.getByRole('option',{name:/My winter template/}).waitFor({state:'attached'});
 assert.equal(await target.getByRole('option',{name:/Old title/}).count(),0);
 await target.selectOption(templateId);
 assert.equal(await page.getByRole('textbox',{name:'External source link (optional)'}).isDisabled(),true);
 await page.getByRole('button',{name:'Clear the draft’s external link'}).click();
 await page.getByRole('button',{name:'Save submission details'}).click();
 await page.getByText('Submission details saved.',{exact:true}).waitFor();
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
 await page.getByRole('button',{name:'Open publishing copy preview'}).click();
 await page.getByRole('link',{name:'View validation frames'}).waitFor();
 await page.getByRole('button',{name:'Confirm preview and lock upload package'}).click();
 await page.getByText(/Validated upload package is locked/).waitFor();
 await page.getByRole('button',{name:'Upload and submit for manual review'}).click();
 await page.getByText('Submission reply was lost',{exact:true}).waitFor();
 await page.reload();
 await page.getByRole('button',{name:'Resume the same submission'}).click();
 await page.getByText('Awaiting review',{exact:true}).waitFor();
 assert.equal(attempts,2);
 await page.getByRole('button',{name:'Refresh status'}).click();
 await page.getByRole('button',{name:'Prepare a new version from the original'}).click();
 await page.waitForURL('**/?*draft='+nextId+'*');
 await target.getByRole('option',{name:/My winter template/}).waitFor({state:'attached'});
 assert.equal(await target.inputValue(),templateId,'new version is preselected by title');
});
