import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeFixture,openBrowserPage,selectExportFormat} from './native-harness.mjs';

for(const diagnostic of [false,true])test(`Standard diagnostics collect complete frames with MH_PERF=${diagnostic?'1':'0'}`,{timeout:90000},async t=>{
 const f=await nativeFixture(t,`standard-performance-${diagnostic}`);f.env.MH_PERF=diagnostic?'1':'0';
 const opened=await f.standardProject('project',{
  config:{width:320,height:180,duration:2,fps:30},
  scene:`export default ({root})=>({async prepareFrame(time){await new Promise(resolve=>setTimeout(resolve,20));root.textContent='Frame '+time;},dispose(){root.replaceChildren();}});`,
 });
 const project=opened.directory;
 const {page}=await openBrowserPage(t,{args:['--mute-audio'],env:f.env,locale:'zh-CN',initScript:()=>{window.showSaveFilePicker=undefined;},url:opened.url});
 await page.waitForSelector('main[data-preview-current="true"]');
 assert.equal(await page.locator('[data-telemetry-id="performance.open"]').count(),0);
 await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
 await page.locator('[data-project-menu-group="help"]').press('ArrowRight');
 const toggle=page.locator('[data-telemetry-id="topbar.performance"]');assert.equal(await toggle.getAttribute('aria-checked'),'false');
 assert(['⌘⌥⇧P','Ctrl+Alt+Shift+P'].includes(await toggle.locator('[data-slot="dropdown-menu-shortcut"]').textContent()));
 await toggle.click();
 await page.locator('[data-telemetry-id="performance.open"]').waitFor();
 await f.run('studio','seek','0.5','--project',project);
 await page.getByRole('button',{name:'性能诊断',exact:true}).click();
 assert(await page.getByText(/Standard 场景/).isVisible());
 await page.getByRole('button',{name:'从当前位置采样',exact:true}).click();
 await page.waitForTimeout(1800);
 await page.getByRole('button',{name:'性能诊断',exact:true}).click();
 await page.getByTestId('performance-report').waitFor();
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出 JSON',exact:true}).click();
 const file=join(f.root,'performance.json');await(await download).saveAs(file);const report=JSON.parse(await readFile(file,'utf8'));
 assert.equal(report.format,'MH_PERF_REPORT_V1');assert.equal(report.context.projectType,'standard');assert.equal(report.context.sampleStartTime,.5);
 assert(report.preview.ready>0&&report.preview.commits>0);assert(report.stages.some(row=>row.name==='standard.frame-wait'&&row.count>0));
 assert(report.wallSeconds<2);assert.match(report.notes,/Long tasks cover the Studio main thread/);
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){const output=process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR;await mkdir(output,{recursive:true});await writeFile(join(output,'standard-preview-performance.json'),JSON.stringify(report,null,2));await page.screenshot({path:join(output,'standard-performance-panel.png')});}
 await page.getByRole('tab',{name:'导出性能',exact:true}).click();
 await page.getByRole('switch',{name:'记录导出性能',exact:true}).click();
 await page.getByRole('button',{name:'打开导出',exact:true}).click();
 let captured;page.on('request',request=>{if(request.url().endsWith('/exports/start'))captured=request.postDataJSON();});
 await selectExportFormat(page,'png');
 await page.getByLabel('画面时间（秒）',{exact:true}).fill('0.5');
 await page.getByRole('button',{name:'开始导出',exact:true}).click();
 await page.getByRole('link',{name:'下载导出文件',exact:true}).waitFor();
 assert.equal(captured.recordPerformance,true);
 const artifact=await page.getByRole('link',{name:'下载导出文件',exact:true}).getAttribute('href');
 const reportUrl=new URL(artifact,opened.url).href.replace(/\/artifact$/,'/performance');
 const response=await fetch(reportUrl),measured=await response.json();
 assert.equal(response.status,200,JSON.stringify(measured));
 assert.equal(measured.format,'MH_EXPORT_PERFORMANCE_V1',JSON.stringify(measured));assert.equal(measured.status,'completed');assert.equal(measured.frames.length,1);
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR)await writeFile(join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,'standard-export-performance.json'),JSON.stringify(measured,null,2));
});
