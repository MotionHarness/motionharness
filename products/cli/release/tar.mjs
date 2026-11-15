import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

/** Deterministic regular-file ustar payload; no platform tar executable. */
export async function writeTar(root, files, output) {
  const blocks=[];
  for (const file of files) {
    const header=Buffer.alloc(512), data=await readFile(join(root,file.path));
    let name=file.path,prefix='';
    if (Buffer.byteLength(name)>100) {
      const split=[...name.matchAll(/\//g)].map(m=>m.index).reverse().find(i=>Buffer.byteLength(name.slice(0,i))<=155&&Buffer.byteLength(name.slice(i+1))<=100);
      if(split===undefined) throw new Error(`Path exceeds ustar limits: ${name}`);
      prefix=name.slice(0,split); name=name.slice(split+1);
    }
    const octal=(value,width)=>value.toString(8).padStart(width-1,'0')+'\0';
    header.write(name,0,100); header.write(octal(file.mode,8),100,8);
    header.write(octal(0,8),108,8); header.write(octal(0,8),116,8);
    header.write(octal(data.length,12),124,12); header.write(octal(0,12),136,12);
    header.fill(32,148,156); header[156]=48;
    header.write('ustar\0',257,6); header.write('00',263,2); header.write('root',265,32); header.write('root',297,32); header.write(prefix,345,155);
    const sum=header.reduce((a,b)=>a+b,0); header.write(sum.toString(8).padStart(6,'0')+'\0 ',148,8);
    blocks.push(header,data,Buffer.alloc((512-data.length%512)%512));
  }
  blocks.push(Buffer.alloc(1024));
  await writeFile(output,gzipSync(Buffer.concat(blocks)));
}

/** Used only for checking locally produced npm archives. Reject unsafe entries. */
export async function extractTar(archive,directory) {
  const tar=gunzipSync(await readFile(archive));
  const text=(header,start,size)=>header.subarray(start,start+size).toString().split('\0')[0];
  for(let offset=0;offset+512<=tar.length;) {
    const header=tar.subarray(offset,offset+512); if(header.every(b=>b===0)) break;
    const size=parseInt(text(header,124,12).trim(),8);
    const prefix=text(header,345,155), name=(prefix?prefix+'/':'')+text(header,0,100);
    if(!Number.isSafeInteger(size)||size<0||offset+512+size>tar.length||name.startsWith('/')||/[\\:\0]/.test(name)||name.split('/').some(p=>p==='..'||p==='')) throw new Error('Unsafe local tar entry');
    if(![0,48,53].includes(header[156])) throw new Error('Unexpected local tar entry type');
    const path=join(directory,name);
    if(header[156]===53) await mkdir(path,{recursive:true});
    else { await mkdir(dirname(path),{recursive:true}); await writeFile(path,tar.subarray(offset+512,offset+512+size),{flag:'wx',mode:parseInt(text(header,100,8),8)}); }
    offset+=512+Math.ceil(size/512)*512;
  }
}
