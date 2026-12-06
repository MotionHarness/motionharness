// Collects English error text that host, update and Studio code can show in a UI.
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join,relative} from 'node:path';

const skip=new Set(['node_modules','dist','target','tests','fixtures']);
function walk(directory,extensions,out=[]){
 for(const name of readdirSync(directory)){
  if(skip.has(name))continue;
  const path=join(directory,name),stat=statSync(path);
  if(stat.isDirectory())walk(path,extensions,out);
  else if(extensions.some(extension=>name.endsWith(extension))&&!/\.test\.|\.d\.ts$|_tests\.rs$/.test(name))out.push(path);
 }
 return out;
}
const unescape=text=>text.replace(/\\"/g,'"').replace(/\\'/g,"'").replace(/\\n/g,'\n');
/** Rust format arguments and JS template expressions become numbered placeholders. */
function placeholders(text){let index=0;return text.replace(/\{\{|\}\}/g,match=>match[0]).replace(/\$\{[^}]*\}|\{[^{}]*\}/g,()=>`{${index++}}`);}
const lineOf=(source,offset)=>source.slice(0,offset).split('\n').length;

export function scanErrorMessages(root){
 const found=[];
 const add=(file,source,offset,raw)=>{
  const text=placeholders(unescape(raw)).trim();
  // English sentences only: Chinese text is already a catalog source, single tokens are codes.
  if(!/[A-Za-z]{3}/.test(text)||/[一-鿿]/.test(text)||!/\s/.test(text))return;
  found.push({file:relative(root,file),line:lineOf(source,offset),text});
 };
 for(const file of walk(join(root,'products/cli/src'),['.rs'])){
  const source=readFileSync(file,'utf8');
  for(const match of source.matchAll(/(bail!|anyhow!|\.context|\.write_str|ensure!\([^,]*,)\s*\(?\s*"((?:[^"\\]|\\.)*)"/g))add(file,source,match.index,match[2]);
  for(const match of source.matchAll(/with_context\(\|\|\s*format!\(\s*"((?:[^"\\]|\\.)*)"/g))add(file,source,match.index,match[1]);
  for(const match of source.matchAll(/"message"\s*:\s*(?:format!\()?"((?:[^"\\]|\\.)*)"/g))add(file,source,match.index,match[1]);
  if(file===join(root,'products/cli/src/auth.rs')) {
   // The device authorization tables pair each code with its CLI or Studio text.
   for(const match of source.matchAll(/(?:=>\s*\(|\{\s*\()\s*"[a-z][a-z0-9_]*"\s*,\s*"((?:[^"\\]|\\.)*)"\s*,?\s*\)/g))add(file,source,match.index,match[1]);
   for(const match of source.matchAll(/^\s*"[a-z][a-z0-9_]*"\s*=>\s*"((?:[^"\\]|\\.)*)",/gm))add(file,source,match.index,match[1]);
  }
 }
 for(const entry of ['products/cli/release/software-update.mjs','products/cli/node','packages/studio/src','packages/bridge/davinci/src']){
  const path=join(root,entry),files=statSync(path).isDirectory()?walk(path,['.ts','.tsx','.mjs','.js']):[path];
  for(const file of files){
   const source=readFileSync(file,'utf8');
   for(const match of source.matchAll(/new (?:Error|TypeError|RangeError|BridgeError|StudioRequestError)\(\s*(?:'[A-Z_]+'\s*,\s*)?(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g))add(file,source,match.index,match[2]);
   for(const match of source.matchAll(/\b(?:message|hint)\s*:\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g))add(file,source,match.index,match[2]);
  }
 }
 return found;
}
/** A message is translated when the Chinese catalog changes it; placeholders get a sample value. */
export const sample=text=>text.replace(/\{\d+\}/g,'/tmp/sample');
