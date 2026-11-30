import { writeTestProject } from './test-project.mjs';
import { nativeEnvironment } from './fixtures/native-environment.mjs';
import { spawn } from 'node:child_process';
import { nodeCommand } from '../../../scripts/node-command.mjs';
import { cp, mkdtemp, mkdir, stat, writeFile, rm } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const binary=process.env.MH_NATIVE_TEST_BINARY||fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url)),sdk=process.env.MH_NATIVE_TEST_SDK||fileURLToPath(new URL('../../sdk',import.meta.url));
export function execute(program,args,env,cwd){return new Promise((resolve,reject)=>{
  const invocation=nodeCommand(program,args,{env});
  const child=spawn(invocation.program,invocation.args,{env,cwd,windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
  child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.on('data',bytes=>stderr+=bytes);
  child.once('error',reject);child.once('exit',code=>{
    if(code===0){resolve(stdout);return;}
    let diagnostic=stderr;
    try{const value=JSON.parse(stderr);if(typeof value.error==='string')diagnostic=`${value.error}\n${stderr}`;}catch{}
    reject(Object.assign(new Error(`${program} ${args[0]??''} (${code}): ${diagnostic}\n${stdout}`),{code,stdout,stderr}));
  });
});}
export async function selectExportFormat(page,format) {
  await page.locator('[data-telemetry-id="export.format"]').click();
  await page.locator(`[data-telemetry-id="export.format.${format}"]`).click();
}
export async function nativeFixture(t,name,options){
  const temporary=fileURLToPath(new URL('../../../.tmp/native-tests/',import.meta.url));
  await mkdir(temporary,{recursive:true});
  const root=await mkdtemp(join(temporary,`mh-native-${name}-`));
  // pnpm may chmod/hardlink file: dependencies. Never give it an SDK directory
  // inside an installed host's immutable resource cache.
  let fixtureSdk=sdk;
  if(process.env.MH_NATIVE_TEST_SDK){
    const directory=(await stat(sdk)).isDirectory();
    fixtureSdk=join(root,directory?'sdk':'sdk.tgz');await cp(sdk,fixtureSdk,{recursive:directory});
  }
  const dependencies=await nativeEnvironment(root,options);
  const env={...dependencies.env,MH_DAEMON_DIR:join(root,'daemon'),MH_DEVICE_LIBRARY_PATH:join(root,'device-assets'),MH_TELEMETRY_DATA_DIR:join(root,'telemetry'),MH_TELEMETRY_ENDPOINT:'',MH_TRASH_DIR:join(root,'trash')};
  const runCli=async(...args)=>JSON.parse(await execute(binary,args,env));
  // Most tests exercise a local project session interchangeably with the
  // browser's session APIs, not the public CLI open receipt.
  const run=async(...args)=>{
    if(args[0]!=='open')return runCli(...args);
    const receipt=await runCli(...(args.includes('--local-only') ? args : [...args,'--local-only']));
    return {...receipt,url:receipt.urls[0]};
  };
  t.after(async()=>{try{
    await run('daemon','stop');
    if(env.MH_TELEMETRY_ENDPOINT) await execute(binary,['--internal-telemetry-upload'],env);
  }finally{try{
    if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){
      const log=join(env.MH_DAEMON_DIR,'daemon.log');
      await mkdir(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,{recursive:true});
      await cp(log,join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,name+'.log')).catch(error=>{if(error.code!=='ENOENT')throw error;});
    }
    await dependencies.close();}finally{await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}}});
  async function project(name,source,files={}){
    const directory=join(root,name);await run("new", directory, '--type', 'pro', '--sdk', `file:${relative(directory,fixtureSdk).replaceAll('\\','/')}`, "--no-install");
    if(!source) await writeTestProject(directory);
    if(source){await writeFile(join(directory,'src/project.tsx'),source);await writeFile(join(directory,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));}
    for(const [path,bytes] of Object.entries(files)){const target=join(directory,path);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes);}
    await execute('pnpm',['install','--ignore-workspace','--ignore-scripts'],env,directory);
    return {directory,...await run("open", directory)};
  }
  async function until(check,label,timeout=30000){const deadline=Date.now()+timeout;while(Date.now()<deadline){const result=await check();if(result)return result;await new Promise(resolve=>setTimeout(resolve,50));}throw new Error(`Timed out: ${label}`);}
  return {root,env,run,runCli,project,until};
}
