import type {MarkerAttachment,MarkerAnchor,MarkerSketch,MarkerUpdate,TimeMarker} from '@motionharness/sdk';
import {drawMarkerOverlay} from '@motionharness/core/composition-markers';
import {identifyCompositionAsset} from '@motionharness/core/composition-assets';
import {markerTone} from '../components/markers/MarkerToken.js';
import {emitStudioTelemetry} from './ui-telemetry.js';

export const markerAttachmentCount = 6;
const markerCaptureTimeoutMs = 30_000;

export type MarkerAttachmentDraft=(
 | {reference:MarkerAttachment;file?:never;kind?:never}
 | {reference?:never;file:File;kind:'image'|'file'}
)&{url?:string;thumbnail?:string;previewUnavailable?:boolean};

export const savedMarkerAttachments=(references:readonly MarkerAttachment[]=[])=>references.map(reference=>({reference}));
export function sameMarkerAttachments(items:readonly MarkerAttachmentDraft[],references:readonly MarkerAttachment[]=[]){
 return items.length===references.length&&items.every(({reference},index)=>{
  const saved=references[index];
  return reference&&reference.$asset===saved.$asset&&reference.kind===saved.kind&&reference.name===saved.name;
 });
}

type ProjectMarkerDraft = Omit<Extract<TimeMarker,{timeSpace:'project'}>,'number'>;

export function markerUpsert(update:MarkerUpdate|ProjectMarkerDraft,attachments?:readonly MarkerAttachmentDraft[],screenshot?:File|null){
 const files:File[]=[];
 const upload=(file:File)=>({upload:files.push(file)-1,name:file.name||'attachment'});
 const marker={...update,
  ...(attachments===undefined?{}:{attachments:attachments.length?attachments.map(item=>item.reference??upload(item.file)):null}),
  ...(screenshot===undefined?{}:{screenshot:screenshot&&upload(screenshot)}),
 };
 return {operation:'upsert',markers:[marker],...(files.length?{files}:{})};
}

export type MarkerFrameCapture=(time:number,signal:AbortSignal)=>Promise<{image:Blob;width:number}>;
type ProjectRequest=(path:string,body?:unknown,options?:{signal?:AbortSignal})=>Promise<unknown>;
export const markerFrameCapture=(request:ProjectRequest,read:()=>{buildId:string;width:number;revision?:number}):MarkerFrameCapture=>async(time,signal)=>{
 const started=performance.now();
 try{
 const {buildId,width,revision}=read();
 const frame=await request('preview/capture',{time,format:'jpg',expectedBuildId:buildId,...(revision===undefined?{}:{expectedRevision:revision})},{signal}) as {base64?:unknown};
 if(typeof frame?.base64!=='string')throw new Error('Frame capture returned no image');
 const image=new Blob([Uint8Array.from(atob(frame.base64),value=>value.charCodeAt(0))],{type:'image/jpeg'});
 emitStudioTelemetry(typeof document==='undefined'?null:document,'marker.capture_completed',{duration_ms:Math.round(performance.now()-started)});
 return {image,width};
 }catch(error){emitStudioTelemetry(typeof document==='undefined'?null:document,'marker.capture_failed',{duration_ms:Math.round(performance.now()-started),error_code:signal.aborted?'cancelled':'preview_error'});throw error;}
};

export async function captureMarkerAttachment(capture:MarkerFrameCapture,time:number,anchor?:MarkerAnchor,signal?:AbortSignal,color?:string,sketch?:MarkerSketch):Promise<File|undefined>{
 try{
  const {image,width}=await capture(time,AbortSignal.any([AbortSignal.timeout(markerCaptureTimeoutMs),...(signal?[signal]:[])]));
  if(signal?.aborted)return;
  const file=await markedFrameFile(image,{time,anchor,sketch,width,...(color?{color}:{})});
  if(!signal?.aborted)return file;
 }catch{return undefined;}
}

async function markedFrameFile(image:Blob,{time,anchor,sketch,width,color}:{time:number;anchor?:MarkerAnchor;sketch?:MarkerSketch;width:number;color?:string}):Promise<File>{
 const bitmap=await createImageBitmap(image);
 try{
  const scale=Math.min(1,1280/bitmap.width),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  const context=canvas.getContext('2d')!;
  context.drawImage(bitmap,0,0,canvas.width,canvas.height);
  if(sketch?.items.length||anchor){
   drawMarkerOverlay(context,{anchor,sketch,width,canvasWidth:canvas.width,color:color?markerTone(color):undefined});
  }
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('Frame encoding failed')),'image/jpeg',0.86));
  return new File([blob],`marked-frame-${Number(time.toFixed(3))}s.jpg`,{type:'image/jpeg'});
 }finally{bitmap.close();}
}

export async function prepareMarkerAttachment(file:File):Promise<MarkerAttachmentDraft>{
 const prefix=await new Promise<ArrayBuffer>((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result as ArrayBuffer);
  reader.onerror=()=>reject(new Error('无法读取素材文件'));
  reader.readAsArrayBuffer(file.slice(0,65536));
 });
 let mime:string;
 try{
  const media=identifyCompositionAsset(new Uint8Array(prefix));
  if(media.kind!=='image')return {file,kind:'file'};
  mime=media.mime;
 }catch{return {file,kind:'file'};}
 const draft:MarkerAttachmentDraft={file,kind:'image'};
 const url=URL.createObjectURL(file.slice(0,file.size,mime)),image=new Image();
 try{
  image.src=url;await image.decode();
  const canvas=document.createElement('canvas'),scale=Math.min(1,128/image.naturalWidth,96/image.naturalHeight);
  canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
  return {...draft,url,thumbnail:canvas.toDataURL('image/png')};
 }catch{URL.revokeObjectURL(url);return {...draft,previewUnavailable:true};}
 finally{image.src='';}
}
