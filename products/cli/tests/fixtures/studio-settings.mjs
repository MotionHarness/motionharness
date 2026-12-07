import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function studioSettings(directory,{firstUse=false}={}){
 if(!firstUse){
  await mkdir(directory,{recursive:true,mode:0o700});
  await writeFile(join(directory,'studio-welcome.json'),'{"acknowledged":true}\n');
 }
 return directory;
}
