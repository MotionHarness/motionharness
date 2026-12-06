import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { createVerifier } from './verification-harness.mjs';
import { seekTime } from './native-verification-ui.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'D04-Studio',scope:'existing Studio playback uses the shared controller; no new UI; new UI deferred',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
try{
 await prepareProject(root,project);
 await writeFile(join(project,'src/project.tsx'),`import {defineComponent,defineComposition,useTime} from '@motionharness/sdk';const Root=defineComponent({id:'root',parameters:{},component(){const time=useTime();return <div data-testid="time" data-time={time} style={{width:300,height:100,background:'#123'}}/>}});export default defineComposition({id:'playback',component:Root,width:300,height:100,fps:30,duration:2});`);await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 const before=await readFile(join(project,'document.json'),'utf8');browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);
 const transport=page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]');
 await transport.click();await until(async()=>Number(await page.locator('[data-mh-preview-buffer="visible"]').getByTestId('time').getAttribute('data-time'))>.05,'MotionHarness playback advanced');await transport.click();const paused=Number(await page.getByLabel('Time (seconds)',{exact:true}).inputValue());await page.waitForTimeout(200);assert.equal(Number(await page.getByLabel('Time (seconds)',{exact:true}).inputValue()),paused);
 await seekTime(page,session,2);await transport.click();await until(async()=>{const t=Number(await page.locator('[data-mh-preview-buffer="visible"]').getByTestId('time').getAttribute('data-time'));return t>0&&t<1;},'play restarts at composition start');await transport.click();
 await seekTime(page,session,1.95);await transport.click();await until(async()=>{const t=Number(await page.getByLabel('Time (seconds)',{exact:true}).inputValue());return t>0&&t<1;},'playback wraps at composition end');assert.match(await transport.getAttribute('aria-label'),/Pause|暂停/);await transport.click();
 assert.equal(await readFile(join(project,'document.json'),'utf8'),before);await page.screenshot({path:join(root,'studio.png')});report.steps.push('existing Studio controls drive actual MotionHarness time through the shared playback controller; pause holds, play at the end restarts and full-composition playback wraps without changing saved data');assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
