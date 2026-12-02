// Copied outside the npm installation before the original executable exits.
import { spawn } from 'node:child_process';
import { readFile, writeFile, rm, realpath, open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
const request=JSON.parse(await readFile(process.argv[2],'utf8'));
const {prefix,root,packageJson,latest,summary,json,timeoutSeconds,channel}=request;
const registryArgs=typeof channel?.registry==='string'&&channel.registry.length>0?['--registry',channel.registry]:[];
const isPrerelease=value=>value.split('+')[0].includes('-');
let lock, installedStarted=false, interrupted=false, activeChild;
const deadline=Date.now()+timeoutSeconds*1000;
const env={...process.env};delete env.MH_WINDOWS_UPDATE_REQUEST;
const npmScript=join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
const interrupt=()=>{interrupted=true;activeChild?.kill();};
process.on('SIGINT',interrupt);process.on('SIGTERM',interrupt);
// The wrapper waits for our final result. Its IPC pipe also reports forced
// wrapper termination, so a detached installation cannot keep running.
process.on('disconnect',interrupt);
const message=value=>{if(value?.type==='cancel')interrupt();};
process.on('message',message);
function available(){if(interrupted)throw new Error('Update interrupted');if(Date.now()>=deadline)throw new Error('Update timed out');}
function run(program,args) {return new Promise((resolve,reject)=>{
  try{available();}catch(error){reject(error);return;}
  const child=spawn(program,args,{env,windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
  activeChild=child;let failure;
  const timer=setTimeout(()=>{failure=new Error('Update timed out');child.kill();},Math.max(1,deadline-Date.now()));
  child.stdout.on('data',b=>{stdout+=b;if(stdout.length>2*1024*1024){failure=new Error('Update output exceeded limit');child.kill();}});child.stderr.on('data',b=>{stderr=(stderr+b).slice(-16000);});
  child.once('error',e=>{clearTimeout(timer);activeChild=undefined;reject(e);});child.once('close',code=>{clearTimeout(timer);activeChild=undefined;interrupted?reject(new Error('Update interrupted')):failure?reject(failure):code===0?resolve(stdout.trim()):reject(new Error(`Update subprocess failed (${code}): ${stderr}`));});
});}
const npm=args=>run(process.execPath,[npmScript,...args]);
const pause=async()=>{available();await new Promise(resolve=>setTimeout(resolve,100));available();};
function newer(a,b) {
  const parse=value=>{const match=/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);if(!match)throw new Error('Invalid installed version');return [match.slice(1,4).map(BigInt),match[4]?.split('.')];};
  const [av,ap]=parse(a),[bv,bp]=parse(b);
  for(let i=0;i<3;i++)if(av[i]!==bv[i])return av[i]>bv[i];
  if(!ap||!bp)return !ap&&Boolean(bp);
  for(let i=0;i<Math.max(ap.length,bp.length);i++) {
    if(ap[i]===bp[i])continue;if(ap[i]===undefined)return false;if(bp[i]===undefined)return true;
    const an=/^\d+$/.test(ap[i]),bn=/^\d+$/.test(bp[i]);
    return an&&bn?BigInt(ap[i])>BigInt(bp[i]):an!==bn?!an:ap[i]>bp[i];
  }
  return false;
}
async function acquire() {
  while(Date.now()<deadline) {
    available();
    try {await writeFile(lock,JSON.stringify({pid:process.pid,createdAt:Date.now()}),{flag:'wx'});return;}
    catch(error) {
      if(error.code!=='EEXIST')throw error;
      let owner;
      try {owner=JSON.parse(await readFile(lock,'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError){await pause();continue;}throw error;}
      if(!Number.isInteger(owner.pid)||owner.pid<1)throw new Error(`Invalid update lock: ${lock}`);
      try{process.kill(owner.pid,0);}catch(error){if(error.code==='ESRCH')throw new Error(`Stale update lock: ${lock}. Remove it after confirming no update is running.`);throw error;}
      await pause();
    }
  }
  throw new Error('Update timed out waiting for the installation lock');
}
try {
  if(!existsSync(npmScript))throw new Error('Cannot locate the Node installation’s npm entry');
  if(await realpath(join(prefix,'node_modules'))!==await realpath(root)||await realpath(packageJson)!==join(await realpath(root),'@motionharness','cli','package.json'))throw new Error('npm global installation identity changed');
  lock=join(root,'@motionharness/.mh-update.lock');
  await acquire();
  const manifest=JSON.parse(await readFile(packageJson,'utf8'));
  if(manifest.name!=='@motionharness/cli')throw new Error('Invalid npm entry package');
  summary.currentVersion=manifest.version;
  summary.updateAvailable=latest!==manifest.version&&(channel?.custom?true:!isPrerelease(latest)&&(newer(latest,manifest.version)||isPrerelease(manifest.version)));
  if(!summary.updateAvailable) {
    console.log(json?JSON.stringify(summary):`MotionHarness is up to date (${manifest.version})`);
  } else {
  // A stopping daemon may remove its descriptor just before exiting. Verify
  // Windows has released the old image before asking npm to replace it.
  const platformManifest = () => createRequire(packageJson).resolve('@motionharness/cli-win32-x64/package.json');
  const oldBinary=join(dirname(platformManifest()),'bin/MotionHarness.exe');
  while(true) {
    available();
    try {const file=await open(oldBinary,'r+');await file.close();break;}
    catch(error) {if(!['EBUSY','EPERM','EACCES'].includes(error.code))throw error;if(Date.now()>=deadline)throw new Error('Close other MotionHarness commands before updating; the executable is still in use');await pause();}
  }
  installedStarted=true;
  await npm(['install','--global','--prefix',prefix,`@motionharness/cli@${latest}`,'--include=optional','--ignore-scripts','--no-audit','--no-fund',...registryArgs]);
  const installed=JSON.parse(await readFile(packageJson,'utf8'));
  const platformJson=platformManifest();
  const platform=JSON.parse(await readFile(platformJson,'utf8'));
  if(installed.version!==latest||platform.name!=='@motionharness/cli-win32-x64'||platform.version!==latest||installed.optionalDependencies?.[platform.name]!==latest)throw new Error('Installed package versions differ');
  if(await run(join(dirname(platformJson),'bin/MotionHarness.exe'),['--version'])!==`mh ${latest}`)throw new Error('Installed binary version differs');
  summary.updated=true;summary.installedVersion=latest;
  console.log(json?JSON.stringify(summary):`MotionHarness updated: ${summary.currentVersion} → ${latest}`);
  }
} catch(error) {
  const repair=`npm install -g --prefix "${prefix}" @motionharness/cli@${latest} --include=optional --ignore-scripts`;
  console.error(JSON.stringify({error:installedStarted?`${error.message}\nInstallation may be incomplete. Repair the same npm prefix with: ${repair}`:error.message}));process.exitCode=interrupted?130:1;
} finally {
  if(lock) {try{const owner=JSON.parse(await readFile(lock,'utf8'));if(owner.pid===process.pid)await rm(lock);}catch{}}
  process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
  process.removeListener('disconnect',interrupt);
  process.removeListener('message',message);
  if(process.connected)process.disconnect();
}
