import {useEffect,useRef,useState} from 'react';
import type {MarkerAttachment} from '@motionharness/sdk';
import {Tooltip,TooltipContent,TooltipProvider,TooltipTrigger} from '@motionharness/ui/tooltip';
import {Button} from '@motionharness/ui/button';
import {File,Paperclip,X} from 'lucide-react';
import {assetBytes,type AssetInfo} from '../assets/types.js';
import type {MarkerAttachmentDraft,MarkerFrameCapture} from '../../studio/marker-attachments.js';
import {useStudioI18n} from '../../lib/i18n.js';

export type MarkerAttachmentAccess={assetUrl?(reference:MarkerAttachment):string;preview?(hash:string,signal:AbortSignal,metadataOnly?:boolean):Promise<AssetInfo>;captureFrame?:MarkerFrameCapture};

function MarkerFile({item,index,assetUrl,preview}:{item:MarkerAttachmentDraft;index:number}&MarkerAttachmentAccess){
 const {text}=useStudioI18n(),[bytes,setBytes]=useState(item.bytes);
 useEffect(()=>{
  if(item.bytes!==undefined||!preview)return;
  const controller=new AbortController();
  void preview(item.reference.$asset,controller.signal,true).then(info=>{if(!controller.signal.aborted)setBytes(info.bytes);}).catch(()=>{});
  return()=>controller.abort();
 },[item.reference.$asset,item.bytes,preview]);
 return <a className="studio-marker-file" href={item.upload?undefined:assetUrl?.(item.reference)} download={item.reference.name} title={item.reference.name} data-telemetry-id="markers.attachment.download">
  <File size={20} aria-hidden="true"/><span><b>{item.reference.name}</b><small>{text('附件')} {index+1}{bytes!==undefined?` · ${assetBytes(bytes)}`:''}</small></span>
 </a>;
}

function MarkerItem({item,index,assetUrl,preview,remove,disabled}:{item:MarkerAttachmentDraft;index:number;remove?:()=>void;disabled?:boolean}&MarkerAttachmentAccess){
 const {text}=useStudioI18n(),[thumbnail,setThumbnail]=useState(item.thumbnail),[failed,setFailed]=useState(Boolean(item.previewUnavailable));
 const url=item.url??assetUrl?.(item.reference),isImage=item.reference.kind==='image'&&!failed;
 useEffect(()=>{
  setThumbnail(item.thumbnail);setFailed(Boolean(item.previewUnavailable));
  if(item.reference.kind!=='image'||item.previewUnavailable||item.upload||item.thumbnail||!preview)return;
  const controller=new AbortController();
  void preview(item.reference.$asset,controller.signal).then(info=>{if(!controller.signal.aborted&&info.thumbnail)setThumbnail(`data:image/png;base64,${info.thumbnail}`);}).catch(()=>{});
  return()=>controller.abort();
 },[item.reference.$asset,item.thumbnail,item.previewUnavailable,preview]);
 const label=`${text('图')} ${index+1}`;
 return <div className={isImage?'studio-marker-image':'studio-marker-attachment'}>
  {isImage?<Tooltip delayDuration={160}><TooltipTrigger asChild><button type="button" className="studio-marker-image-trigger" aria-label={text('预览图 {0}',[index+1])} data-telemetry-id="markers.image.preview">
   {url?<img src={thumbnail??url} alt={label} onError={()=>setFailed(true)}/>:<span>{text('图片不可用')}</span>}<small>{label}</small>
  </button></TooltipTrigger><TooltipContent className="studio-marker-image-preview" side="right" sideOffset={8} collisionPadding={12} showArrow={false}>
   {url?<img src={url} alt={text('图 {0} 预览',[index+1])}/>:<span>{text('图片不可用')}</span>}<small>{label} · {item.reference.name}</small>
  </TooltipContent></Tooltip>:<MarkerFile item={item} index={index} assetUrl={assetUrl} preview={preview}/>}
  {remove&&<Button type="button" size="icon-xs" variant="ghost" className="studio-marker-image-remove" aria-label={text('移除附件 {0}',[index+1])} disabled={disabled} onClick={remove} data-telemetry-id="markers.attachment.remove"><X size={11}/></Button>}
 </div>;
}

export function MarkerAttachmentStrip({items,remove,disabled,...access}:{items:readonly MarkerAttachmentDraft[];remove?(index:number):void;disabled?:boolean}&MarkerAttachmentAccess){
 const {text}=useStudioI18n();
 if(!items.length)return null;
 return <TooltipProvider><div className="studio-marker-images" aria-label={text('参考附件')}>{items.map((item,index)=><MarkerItem key={`${index}:${item.reference.$asset}`} item={item} index={index} disabled={disabled} remove={remove?()=>remove(index):undefined} {...access}/>)}</div></TooltipProvider>;
}

export function MarkerAttachmentPicker({disabled,add,label}:{disabled:boolean;add(files:File[]):void;label?:string}){
 const {text}=useStudioI18n(),input=useRef<HTMLInputElement>(null);
 return <><input data-telemetry-id="markers.attachment.file" ref={input} type="file" multiple hidden aria-label={label??text('选择标注附件')} onChange={event=>{const files=Array.from(event.target.files??[]);event.target.value='';if(files.length)add(files);}}/><Button type="button" size="icon-xs" variant="ghost" disabled={disabled} aria-label={text('添加附件')} title={text('添加附件，也可粘贴或拖入')} data-telemetry-id="markers.attachment.add" onClick={()=>input.current?.click()}><Paperclip size={14}/></Button></>;
}
