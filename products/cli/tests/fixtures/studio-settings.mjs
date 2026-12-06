import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// Unrelated UI tests start with onboarding already confirmed, without touching
// the developer's settings or needing to dismiss a modal in every scenario.
export async function studioSettings(directory,{firstUse=false}={}){
 if(!firstUse){
  await mkdir(directory,{recursive:true,mode:0o700});
  await writeFile(join(directory,'studio-welcome.json'),'{"acknowledged":true}\n');
 }
 return directory;
}
