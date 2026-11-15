import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const out=join(root,'bundle');
const report={capability:'D02',scope:'viewport backend and browser composition adapter; no new production UI controls',status:'running',steps:[]};let browser,server;
try{
 await build({configFile:false,logLevel:'error',build:{outDir:out,emptyOutDir:true,minify:false,rollupOptions:{input:resolve('products/cli/tests/fixtures/composition-viewport.tsx'),output:{entryFileNames:'viewport.js'}}}});
 server=createServer(async(req,res)=>{try{if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'});res.end('<html><body style="margin:0"><div id="viewport" style="position:absolute;left:40px;top:50px;width:800px;height:600px;overflow:hidden"><div id="plane" style="width:1600px;height:900px;transform-origin:0 0"></div></div><div id="output" style="position:absolute;left:0;top:800px"></div><script type="module" src="/viewport.js"></script></body></html>');}else if(req.url==='/viewport.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(await readFile(join(out,'viewport.js')));}else{res.writeHead(404);res.end();}}catch{res.writeHead(500);res.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});const page=await browser.newPage({viewport:{width:1200,height:1800},deviceScaleFactor:2});const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>Boolean(globalThis.viewportTest));
 const bounds=async selector=>page.locator(selector).boundingBox();const baseline=await bounds('#output [data-marker]');const dispatch=operation=>page.evaluate(operation=>globalThis.viewportTest.dispatch(operation),operation);
 const first=await bounds('#plane [data-marker]');assert.equal(first.x,440);assert.equal(first.y,250);
 await dispatch({type:'pan',delta:{x:80,y:-30}});let marker=await bounds('#plane [data-marker]');assert.equal(marker.x,520);assert.equal(marker.y,220);
 await dispatch({type:'fit',content:{x:0,y:0,width:1600,height:900},viewport:{width:800,height:600},padding:20});marker=await bounds('#plane [data-marker]');assert(Math.abs(marker.x-250)<.01);assert(Math.abs(marker.y-231.25)<.01);
 const anchor={x:300,y:250},beforeAnchor=await page.evaluate(point=>globalThis.viewportTest.at(point),anchor);await dispatch({type:'zoom',scale:.95,anchor});const afterAnchor=await page.evaluate(point=>globalThis.viewportTest.at(point),anchor);assert(Math.abs(beforeAnchor.x-afterAnchor.x)<1e-8);assert(Math.abs(beforeAnchor.y-afterAnchor.y)<1e-8);
 marker=await bounds('#plane [data-marker]');assert(Math.abs(marker.x-160)<.01);assert(Math.abs(marker.y-162.5)<.01);const roundtrip=await page.evaluate(()=>globalThis.viewportTest.roundtrip({x:400,y:200}));assert(Math.abs(roundtrip.x-400)<1e-8);assert(Math.abs(roundtrip.y-200)<1e-8);
 report.steps.push('exported viewport backend drives real CompositionView geometry: pan, padded fit and cursor-anchored zoom match CSS coordinates at devicePixelRatio 2');
 assert.deepEqual(await bounds('#output [data-marker]'),baseline);const check=await page.evaluate(()=>globalThis.viewportTest.check());assert.equal(check.unchanged,true);assert.equal(check.revision,0);assert.deepEqual(check.second.view,{x:0,y:0,scale:1});
 const snapshot=await page.evaluate(()=>globalThis.viewportTest.read());await assert.rejects(page.evaluate(()=>globalThis.viewportTest.dispatch({type:'pan',delta:{x:999,y:0}},0)),/changed/);assert.deepEqual(await page.evaluate(()=>globalThis.viewportTest.read()),snapshot);
 await page.screenshot({path:join(root,'viewport.png')});await dispatch({type:'reset'});assert.deepEqual(await bounds('#plane [data-marker]'),first);await page.evaluate(()=>globalThis.viewportTest.close());await assert.rejects(page.evaluate(()=>globalThis.viewportTest.read()),/closed/);
 report.steps.push('viewport state is session-local: document bytes/revision, independent output geometry and another viewer stay unchanged; stale writes fail, reset restores identity and closed sessions reject updates');
 assert.deepEqual(errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
