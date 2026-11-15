import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const out=join(root,'bundle');
const report={capability:'D04',scope:'full-composition repeating preview and actual CompositionView adapter',status:'running',steps:[]};let browser,server;
try{
 await build({configFile:false,logLevel:'error',build:{outDir:out,emptyOutDir:true,minify:false,rollupOptions:{input:resolve('products/cli/tests/fixtures/composition-playback.tsx'),output:{entryFileNames:'playback.js'}}}});
 server=createServer(async(req,res)=>{try{if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'});res.end('<body style="margin:0"><div id="scene" style="position:relative;width:400px;height:100px;background:#123"></div><script type="module" src="/playback.js"></script>');}else if(req.url==='/playback.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(await readFile(join(out,'playback.js')));}else{res.writeHead(404);res.end();}}catch{res.writeHead(500);res.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});const page=await browser.newPage({viewport:{width:800,height:400},deviceScaleFactor:2});const errors=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>Boolean(globalThis.playbackTest));
 const dispatch=operation=>page.evaluate(operation=>globalThis.playbackTest.dispatch(operation),operation);const position=async x=>assert(Math.abs(Number(await page.getByTestId('point').getAttribute('data-x'))-x)<1e-6);
 await dispatch({type:'play'});await position(0);await dispatch({type:'advance',seconds:.25});await position(25);await dispatch({type:'advance',seconds:2.75});await position(0);await dispatch({type:'advance',seconds:7.5});await position(150);
 const before=await page.evaluate(()=>globalThis.playbackTest.read());await page.evaluate(()=>globalThis.playbackTest.fps(60));assert.deepEqual(await page.evaluate(()=>globalThis.playbackTest.read()),before);await position(150);
 await dispatch({type:'pause'});await dispatch({type:'advance',seconds:30});await position(150);await dispatch({type:'seek',time:3});await position(300);await dispatch({type:'play'});await position(0);await dispatch({type:'advance',seconds:3.25});await position(25);assert.equal((await page.evaluate(()=>globalThis.playbackTest.read())).view.playing,true);
 report.steps.push('actual CompositionView follows full-composition playback, exact-boundary wrap, multiple-cycle overshoot and explicit pause; changing render FPS preserves seconds and playback state');
 const current=await page.evaluate(()=>globalThis.playbackTest.read());await assert.rejects(page.evaluate(()=>globalThis.playbackTest.dispatch({type:'range',range:{start:1,end:.5}})),/Unknown playback/);assert.deepEqual(await page.evaluate(()=>globalThis.playbackTest.read()),current);await assert.rejects(page.evaluate(()=>globalThis.playbackTest.dispatch({type:'play'},0)),/changed/);
 const check=await page.evaluate(()=>globalThis.playbackTest.check());assert(check.unchanged);assert.equal(check.other.view.time,0);assert.equal('range' in check.other.view,false);await page.screenshot({path:join(root,'playback.png')});await page.evaluate(()=>globalThis.playbackTest.close());await assert.rejects(page.evaluate(()=>globalThis.playbackTest.read()),/closed/);
 report.steps.push('preview operations do not change project/keyframe data or other viewers; removed range operations, stale revisions and closed sessions reject');assert.deepEqual(errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
