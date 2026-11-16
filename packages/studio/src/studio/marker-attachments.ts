import type {MarkerAttachment,MarkerAnchor} from '@motionharness/sdk';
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
export async function captureMarkerAttachment(capture:MarkerFrameCapture,time:number,anchor?:MarkerAnchor,signal?:AbortSignal,color?:string):Promise<MarkerAttachmentDraft|undefined>{
 try{
  const {image,width}=await capture(time,AbortSignal.any([AbortSignal.timeout(markerCaptureTimeoutMs),...(signal?[signal]:[])]));
  if(signal?.aborted)return;
  const draft=await prepareMarkerAttachment(await markedFrameFile(image,{time,anchor,width,...(color?{color}:{})}));
  if(draft.url)URL.revokeObjectURL(draft.url);
  return {...draft,url:undefined,thumbnail:undefined};
 }catch{return undefined;}
}

/** Hidden frame context the Agent can read instead of previewing.
 * Points use a ring; regions use their colored rectangle. */
export async function markedFrameFile(image:Blob,{time,anchor,width,color}:{time:number;anchor?:MarkerAnchor;width:number;color?:string}):Promise<File>{
 const bitmap=await createImageBitmap(image);
 try{
  const scale=Math.min(1,1280/bitmap.width),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  const context=canvas.getContext('2d')!;
  context.drawImage(bitmap,0,0,canvas.width,canvas.height);
  if(anchor){
   const ratio=canvas.width/width,x=anchor.x*ratio,y=anchor.y*ratio;
   if(anchor.width!==undefined){
    const tone=markerTone(color??'#169cff'),w=anchor.width*ratio,h=anchor.height*ratio,line=Math.min(3,w,h),inset=line/2;
    context.save();context.strokeStyle=tone;context.lineWidth=line;context.lineJoin='round';context.beginPath();
    context.roundRect(x+inset,y+inset,w-line,h-line,Math.max(0,Math.min(9,w/2,h/2)-inset));
    context.shadowColor=tone;context.shadowBlur=8;context.globalAlpha=.45;context.stroke();
    context.shadowBlur=2;context.globalAlpha=.8;context.stroke();
    context.shadowBlur=0;context.lineWidth=Math.min(1.25,line);context.strokeStyle='#ffffff';context.globalAlpha=.78;context.stroke();context.restore();
   }else for(const [tone,line] of [['#ffffff',5],[color?markerTone(color):'#e5484d',2.5]] as const){context.strokeStyle=tone;context.lineWidth=line;context.beginPath();context.arc(x,y,14,0,Math.PI*2);context.stroke();}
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
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),value=>value.toString(16).padStart(2,'0')).join('');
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
