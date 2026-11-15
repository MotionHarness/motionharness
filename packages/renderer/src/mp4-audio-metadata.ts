/** AAC random-access recovery is distinct from its presentation edit list.
 * ISO BMFF roll sample groups let decoders recover the priming count, including
 * Apple's readers which otherwise assume 2112 samples for every AAC encoder.
 * This handles our nonfragmented MP4 output; encoded media is never rewritten. */
type Box={type:string;bytes:Uint8Array;children?:Box[];offset:number};
const containers=new Set(['moov','trak','mdia','minf','stbl']);
const view=(bytes:Uint8Array)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
function parse(bytes:Uint8Array,offset=0):Box[]{
  const boxes:Box[]=[];
  for(let at=0;at<bytes.length;){
    if(bytes.length-at<8)throw new Error('Incomplete MP4 box');
    let length=view(bytes).getUint32(at),header=8;
    if(length===1){if(bytes.length-at<16)throw new Error('Incomplete MP4 extended box');length=Number(view(bytes).getBigUint64(at+8));header=16;}
    if(length===0)length=bytes.length-at;
    if(!Number.isSafeInteger(length)||length<header||at+length>bytes.length)throw new Error('Invalid MP4 box size');
    const type=String.fromCharCode(...bytes.subarray(at+4,at+8)),data=bytes.subarray(at,at+length);
    boxes.push({type,bytes:data,offset:offset+at,...(containers.has(type)?{children:parse(data.subarray(header),offset+at+header)}:{})});at+=length;
  }
  return boxes;
}
function box(type:string,payload:Uint8Array):Uint8Array{
  const bytes=new Uint8Array(8+payload.length);view(bytes).setUint32(0,bytes.length);for(let i=0;i<4;i++)bytes[4+i]=type.charCodeAt(i);bytes.set(payload,8);return bytes;
}
function concatenate(parts:Uint8Array[]):Uint8Array{const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const part of parts){out.set(part,at);at+=part.length;}return out;}
function encode(node:Box,delta=0,mediaAfter=Infinity):Uint8Array{
  if(node.children)return box(node.type,concatenate(node.children.map(child=>encode(child,delta,mediaAfter))));
  if(delta&&(node.type==='stco'||node.type==='co64')){
    const bytes=node.bytes.slice(),v=view(bytes),count=v.getUint32(12),wide=node.type==='co64';
    for(let i=0;i<count;i++){const at=16+i*(wide?8:4),original=wide?Number(v.getBigUint64(at)):v.getUint32(at);if(original>=mediaAfter){const next=original+delta;if(!Number.isSafeInteger(next)||!wide&&next>0xffffffff)throw new Error('MP4 chunk offset exceeds its representation');if(wide)v.setBigUint64(at,BigInt(next));else v.setUint32(at,next);}}
    return bytes;
  }
  return node.bytes;
}
export function aacRollRecoveryParts(buffer:ArrayBuffer, options:{preserveMediaOffsets?:boolean}={}):BlobPart[]{
  const roots=parse(new Uint8Array(buffer)),movie=roots.find(node=>node.type==='moov');if(!movie)throw new Error('MP4 movie metadata missing');
  let changed=false;
  for(const track of movie.children?.filter(node=>node.type==='trak')??[]){
    const media=track.children?.find(node=>node.type==='mdia'),handler=media?.children?.find(node=>node.type==='hdlr');
    if(!handler||String.fromCharCode(...handler.bytes.subarray(16,20))!=='soun')continue;
    const table=media?.children?.find(node=>node.type==='minf')?.children?.find(node=>node.type==='stbl');
    const sizes=table?.children?.find(node=>node.type==='stsz');if(!table?.children||!sizes)throw new Error('Audio sample table missing');
    if(table.children.some(node=>node.type==='sgpd'&&String.fromCharCode(...node.bytes.subarray(12,16))==='roll'))continue;
    const samples=view(sizes.bytes).getUint32(16);
    const description=new Uint8Array(18),d=view(description);d.setUint8(0,1);description.set([114,111,108,108],4);d.setUint32(8,2);d.setUint32(12,1);d.setInt16(16,-1);
    const mapping=new Uint8Array(20),m=view(mapping);mapping.set([114,111,108,108],4);m.setUint32(8,1);m.setUint32(12,samples);m.setUint32(16,1);
    table.children.push({type:'sgpd',bytes:box('sgpd',description),offset:0},{type:'sbgp',bytes:box('sbgp',mapping),offset:0});changed=true;
  }
  if(!changed)return [buffer];
  const mediaAfter=options.preserveMediaOffsets?Infinity:movie.offset+movie.bytes.length;
  let delta=encode(movie).length-movie.bytes.length;
  // Adding metadata can push a formerly 32-bit media offset across 4 GiB.
  // Upgrade those tables and recompute the shift until their sizes are stable.
  for(;;){
    let widened=false;
    const widen=(node:Box)=>{
      if(node.children){node.children.forEach(widen);return;}
      if(node.type!=='stco')return;
      const old=view(node.bytes),count=old.getUint32(12);
      if(!Array.from({length:count},(_,i)=>old.getUint32(16+i*4)).some(offset=>offset>=mediaAfter&&offset+delta>0xffffffff))return;
      const payload=new Uint8Array(8+count*8),v=view(payload);payload.set(node.bytes.subarray(8,16));
      for(let i=0;i<count;i++)v.setBigUint64(8+i*8,BigInt(old.getUint32(16+i*4)));
      node.type='co64';node.bytes=box('co64',payload);widened=true;
    };
    widen(movie);if(!widened)break;delta=encode(movie).length-movie.bytes.length;
  }
  return roots.map(node=>encode(node,delta,mediaAfter) as Uint8Array<ArrayBuffer>);
}

export function addAacRollRecovery(buffer:ArrayBuffer):ArrayBuffer{const parts=aacRollRecoveryParts(buffer);return parts.length===1?buffer:concatenate(parts as Uint8Array[]).buffer as ArrayBuffer;}

/** Patch only reserved metadata; media chunk offsets and encoded bytes stay put. */
export async function aacRollRecoveryPatch(file: Blob): Promise<{ position: number; bytes: Uint8Array<ArrayBuffer> } | undefined> {
  const header = async (at: number) => {
    const bytes = new Uint8Array(await file.slice(at, at + 16).arrayBuffer());
    if (bytes.length < 8) throw new Error('Incomplete MP4 header');
    const data = view(bytes); let size = data.getUint32(0);
    if (size === 1) { if (bytes.length < 16) throw new Error('Incomplete extended MP4 header'); size = Number(data.getBigUint64(8)); }
    if (size === 0) size = file.size - at;
    if (!Number.isSafeInteger(size) || size < 8 || at + size > file.size) throw new Error('Invalid MP4 box size');
    return { size, type: String.fromCharCode(...bytes.subarray(4, 8)) };
  };
  for (let at = 0; at < file.size;) {
    const box = await header(at);
    if (box.type !== 'moov') { at += box.size; continue; }
    const original = await file.slice(at, at + box.size).arrayBuffer();
    const parts = aacRollRecoveryParts(original, { preserveMediaOffsets: true });
    if (parts.length === 1 && parts[0] === original) return;
    const movie = new Uint8Array(await new Blob(parts).arrayBuffer());
    const free = await header(at + box.size), remaining = box.size + free.size - movie.length;
    if (free.type !== 'free' || remaining < 8 || remaining > 0xffffffff) throw new Error('Reserved MP4 metadata space is insufficient');
    const bytes = new Uint8Array(movie.length + 8); bytes.set(movie);
    const tail = new DataView(bytes.buffer, movie.length); tail.setUint32(0, remaining); tail.setUint32(4, 0x66726565);
    return { position: at, bytes };
  }
  throw new Error('MP4 movie metadata missing');
}
