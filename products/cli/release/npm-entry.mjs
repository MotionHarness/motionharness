#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { mkdtemp, readFile, copyFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveBinary } from './npm-resolve.mjs';

const packageJson=join(dirname(fileURLToPath(import.meta.url)),'../package.json');
const args=process.argv.slice(2);
async function run(binary,args,env,watchParent=false) {
  return await new Promise((resolve,reject)=> {
    // libuv's default Windows Job kills Node children abruptly on parent exit.
    // The updater must survive just long enough to cancel npm and unlock.
    const child=spawn(binary,args,{env,stdio:watchParent?['inherit','inherit','inherit','ipc']:'inherit',detached:watchParent,windowsHide:true});
    // Native MotionHarness receives the console signal; the detached updater receives IPC.
    // Keep the wrapper alive until either finishes cancellation and cleanup.
    const interrupted=()=>{if(watchParent&&child.connected)child.send({type:'cancel'},()=>{});};
    process.on('SIGINT',interrupted);
    child.once('error',reject);
    child.once('close',(code,signal)=>{process.removeListener('SIGINT',interrupted);resolve(code ?? (signal==='SIGINT'?130:1));});
  });
}
try {
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<22||major===22&&minor<15) throw new Error('MotionHarness CLI requires Node.js 22.15 or later. Upgrade Node.js and retry.');
  const binary=resolveBinary(packageJson);
  const env={...process.env,MH_NPM_PACKAGE_JSON:packageJson,MH_NODE_EXEC_PATH:process.execPath};
  delete env.MH_WINDOWS_UPDATE_REQUEST;
  if(process.platform!=='win32') {
    if(typeof process.execve!=='function') throw new Error('This Node.js version has no process.execve(). Use Node.js 22.15+ or a supported LTS release.');
    // Reject incomplete installations before replacing the launcher process.
    // Some Node releases abort rather than throw when execve cannot open a file.
    if(!statSync(binary).isFile()) throw new Error(`Cannot start platform binary: ${binary} is not a file`);
    accessSync(binary,constants.X_OK);
    process.execve(binary,[binary,...args],env);
  } else {
    env.MH_WINDOWS_WRAPPER_PID=String(process.pid);
    let temporary;
    try {
      if(args.includes('update')&&!args.includes('--check')&&!args.includes('--help')&&!args.includes('-h')) {
        temporary=await mkdtemp(join(tmpdir(),'mh-update-'));
        env.MH_WINDOWS_UPDATE_REQUEST=join(temporary,'request.json');
        await copyFile(join(dirname(fileURLToPath(import.meta.url)),'windows-update.mjs'),join(temporary,'update.mjs'));
      }
      const code=await run(binary,args,env);
      if(code===0&&temporary) {
        let request;
        try {request=JSON.parse(await readFile(env.MH_WINDOWS_UPDATE_REQUEST,'utf8'));} catch(error) {if(error.code!=='ENOENT') throw error;}
        process.exitCode=request ? await run(process.execPath,[join(temporary,'update.mjs'),env.MH_WINDOWS_UPDATE_REQUEST],env,true) : code;
      } else process.exitCode=code;
    } finally {if(temporary) await rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
  }
} catch(error) {console.error(`mh: ${error.message}`);process.exitCode=1;}
