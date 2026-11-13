import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';

// Exercise real, separate browser event loops: directly calling onmessage while
// an async mock is held cannot expose targets queued before host-side coalescing.
for(const doubleBuffered of [false,true])test(`isolated Standard playback coalesces before transport and keeps controls responsive (doubleBuffered=${doubleBuffered})`,{timeout:45000},async t=>{
 const repository=fileURLToPath(new URL('../../../',import.meta.url));
 const temporary=join(repository,'.tmp/native-tests');await mkdir(temporary,{recursive:true});
 const directory=await mkdtemp(join(temporary,'preview-admission-')),tmp=join(directory,'tmp');await mkdir(tmp);
 const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:320,height:180,duration:12,fps:60};
 const compile=async contents=>(await build({stdin:{contents,resolveDir:repository,loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',define:{__MH_PERF__:'false'}})).outputFiles[0].text;
 const parent=await compile(`
  import {createStandardPreview} from './packages/core/src/standard/preview-client.ts';
  const config=${JSON.stringify(config)};
  const state={projectType:'standard',schema:config,buildId:'b',generation:'1',styles:[],sourceCurrent:true,document:{revision:1,settings:config,audio:[]}};
  const probe=window.probe={frames:[],requests:0,uiTicks:0,target:0,epoch:0};let raf=0;
  const preview=createStandardPreview(document.getElementById('stage'),location.origin+'/session',state,{
   presented(frame){probe.frames.push(frame);},failed(error){probe.error=String(error);}
  },{doubleBuffered:${doubleBuffered}});
  probe.request=time=>{probe.target=time;probe.requests++;preview.setTarget({time,epoch:probe.epoch,revision:1});};
  // RAF timestamps can precede performance.now() in the same rendering turn.
  // Start in the RAF clock so the fixture never submits a negative first time.
  probe.play=()=>{let origin;const start=probe.target;const tick=now=>{origin??=now;probe.request(Math.floor((start+(now-origin)/1000)*60)/60);raf=requestAnimationFrame(tick);};raf=requestAnimationFrame(tick);};
  probe.pause=()=>{cancelAnimationFrame(raf);return {target:probe.target,frames:probe.frames.length,requests:probe.requests,uiTicks:probe.uiTicks};};
  probe.seek=time=>{cancelAnimationFrame(raf);preview.invalidate(++probe.epoch);probe.request(time);};
  setInterval(()=>{document.getElementById('heartbeat').textContent=String(++probe.uiTicks);},20);probe.request(0);
 `);
 const child=await compile(`import {mountStandardPreview} from './packages/core/src/standard/preview-host.ts';mountStandardPreview({config:${JSON.stringify(config)},buildId:'b'});`);
 const server=createServer((request,response)=>{
  const path=new URL(request.url,'http://localhost').pathname;
  response.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':'text/html');
  if(path==='/parent.js')response.end(parent);
  else if(path==='/child.js')response.end(child);
  else if(path==='/session/build/1/frame.js')response.end(`
   const root=document.getElementById('root');window.__mhStandard={async prepareFrame(time){
    const start=performance.now();while(performance.now()-start<45){}root.dataset.time=String(time);
   },async dispose(){root.replaceChildren();}};
  `);
  else if(path==='/session/preview/1')response.end(`<!doctype html><meta name="mh-base" content="/session"><meta name="mh-parent-origin" content="http://127.0.0.1:${server.address().port}"><div id="root"></div><script type="module" src="/child.js"></script>`);
  else if(path==='/')response.end('<!doctype html><output id="heartbeat"></output><div id="stage"></div><script type="module" src="/parent.js"></script>');
  else{response.statusCode=404;response.end();}
 });
 let browser;
 t.after(async()=>{try{await browser?.close();}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true,maxRetries:5});}});
 // Listen on both loopback families so localhost and 127.0.0.1 can share the
 // same test host while Chrome isolates their schemeful sites.
 await new Promise(resolve=>server.listen(0,resolve));
 browser=await chromium.launchPersistentContext(join(directory,'browser'),{
  executablePath:findBrowserExecutable(),headless:true,viewport:{width:1100,height:750},env:{...process.env,TMPDIR:tmp},
  args:['--mute-audio','--disable-background-timer-throttling','--disable-renderer-backgrounding'],
 });
 const page=browser.pages()[0],errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(`http://127.0.0.1:${server.address().port}/`);
 await page.waitForFunction(()=>window.probe?.frames.length>0||window.probe?.error);
 assert.equal(await page.evaluate(()=>probe.error),undefined);
 assert.equal(new URL(await page.locator('iframe[data-mh-preview]').getAttribute('src')).hostname,'localhost');
 const before=await page.evaluate(()=>{const count=probe.uiTicks;probe.play();return count;});
 await page.waitForTimeout(1200);
 const paused=await page.evaluate(()=>probe.pause());
 assert.deepEqual(errors,[]);
 await page.waitForFunction(()=>probe.frames.at(-1)?.time===probe.target||probe.error);
 const after=await page.evaluate(()=>({frames:probe.frames.length,last:probe.frames.at(-1),error:probe.error}));
 assert.equal(after.error,undefined);
 assert(paused.uiTicks-before>10,'Parent controls continue running during heavy isolated scene work');
 assert(paused.requests>paused.frames+2,'The test must overload rendering with newer playback targets');
 assert(after.frames-paused.frames<=2,`Pause must finish only active work and the latest target, received ${after.frames-paused.frames} frames`);
 assert.equal(after.last.time,paused.target);
 assert.equal(await page.frameLocator('iframe[data-mh-preview]').locator('iframe').count(),doubleBuffered?2:1);
 const count=await page.evaluate(()=>{const count=probe.frames.length;probe.request(3);probe.request(4);probe.seek(9.125);return count;});
 await page.waitForFunction(()=>probe.frames.at(-1)?.time===9.125||probe.error);
 assert.deepEqual(await page.evaluate(count=>probe.frames.slice(count).map(frame=>frame.time),count),[9.125],'Obsolete work settles transport without publishing or stranding the final seek');
 assert.deepEqual(errors,[]);
});
