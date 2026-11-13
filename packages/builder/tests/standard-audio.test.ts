import {expect,it} from 'vitest';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildStandardProject} from '../src/standard.js';

it.each([
  ['ordinary scene',`export default ()=>({prepareFrame(){},dispose(){}});`,undefined,true],
  ['JSON import',`import config from './mh.json';export default ()=>({prepareFrame(){document.title=String(config.audio);},dispose(){}});`,undefined,false],
  ['case-variant JSON import',`import config from './MH.json';export default ()=>({prepareFrame(){document.title=String(config.audio);},dispose(){}});`,undefined,false],
  ['raw import',`import config from './mh.json?raw';export default ()=>({prepareFrame(){document.title=config;},dispose(){}});`,undefined,false],
  ['asset URL',`const config=new URL('./mh.json',import.meta.url);export default ()=>({prepareFrame(){document.title=config.href;},dispose(){}});`,undefined,false],
  ['worker import',`const worker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});export default ()=>({prepareFrame(){worker.postMessage('frame');},dispose(){worker.terminate();}});`,undefined,false],
  ['custom Vite config',`export default ()=>({prepareFrame(){},dispose(){}});`,'export default {};',false],
] as const)('certifies audio-only build reuse conservatively for %s',async(_name,scene,vite,expected)=>{
  const temporary=fileURLToPath(new URL('../../../.tmp/builder-tests/',import.meta.url));
  await mkdir(temporary,{recursive:true});const root=await mkdtemp(join(temporary,'standard-audio-'));
  try{
    const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:320,height:180,duration:4,fps:30} as const;
    await mkdir(join(root,'.mh'));
    await writeFile(join(root,'mh.json'),JSON.stringify(config));
    // This aliases mh.json on macOS/Windows. A separate file on case-sensitive
    // hosts checks that the certificate remains conservative there too.
    if(_name==='case-variant JSON import')await writeFile(join(root,'MH.json'),JSON.stringify(config));
    await writeFile(join(root,'scene.js'),scene);
    await writeFile(join(root,'worker.js'),`import config from './mh.json';self.onmessage=()=>self.postMessage(config.audio);`);
    if(vite)await writeFile(join(root,'vite.config.mjs'),vite);
    const host=join(root,'.mh/host.js');await writeFile(host,'export function mountStandardHost(){}');
    const result=await buildStandardProject({projectRoot:root,directory:join(root,'.mh/build'),config,hostEntries:{frame:host}});
    expect(result.standardAudioMutable).toBe(expected);
  }finally{await rm(root,{recursive:true,force:true});}
});
