import { sha256Hex } from '@motionharness/core/browser-crypto';
import type {MarkerAttachment,MarkerAnchor,MarkerSketch} from '@motionharness/sdk';
import {drawMarkerOverlay} from '@motionharness/core/composition-markers';
import {identifyCompositionAsset} from '@motionharness/core/composition-assets';
import {fileBase64} from '../components/assets/types.js';
import {markerTone} from '../components/markers/MarkerToken.js';
import {emitStudioTelemetry} from './ui-telemetry.js';

export const markerAttachmentLimits = {count:6,bytes:10*1024*1024} as const;
export const markerCaptureTimeoutMs = 30_000;

export type MarkerAttachmentDraft={
 reference:MarkerAttachment;
 bytes?:number;
 url?:string;
 thumbnail?:string;
 previewUnavailable?:boolean;
 upload?:{reference:MarkerAttachment;base64:string};
};
export const markerAttachmentIdentity=(items:readonly {reference:MarkerAttachment}[])=>JSON.stringify(items.map(({reference})=>[reference.$asset,reference.kind,reference.name]));
export const savedMarkerAttachments=(references:readonly MarkerAttachment[]=[])=>references.map(reference=>({reference}));

/** Captured project frames for new time markers, rendered by the host at the
 * displayed source version. Width is the composition width for anchor scaling. */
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

/** Input-row notes use the same optional marked frame as the detail editor. */
export async function captureMarkerAttachment(capture:MarkerFrameCapture,time:number,anchor?:MarkerAnchor,signal?:AbortSignal,color?:string,sketch?:MarkerSketch):Promise<MarkerAttachmentDraft|undefined>{
 try{
  const {image,width}=await capture(time,AbortSignal.any([AbortSignal.timeout(markerCaptureTimeoutMs),...(signal?[signal]:[])]));
  if(signal?.aborted)return;
  const draft=await prepareMarkerAttachment(await markedFrameFile(image,{time,anchor,sketch,width,...(color?{color}:{})}));
  if(draft.url)URL.revokeObjectURL(draft.url);
  return {...draft,url:undefined,thumbnail:undefined};
 }catch{return undefined;}
}

/** Hidden frame context the Agent can read instead of previewing.
 * Points use a ring; regions use their colored rectangle; sketches draw all vector items. */
export async function markedFrameFile(image:Blob,{time,anchor,sketch,width,color}:{time:number;anchor?:MarkerAnchor;sketch?:MarkerSketch;width:number;color?:string}):Promise<File>{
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

/** Files are stored as-is. Image decoding only prepares an optional preview. */
export async function prepareMarkerAttachment(file:File):Promise<MarkerAttachmentDraft>{
 if(file.size>markerAttachmentLimits.bytes)throw new Error('每个附件不能超过 10 MiB。');
 const base64=await fileBase64(file),bytes=Uint8Array.from(atob(base64),value=>value.charCodeAt(0));
 let kind:MarkerAttachment['kind']='file',mime='application/octet-stream';
 try{({kind,mime}=identifyCompositionAsset(bytes));}catch{/* Unrecognized files need no decoding. */}
 const hash=await sha256Hex(bytes);
 const reference:MarkerAttachment={$asset:hash,kind,name:file.name||'attachment'};
 const draft:MarkerAttachmentDraft={reference,bytes:file.size,upload:{reference,base64}};
 if(kind!=='image')return draft;
 const url=URL.createObjectURL(new Blob([bytes],{type:mime})),image=new Image();
 try{
  image.src=url;await image.decode();
  const canvas=document.createElement('canvas'),scale=Math.min(1,128/image.naturalWidth,96/image.naturalHeight);
  canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
  return {...draft,url,thumbnail:canvas.toDataURL('image/png')};
 }catch{URL.revokeObjectURL(url);return {...draft,previewUnavailable:true};}
 finally{image.src='';}
}
