// Test-only lifecycle adapter for pre-daemon verification scripts. Every product
// operation runs the Rust CLI. This process owns no HTTP, CDP or project logic;
// it only keeps the test host handle alive and closes its isolated daemon.
// All commands of one verifier process share discovery, including on-demand startup.
import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { studioSettings } from './fixtures/studio-settings.mjs';
const binary=fileURLToPath(new URL(process.platform==='win32'?'../target/debug/MotionHarness.exe':'../target/debug/MotionHarness',import.meta.url));
const args=process.argv.slice(2), temporary=fileURLToPath(new URL(`../../../.tmp/native-verifiers/mh-verifier-${process.ppid}/`,import.meta.url));
const env={...process.env,MH_DAEMON_DIR:join(temporary,'daemon'),MH_TELEMETRY_DATA_DIR:join(temporary,'telemetry'),MH_TELEMETRY_ENDPOINT:'',MH_SETTINGS_DIR:join(temporary,'settings'),MH_DEVICE_LIBRARY_PATH:process.env.MH_DEVICE_LIBRARY_PATH??join(temporary,'device-assets')};
function run(args,capture=false){return new Promise((resolve,reject)=>{
  const child=spawn(binary,args,{env,stdio:['inherit',capture?'pipe':'inherit','inherit']});let output='';
  child.stdout?.on('data',bytes=>output+=bytes);
  child.once('error',reject);child.once('close',(code,signal)=>code===0?resolve(output):reject(new Error(`Native verifier command ${args[0]} failed (${signal??code})`)));
});}
let finish;
const stopped=new Promise(resolve=>{finish=resolve;});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,finish);
process.on('message',message=>{if(message?.type==='stop')finish();});
process.once('disconnect',finish);
try{
  if(args[0]==='open'){
    await studioSettings(env.MH_SETTINGS_DIR);
    const receipt=JSON.parse(await run([...args,'--local-only'],true));
    console.log(JSON.stringify({...receipt,url:receipt.urls[0]}));
    const parent=process.ppid;
    const alive=setInterval(()=>{if(process.ppid!==parent)finish();},1000);
    await stopped;clearInterval(alive);
  }else await run(args);
}catch(error){console.error(error.message);process.exitCode=1;}
finally{
  if(args[0]==='open')await run(['daemon','stop'],true).catch(error=>{console.error(error.message);process.exitCode=1;});
  if(args[0]==='open')await rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  if(process.connected)process.disconnect();
}
