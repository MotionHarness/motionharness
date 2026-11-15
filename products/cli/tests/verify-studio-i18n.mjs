import {seekTime} from './native-verification-ui.mjs';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { createVerifier } from './verification-harness.mjs';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'D08',scope:'locale foundation and real Studio initialization; full UI translation deferred',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
try{
 await prepareProject(root,project);await cp('products/cli/tests/fixtures/managed-gpu-project.tsx',join(project,'src/project.tsx'));await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});const context=await browser.newContext({viewport:{width:1280,height:900}});page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);await seekTime(page,session,.5);await until(async()=>await page.locator('[data-mh-preview-buffer="visible"] canvas[data-mh-gpu-device]').count()===2,'GPU output ready');const devices=await page.locator('[data-mh-preview-buffer="visible"] canvas[data-mh-gpu-device]').evaluateAll(canvases=>canvases.map(canvas=>canvas.dataset.mhGpuDevice));assert.equal(devices[0],devices[1]);


 const original=await readFile(join(project,'document.json'),'utf8');
 await page.goto(session.url+'?lang=zh-CN');await until(async()=>await page.locator('html').getAttribute('lang')==='zh-CN','URL preference');assert.equal(await page.locator('html').getAttribute('lang'),'zh-CN');assert.equal(await page.evaluate(()=>localStorage.getItem('mh.ui.locale')),'zh-CN');
 const second=await page.context().newPage();await second.goto(session.url);await until(async()=>await second.locator('html').getAttribute('lang')==='zh-CN','saved preference');
 await page.evaluate(()=>localStorage.setItem('mh.ui.locale','en'));await until(async()=>await second.locator('html').getAttribute('lang')==='en','cross-tab language notification');
 await page.reload();await until(async()=>await page.locator('html').getAttribute('lang')==='zh-CN','URL priority');
 await until(async()=>await second.locator('html').getAttribute('lang')==='zh-CN','URL preference shared');
 await second.reload();await until(async()=>await second.locator('html').getAttribute('lang')==='zh-CN','preference survives reopen');
 assert.equal(await readFile(join(project,'document.json'),'utf8'),original);
 report.steps.push('actual Studio initializes language; URL overrides persisted/browser preference, writes only local preference, updates sibling tabs and survives reload; document bytes unchanged');
 const isolated=await browser.newContext({locale:'en-US'});const third=await isolated.newPage();await third.goto(session.url+'?lang=invalid');await until(async()=>await third.locator('html').getAttribute('lang')==='en','browser fallback');await isolated.close();await second.close();
 report.steps.push('a separate browser context uses its browser language when URL locale is unsupported; no new language UI or full text migration claimed');report.status='passed';assert.deepEqual(report.errors,[]);
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
