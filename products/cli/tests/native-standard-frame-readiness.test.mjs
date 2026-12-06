import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {extname,join} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';

test('Standard waits for visible images, tolerates unused DOM placeholders, and reports decode failures', {timeout:30000}, async t=>{
  const built=await build({entryPoints:[fileURLToPath(new URL('../../../packages/core/src/standard/scene.ts',import.meta.url))],bundle:true,format:'iife',globalName:'sceneRuntime',write:false,platform:'browser'});
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();await page.setContent('<div id="root"></div>');await page.addScriptTag({content:built.outputFiles[0].text});
  await page.evaluate(async()=>{
    const root=document.querySelector('#root');
    root.innerHTML='<h1>Title</h1><img hidden><img><div style="display:none"><img src="data:image/png,invalid"></div><img style="visibility:hidden" src="data:image/png,invalid">';
    window.scene=await sceneRuntime.mountScene({config:{width:320,height:180,duration:3},createScene:()=>({prepareFrame(){},dispose(){}})},root,1);
    await scene.prepareFrame(0);
  });
  const failure=await page.evaluate(async()=>{
    document.querySelector('img[style]').style.visibility='visible';
    try{await scene.prepareFrame(1);return null;}catch(error){return error.name;}
  });
  assert.equal(failure,'EncodingError');
  const pictureFailure=await page.evaluate(async()=>{
    document.querySelector('#root').innerHTML='<picture><source srcset="data:image/png,invalid"><img></picture>';
    try{await scene.prepareFrame(1);return null;}catch(error){return error.name;}
  });
  assert.equal(pictureFailure,'EncodingError');
  for(const picture of [false,true]) {
  let release,arrived;
  const held=new Promise(resolve=>release=resolve),requested=new Promise(resolve=>arrived=resolve);
  await page.route('http://image.test/frame.svg?picture='+picture,async route=>{arrived();await held;await route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>'});});
  const preparing=page.evaluate(async picture=>{
    const root=document.querySelector('#root');const url='http://image.test/frame.svg?picture='+picture;
    root.innerHTML=picture?`<picture><source srcset="${url}"><img></picture>`:`<img src="${url}">`;
    window.frameReady=false;await scene.prepareFrame(2);window.frameReady=true;
    return root.querySelector('img').naturalWidth;
  },picture);
  await requested;
  assert.equal(await page.evaluate(()=>window.frameReady),false,'visible image readiness must await the actual image');
  release();assert.equal(await preparing,20);
  }
  await page.evaluate(()=>scene.dispose());
});

test('Standard module initialization waits for top-level await and disposes cancelled setup', {timeout:90000},async t=>{
  const repo=fileURLToPath(new URL('../../../',import.meta.url)),temporary=join(repo,'.tmp');
  await mkdir(temporary,{recursive:true});
  const directory=await mkdtemp(join(temporary,'mh-standard-module-ready-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  // Compile the actual builder source without rewriting shared package dist.
  const builder=await build({entryPoints:[join(repo,'packages/builder/src/standard.ts')],bundle:true,format:'esm',platform:'node',external:['vite','typescript'],write:false});
  const builderEntry=join(directory,'builder.mjs');await writeFile(builderEntry,builder.outputFiles[0].text);
  const {buildStandardProject}=await import(pathToFileURL(builderEntry).href);
  const project=join(directory,'project'),output=join(directory,'build');await mkdir(project);
  const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:160,height:90,duration:2,fps:30};
  await writeFile(join(project,'mh.json'),JSON.stringify(config));
  await writeFile(join(project,'scene.js'),`
const scenario=parent.__scenario;
if(scenario==='reject') await Promise.reject(new Error('author-module-rejected'));
if(scenario==='module-remove'){parent.moduleWaiting=true;await parent.setupGate;}
else if(scenario.startsWith('module-')) await fetch('http://mh.test/gate/'+scenario);
export default async ({root})=>{
  parent.mountEvents.push('factory');
  if(scenario==='factory-cancel') await fetch('http://mh.test/gate/'+scenario);
  if(scenario==='factory-remove'){parent.moduleWaiting=true;await parent.setupGate;}
  root.textContent='ready';
  return {prepareFrame(time){root.dataset.time=String(time)},dispose(){parent.mountEvents.push('dispose')}};
};`);
  const compiled=await buildStandardProject({projectRoot:project,directory:output,config,hostEntries:{
    frame:join(repo,'products/cli/node/standard/frame.ts'),execution:join(repo,'products/cli/node/standard/execution.ts'),
  }});
  const viewport=await build({entryPoints:[join(repo,'packages/core/src/standard/viewport.ts')],bundle:true,format:'iife',globalName:'viewportRuntime',platform:'browser',write:false});
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const context=await browser.newContext(),gates=new Map();
  await context.route('http://mh.test/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path.startsWith('/gate/')){
      const gate=gates.get(path.slice('/gate/'.length));gate.arrived();await gate.held;
      await route.fulfill({contentType:'text/plain',body:'ready'}).catch(()=>{});return;
    }
    if(path.startsWith('/build/1/')){
      const file=join(output,path.slice('/build/1/'.length));
      await route.fulfill({contentType:extname(file)==='.css'?'text/css':extname(file)==='.js'?'text/javascript':'application/json',body:await readFile(file)});return;
    }
    if(path==='/api/candidates/test'){
      await route.fulfill({json:{buildId:compiled.buildId,document:{revision:0},times:[0]}});return;
    }
    if(path==='/execution'){
      await route.fulfill({contentType:'text/html',body:`<!doctype html><body><meta name="mh-api" content="http://mh.test/api"><meta name="mh-candidate" content="test"><div id="root"></div><script>window.__scenario='module-execution';window.mountEvents=[];</script><script type="module" src="/build/1/execution.js"></script>`});return;
    }
    await route.fulfill({contentType:'text/html',body:'<!doctype html><body><div id="root"></div>'});
  });
  const gateFor=name=>{
    let release,arrived;
    const gate={held:new Promise(resolve=>release=resolve),requested:new Promise(resolve=>arrived=resolve),release:()=>release(),arrived:()=>arrived()};
    gates.set(name,gate);return gate;
  };
  for(const scenario of ['module-success','reject','module-cancel','factory-cancel','module-remove','factory-remove']){
    await t.test(scenario,async()=>{
      const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
      const removed=scenario.endsWith('-remove');
      const gate=scenario==='reject'||removed?undefined:gateFor(scenario);
      try{
        await page.goto('http://mh.test/');await page.addScriptTag({content:viewport.outputFiles[0].text});
        await page.evaluate(({scenario,config,buildId})=>{
          window.__scenario=scenario;window.mountEvents=[];window.frameLoaded=false;window.outcome={status:'pending'};
          window.setupGate=new Promise(resolve=>window.releaseSetup=resolve);
          window.viewport=viewportRuntime.createStandardViewport(document.querySelector('#root'),'http://mh.test',{
            schema:config,buildId,generation:'1',styles:[],sourceCurrent:true,
            document:{revision:0,settings:config,audio:[]},
          });
          window.work=viewport.prepareFrame(0).then(()=>window.outcome={status:'success'},error=>window.outcome={status:'error',message:error.message});
          const frame=document.querySelector('iframe');window.sceneFrame=frame.contentWindow;
          frame.addEventListener('load',()=>window.frameLoaded=true);
        },{scenario,config,buildId:compiled.buildId});
        if(gate||removed){
          if(removed)await page.waitForFunction(()=>window.moduleWaiting);
          else await gate.requested;
          await page.waitForFunction(()=>window.frameLoaded);
          assert.deepEqual(await page.evaluate(()=>({published:!!sceneFrame.__mhMount,status:outcome.status})),{published:true,status:'pending'},'load must not turn a pending module/factory into an initialized scene');
          if(removed)await page.evaluate(async()=>{
            sceneFrame.addEventListener('pagehide',()=>window.frameHidden=true,{once:true});
            await viewport.dispose();
          });
          else if(scenario.endsWith('-cancel'))await page.evaluate(()=>sceneFrame.dispatchEvent(new sceneFrame.Event('pagehide')));
          if(removed){
            const hidden=await page.evaluate(async()=>{
              window.releaseSetup();
              // A detached frame may stop running promise continuations. Do not
              // await its abandoned promise; the owning viewport must settle.
              await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
              return window.frameHidden;
            });
            assert.equal(hidden,true,'removal must synchronously retire the pending scene');
          }else gate.release();
        }
        await page.waitForFunction(()=>window.outcome.status!=='pending');
        const result=await page.evaluate(()=>({outcome:window.outcome,events:window.mountEvents,visible:[...document.querySelectorAll('iframe')].some(frame=>frame.style.opacity==='1')}));
        if(scenario==='module-success'){
          assert.equal(result.outcome.status,'success');assert.equal(result.visible,true);assert.deepEqual(result.events,['factory']);
        }else{
          assert.equal(result.outcome.status,'error');assert.equal(result.visible,false);
          assert.match(result.outcome.message,scenario==='reject'?/author-module-rejected/:removed?/Viewport was disposed/:/initialization was cancelled/);
          assert.deepEqual(result.events,scenario==='factory-cancel'?['factory','dispose']:scenario==='factory-remove'?['factory']:[]);
        }
        await page.evaluate(()=>viewport.dispose());assert.deepEqual(errors,[],'rejected readiness is owned, not an unhandled rejection');
      }finally{gate?.release();await page.close();}
    });
  }
  await t.test('execution uses the same readiness promise',async()=>{
    const gate=gateFor('module-execution'),page=await context.newPage();
    try{
      await page.goto('http://mh.test/execution');await gate.requested;
      assert.equal(await page.evaluate(()=>!!window.__mhMount),true);
      gate.release();const result=await page.evaluate(()=>window.__mhMount);
      assert.equal(result.buildId,compiled.buildId);assert.deepEqual(result.times,[0]);
      assert.deepEqual(await page.evaluate(()=>window.mountEvents),['factory','dispose']);
    }finally{gate.release();await page.close();}
  });
});
