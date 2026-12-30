import {exportFormats,formatAvailable,alphaImages,is422,isExportFormat,outputLabel} from '../../studio/export-formats.js';
import type {RenderedExportPreview} from '../../studio/export-task.js';
import {ActionBar} from '@motionharness/ui/action-bar';
import type { ExportFileDestination } from "../../studio/export-file.js";
import { ExportRangeTimeline } from './ExportRangeTimeline.js';
import { ExportJogWheel } from './ExportJogWheel.js';
import { ExportTimeInput } from './ExportTimeInput.js';
import type { ExportPreviewSource } from '../../studio/ExportCompositionPreview.js';
import { ExportPreviewMonitor } from './ExportPreviewMonitor.js';
import { useExportPreviewPlayback } from '../../studio/useExportPreviewPlayback.js';
import { exportDurationFromInputs, exportSampleTime, readExportRange, type ExportRange } from '../../studio/export-range.js';
import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect, useId, useRef, useState } from "react";
import { FolderOpen, Info, ArrowUpRight, X } from 'lucide-react';
import { DialogTitle,DialogDescription } from "@motionharness/ui/dialog";
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from "@motionharness/ui/select";
import { InfoHelp } from '../common/InfoHelp.js';
import type { StudioExportActions, StudioExportCapabilities, StudioExportOptions } from '../../studio/export-actions.js';
import type { RenderExportPreview } from '../../studio/export-task.js';
import type { StudioExport } from '../../studio/ExportDialog.js';
export type ExportOptions = StudioExportOptions;
export interface ExportSettingsDraft {format:ExportOptions['format'];codec?:ExportOptions['codec'];mp4Codec?:'h264'|'hevc';gifFps?:string;otherFps?:string;alpha?:ExportOptions['alpha'];motionBlur?:ExportOptions['motionBlur'];values:{width:string;height:string;fps:string};range:ExportRange;boundaries:{start:string;end:string};frameTime:number;frameInput:string;previewTime:number;quality:ExportOptions['quality'];output:ExportFileDestination|null;download:boolean;customSize:boolean;customFps:boolean}
export interface ExportPlan {request:ExportOptions;frameCount:number;encodedDuration:number;targetBitrate:number|null;estimatedBytes:number|null}
const standardBlurSamples=4,highBlurSamples=8;
const motionBlurPresets=[
 {id:'off',label:'关',samples:0},
 {id:'standard',label:'标准',samples:standardBlurSamples},
 {id:'high',label:'高质量',samples:highBlurSamples},
] as const;
const outputQualities=[
 {id:'balanced',label:'标准'},
 {id:'high',label:'高质量'},
 {id:'master',label:'极高质量'},
] as const;
export function ExportSettingsDialog({format:initialFormat,settings,time,preview,renderPreview,close,plan,start,chooseDestination,onBusyChange,draft,capabilities,actions,locked=false}:{capabilities?:StudioExportCapabilities;actions?:StudioExportActions;locked?:boolean;preview?:ExportPreviewSource;renderPreview?:RenderExportPreview;draft?:{current:ExportSettingsDraft|undefined};onBusyChange?(busy:boolean):void;format:ExportOptions['format'];settings:{width:number;height:number;fps:number;duration:number};time:number;close():void;plan(options:ExportOptions):Promise<ExportPlan>;start(options:ExportOptions,output?:ExportFileDestination):Promise<void>;chooseDestination?(format:ExportOptions['format']):Promise<ExportFileDestination|null>}){
 const {text}=useStudioI18n();
 const formId=useId();
 const saved=draft?.current;
 const initial=saved?.format??initialFormat;
 const [format,setFormat]=useState<ExportOptions['format']>(formatAvailable(initial,capabilities)?initial:formatAvailable('mp4',capabilities)?'mp4':'png');
 const [codec,setCodec]=useState<NonNullable<ExportOptions['codec']>>(saved?.codec??'prores-4444');
 const [mp4Codec,setMp4Codec]=useState<'h264'|'hevc'>(saved?.mp4Codec??'h264');
 const videoCodec=capabilities?.mp4===false&&capabilities.hevc?'hevc':mp4Codec==='hevc'&&capabilities?.hevc?'hevc':'h264';
 const movCodec=capabilities?.proRes422&&!capabilities.proRes?(is422(codec)?codec:'prores-422'):is422(codec)&&!capabilities?.proRes422?'prores-4444':codec;
 const otherFps=useRef(saved?.otherFps??String(settings.fps)),gifFps=useRef(saved?.gifFps??String(Math.min(20,settings.fps)));
 const [alpha,setAlpha]=useState<NonNullable<ExportOptions['alpha']>>(saved?.alpha??'straight');
 const [motionBlur,setMotionBlur]=useState(saved?.motionBlur);
 const blurPreset=!motionBlur?'off':motionBlur.samples===standardBlurSamples?'standard':'high';
 const [rendered,setRendered]=useState<{key:string;url:string;format:RenderedExportPreview['format']}>();
 const [previewJob,setPreviewJob]=useState<StudioExport>();
 const [previewRunning,setPreviewRunning]=useState(false),[previewCancelling,setPreviewCancelling]=useState(false);
 const previewController=useRef<AbortController|undefined>(undefined);
 useEffect(()=>()=>previewController.current?.abort(),[]);
 useEffect(()=>()=>{if(rendered)URL.revokeObjectURL(rendered.url);},[rendered]);
 const [values,setValues]=useState(saved?.values??{width:String(settings.width),height:String(settings.height),fps:String(settings.fps)});
 const [range,setRange]=useState<ExportRange>(()=>saved?.range??{start:0,end:settings.duration});
 const [boundaries,setBoundaries]=useState(saved?.boundaries??{start:String(range.start),end:String(range.end)});
 const [frameTime,setFrameTime]=useState(saved?.frameTime??time);
 const [frameInput,setFrameInput]=useState(saved?.frameInput??String(frameTime));
 const [quality,setQuality]=useState<ExportOptions['quality']>(saved?.quality??'high'),[result,setResult]=useState<ExportPlan>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[planError,setPlanError]=useState(''),[timeError,setTimeError]=useState('');
 const [actionBusy,setActionBusy]=useState(false);
 const [previewPosition,setPreviewTime]=useState(saved?.previewTime??time);
 const [output,setOutput]=useState<ExportFileDestination|null>(formatAvailable(initial,capabilities)?saved?.output??null:null),[choosing,setChoosing]=useState(false);
 const [download,setDownload]=useState(saved?.download??false);
 const [pickerIssue,setPickerIssue]=useState<string|null>(null);
 const chooseLocation=Boolean(chooseDestination&&!download);
 const [customSize,setCustomSize]=useState(saved?.customSize??false),[customFps,setCustomFps]=useState(saved?.customFps??false);
 const busyRef=useRef(false),choosingRef=useRef(false),lockedRef=useRef(locked),timeFields=useRef<HTMLDivElement>(null);lockedRef.current=locked;
 const controlsBusy=busy||choosing||locked;
 useEffect(()=>{if(!formatAvailable(format,capabilities)&&!controlsBusy){setFormat(formatAvailable('mp4',capabilities)?'mp4':'png');setOutput(null);setResult(undefined);}},[format,capabilities,controlsBusy]);
 const previewTime=Math.max(0,Math.min(settings.duration,previewPosition));
 const fps=Number(values.fps)>0&&Number.isFinite(Number(values.fps))?Number(values.fps):settings.fps;
 const playback=useExportPreviewPlayback({input:preview,time:previewTime,range,fps,enabled:format!=='png'&&!controlsBusy,seek:setPreviewTime});
 const parsedRange=readExportRange(boundaries.start,exportDurationFromInputs(boundaries.start,boundaries.end),settings.duration);
 const validFrame=frameInput.trim()!==''&&Number.isFinite(Number(frameInput))&&Number(frameInput)>=0&&Number(frameInput)<=settings.duration;
 const pendingTime=format!=='png'?!parsedRange||parsedRange.start!==range.start||parsedRange.end!==range.end:!validFrame||Number(frameInput)!==frameTime;
 const timeMessage=format!=='png'?'起点需早于终点，且都在作品时长内。':'请输入作品时长内的画面时间。';
 const commitTime=(edge:'start'|'end'='start')=>{
  if(format==='png'){
   if(!validFrame){setTimeError(timeMessage);return false;}
   const next=Number(frameInput);setFrameTime(next);if(next!==frameTime)setPreviewTime(next);
  }else{
   if(!parsedRange){setTimeError(timeMessage);return false;}
   setRange(parsedRange);
   if(parsedRange.start!==range.start||parsedRange.end!==range.end)setPreviewTime(edge==='start'?parsedRange.start:exportSampleTime(parsedRange,fps));
  }
  setTimeError('');return true;
 };
 const seek=(next:number)=>{playback.pause();setPreviewTime(next);if(format==='png'){setFrameTime(next);setFrameInput(String(next));setTimeError('');}};
 const trim=(next:ExportRange,edge:'start'|'end')=>{
  playback.pause();setRange(next);setBoundaries({start:String(next.start),end:String(next.end)});setTimeError('');
  setPreviewTime(edge==='start'?next.start:exportSampleTime(next,fps));
 };
 const changeBoundary=(edge:'start'|'end',value:string)=>{playback.pause();setBoundaries(current=>({...current,[edge]:value}));setTimeError('');};
 const choose=async()=>{
  if(!chooseDestination||choosingRef.current||lockedRef.current)return null;
  playback.pause();choosingRef.current=true;setChoosing(true);setError('');setPickerIssue(null);
  try{
   const selected=await chooseDestination(format);
   if(selected)setOutput(selected);
   else if(!output)setPickerIssue('');
   return selected;
  }catch(cause){setPickerIssue(cause instanceof Error?cause.message:String(cause));return null;}
  finally{choosingRef.current=false;setChoosing(false);}
 };
 useEffect(()=>{onBusyChange?.(busy||choosing);},[busy,choosing,onBusyChange]);
 const options=(selected=range,at=frameTime):ExportOptions=>({format,...(format==='mov'?{codec:movCodec,alpha:is422(movCodec)?'none':alpha}:format==='mp4'&&videoCodec==='hevc'?{codec:videoCodec}:alphaImages.includes(format)?{alpha}:{}),width:format==='wav'?settings.width:Number(values.width),height:format==='wav'?settings.height:Number(values.height),fps:format==='wav'?settings.fps:Number(values.fps),start:format==='png'?at:selected.start,duration:format==='png'?1/Number(values.fps):Number(exportDurationFromInputs(String(selected.start),String(selected.end))),quality,...(format!=='wav'&&motionBlur&&capabilities?.motionBlur?{motionBlur}:{})});
 const previewRevision=preview?.kind==='standard'?preview.state.document.revision:preview?.frame.document.revision;
 const previewKey=(r:ExportOptions,at:number)=>JSON.stringify([r.format,r.codec,r.alpha,r.width,r.height,r.fps,r.start,r.duration,r.quality,r.motionBlur?.shutterAngle,r.motionBlur?.samples,at,preview?.buildId,preview?.generation,previewRevision]);
 const visiblePreview=rendered?.key===previewKey(options(),previewTime)?rendered:undefined;
 if(draft)draft.current={format,codec,mp4Codec,otherFps:otherFps.current,gifFps:gifFps.current,alpha,motionBlur,values,range,boundaries,frameTime,frameInput,previewTime,quality,output,download,customSize,customFps};
 const planRef=useRef(plan);planRef.current=plan;
 useEffect(()=>{
  let active=true;setResult(undefined);setError('');setPlanError('');
  let timer:ReturnType<typeof setTimeout>;
  const check=()=>{
   if(!active)return;
   if(busyRef.current||choosingRef.current||lockedRef.current){timer=setTimeout(check,150);return;}
   if(format!=='wav'&&(!values.width.trim()||!values.height.trim()||!values.fps.trim()))return;
   void planRef.current(options()).then(value=>{if(active&&!busyRef.current&&!lockedRef.current)setResult(value);},cause=>{if(active&&!busyRef.current&&!lockedRef.current)setPlanError(cause instanceof Error?cause.message:String(cause));});
  };
  timer=setTimeout(check,150);
  return()=>{active=false;clearTimeout(timer);};
 },[values.width,values.height,values.fps,range.start,range.end,frameTime,quality,format,movCodec,videoCodec,alpha,motionBlur,capabilities?.motionBlur]);
 const sizes=[...new Set([`${settings.width}x${settings.height}`,'1280x720','1920x1080','2560x1440','3840x2160'])];
 const changeFormat=(next:ExportOptions['format'])=>{
  if(next===format||!formatAvailable(next,capabilities))return;
  if(next==='gif'){otherFps.current=values.fps;setValues({...values,fps:gifFps.current});}
  if(format==='gif'){gifFps.current=values.fps;setValues({...values,fps:otherFps.current});}
  playback.pause();setOutput(null);setPickerIssue(null);setFormat(next);setTimeError('');
  if(next==='png'){setFrameTime(previewTime);setFrameInput(String(previewTime));}
  setResult(undefined);
 };
 const run=async(action?:(request:ExportOptions)=>Promise<void>)=>{
  if(busyRef.current||choosingRef.current||lockedRef.current)return;
  playback.pause();
  if(!commitTime()){
   const fields=timeFields.current?.querySelectorAll('input');
   const from=Number(boundaries.start),to=Number(boundaries.end);
   const invalidStart=!boundaries.start.trim()||!Number.isFinite(from)||from<0||from>=settings.duration
    ||(boundaries.end.trim()!==''&&Number.isFinite(to)&&to>0&&from>=to&&from!==range.start);
   fields?.[format==='png'||invalidStart?0:1]?.focus();return;
  }
  const requested=options(parsedRange??range,Number(frameInput));
  busyRef.current=true;setBusy(true);setActionBusy(Boolean(action));setError('');
  try{
   if(format!=='wav'&&(!values.width.trim()||!values.height.trim()||!values.fps.trim()))throw new Error('请填写完整的导出配置');
   if(format==='mov'&&!formatAvailable('mov',capabilities))throw new Error('当前宿主不支持 ProRes 导出。');
   const destination=!action&&chooseLocation?(output??await choose()):null;
   if(!action&&chooseLocation&&!destination)return;
   const prepared=await plan(requested);setResult(prepared);
   if(action)await action(prepared.request);else await start(prepared.request,destination||undefined);
  }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  finally{busyRef.current=false;setBusy(false);setActionBusy(false);}
 };
 const observe=async(action:()=>Promise<void>)=>{
  if(busyRef.current||choosingRef.current)return;
  playback.pause();busyRef.current=true;setBusy(true);setActionBusy(true);setError('');
  try{await action();}
  catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  finally{busyRef.current=false;setBusy(false);setActionBusy(false);}
 };
 const generatePreview=(kind:'frame'|'clip')=>run(async requested=>{
  if(!renderPreview)return;
  const controller=new AbortController();previewController.current=controller;
  setPreviewRunning(true);setPreviewCancelling(false);setPreviewJob(undefined);setRendered(undefined);
  const end=requested.start+requested.duration;
  const last=kind==='clip'?end-Math.min(1,requested.duration):exportSampleTime({start:requested.start,end},requested.fps);
  const at=requested.format==='png'?requested.start:Math.max(requested.start,Math.min(last,previewTime));
  setPreviewTime(at);
  try{
   const result=await renderPreview(requested,{kind,time:at},controller.signal,setPreviewJob);
   controller.signal.throwIfAborted();
   setRendered({key:previewKey(requested,at),url:URL.createObjectURL(result.blob),format:result.format});
  }catch(cause){if(!controller.signal.aborted)throw cause;}
  finally{previewController.current=undefined;setPreviewRunning(false);setPreviewCancelling(false);}
 });
 const destination=chooseLocation?output?.name??text('请选择保存位置'):text('用浏览器下载');
 const previewStatus=previewRunning
  ? previewCancelling?'正在取消并清理':'正在生成导出效果…'
  : visiblePreview?'已显示导出效果；修改设置后请重新生成。'
   : format!=='wav'&&motionBlur&&capabilities?.motionBlur?'实时预览不包含导出运动模糊，点击生成以检查效果。':'';
 const estimatedSize=result?.estimatedBytes==null?null:result.estimatedBytes<1024*1024?`${Math.max(.1,result.estimatedBytes/1024).toFixed(1)} KB`:`${(result.estimatedBytes/1024/1024).toFixed(1)} MiB`;
 const problem=error||planError;
 const needsAttention=Boolean(problem||timeError);
 return <>
  <header className="studio-export-header">
   <DialogTitle>{text(exportFormats[format].title)}</DialogTitle>
   <span className="studio-export-machine-status" data-state={busy||locked?'busy':needsAttention?'error':result&&!pendingTime?'ready':'idle'}>
    <i aria-hidden="true"/>{text(busy||locked?actionBusy||locked?'正在处理…':'正在准备…':needsAttention?'检查导出设置':pendingTime?'时间待确认':result?'准备输出':'确认导出设置')}
   </span>
  </header>
  <DialogDescription className="sr-only">{text('设置输出尺寸与采样范围。修改 FPS 不改变作品的秒数时间。')}</DialogDescription>
  <div className="studio-export-workspace">
   <section className="studio-export-monitor" aria-label={text('导出范围预览')}>
    <ExportPreviewMonitor input={preview} rendered={visiblePreview} time={previewTime} width={visiblePreview?Number(values.width):settings.width} height={visiblePreview?Number(values.height):settings.height} disabled={controlsBusy}
     playable={format!=='png'} playing={playback.playing} toggle={()=>{if(!pendingTime||commitTime())playback.toggle();}} pause={playback.pause} ready={playback.ready} error={playback.error}/>
    {renderPreview&&<div className="studio-export-effect-preview">
     <div className="studio-export-preview-tools">
      {format!=='wav'&&<Button type="button" variant="outline" data-telemetry-id="export.preview.frame" disabled={controlsBusy} onClick={()=>void generatePreview('frame')}>{text('预览当前帧效果')}</Button>}
      {format!=='png'&&<Button type="button" variant="outline" data-telemetry-id="export.preview.clip" disabled={controlsBusy} onClick={()=>void generatePreview('clip')}>{text(format==='wav'?'试听 1 秒':'预览 1 秒片段')}</Button>}
      {visiblePreview&&<Button type="button" variant="ghost" data-telemetry-id="export.preview.live" disabled={controlsBusy} onClick={()=>setRendered(undefined)}>{text('返回实时预览')}</Button>}
      {previewRunning&&<Button type="button" variant="outline" data-telemetry-id="export.preview.cancel" disabled={previewCancelling} onClick={()=>{setPreviewCancelling(true);previewController.current?.abort();}}>{text(previewCancelling?'正在取消…':'取消预览')}</Button>}
     </div>
      <small role="status" className={previewStatus?undefined:'sr-only'}>{previewStatus&&text(previewStatus)}{format!=='wav'&&previewRunning&&previewJob?.progress?` ${previewJob.progress.completed}/${previewJob.progress.total}`:''}</small>
      {visiblePreview&&format==='mov'&&<small>{text('单帧预览保留透明；片段预览为不透明 MP4。')}</small>}
      {visiblePreview&&format==='gif'&&<small>{text('当前帧以 PNG 预览；查看 GIF 调色和透明效果，请预览片段。')}</small>}
    </div>}
    <div className="studio-export-deck-controls">
     <ExportRangeTimeline duration={settings.duration} fps={fps} time={previewTime} range={format!=='png'?range:undefined} disabled={controlsBusy} seek={seek} trim={trim} begin={playback.pause}
      rangeLabel={text(format!=='png'?'导出范围':'画面时间')}
      rangeInputs={<div ref={timeFields} className="studio-export-range-inputs" role="group" aria-label={text(format!=='png'?'导出范围':'画面时间')}>
       {format!=='png'?<>
        <label><span>{text('起')}</span><ExportTimeInput compact label={text('导出起点（秒）')} value={boundaries.start} disabled={controlsBusy} invalid={Boolean(timeError)} begin={playback.pause} commit={()=>commitTime('start')} change={value=>changeBoundary('start',value)}/></label>
        <label><span>{text('止')}</span><ExportTimeInput compact label={text('导出终点（秒）')} value={boundaries.end} disabled={controlsBusy} invalid={Boolean(timeError)} begin={playback.pause} commit={()=>commitTime('end')} change={value=>changeBoundary('end',value)}/></label>
       </>:<ExportTimeInput compact label={text('画面时间（秒）')} value={frameInput} disabled={controlsBusy} invalid={Boolean(timeError)} commit={()=>commitTime()} change={value=>{setFrameInput(value);setTimeError('');}}/>}
       <small aria-hidden="true">s</small>
      </div>}/>
     <div className="studio-export-range-feedback" role={timeError?'alert':undefined}>
      {timeError?<span className="studio-field-error">{text(timeError)}</span>:format!=='png'?<span>{text('选区时长：{0} 秒',[Number((range.end-range.start).toFixed(3))])}</span>:null}
     </div>
     <ExportJogWheel time={previewTime} duration={settings.duration} fps={fps} disabled={controlsBusy} begin={playback.pause}
      contextKey={JSON.stringify([format,preview?.buildId,preview?.generation,preview?.kind==='standard'?preview.state.document.revision:preview?.frame.document.revision])} seek={seek}/>
     {playback.error&&<p className="studio-field-error" role="alert">{text(playback.error)}</p>}
    </div>
   </section>
   <div className="studio-export-options">
    <form id={formId} className="studio-export-settings" onSubmit={event=>{event.preventDefault();if(!controlsBusy)void run();}}>
      <section className="studio-export-section studio-export-fields" aria-label={text('导出设置')}>
       <label><span>{text('输出格式')}</span>
        <Select value={format} disabled={controlsBusy} onValueChange={value=>{if(isExportFormat(value))changeFormat(value);}}>
         <SelectTrigger data-telemetry-id="export.format" aria-label={text('输出格式')}><SelectValue/></SelectTrigger>
         <SelectContent position="popper" align="start">
          {(Object.keys(exportFormats) as ExportOptions['format'][]).filter(value=>formatAvailable(value,capabilities)).map(value=>{
           const spec=exportFormats[value];
           return <SelectItem key={value} value={value} data-telemetry-id={`export.format.${value}`}>{text(spec.label)} · {text(spec.detail)}</SelectItem>;
          })}
         </SelectContent>
        </Select>
       </label>
       {chooseDestination&&<label><span>{text('保存方式')}</span>
        <Select value={chooseLocation?'file':'download'} disabled={controlsBusy} onValueChange={value=>{setDownload(value==='download');setPickerIssue(null);}}>
         <SelectTrigger data-telemetry-id="export.destination.method" aria-label={text('保存方式')}><SelectValue/></SelectTrigger>
         <SelectContent position="popper" align="start">
          <SelectItem value="file" data-telemetry-id="export.destination.file">{text('保存到指定位置')}</SelectItem>
          <SelectItem value="download" data-telemetry-id="export.destination.download">{text('用浏览器下载')}</SelectItem>
         </SelectContent>
        </Select>
       </label>}
       {chooseLocation&&<div className="studio-export-file">
        {output&&<b title={output.name}>{output.name}</b>}
        <Button data-telemetry-id="components.history.export-settings-dialog.destination" type="button" variant="outline" disabled={controlsBusy} onClick={()=>void choose()}><FolderOpen size={15} aria-hidden="true"/>{text(choosing?'等待选择…':output?'更改位置':'选择保存位置')}</Button>
       </div>}
       {chooseLocation&&output&&<small className="studio-export-format-note">{text('导出完成后写入所选文件，请保持页面打开。')}</small>}
       {chooseLocation&&pickerIssue!==null&&<p className="studio-export-save-message" role={pickerIssue?'alert':'status'}>
        {text(output?'未能更改保存位置。':'未选定保存位置，导出尚未开始。')}{' '}{text('可以重新选择，或用浏览器下载。')}{pickerIssue&&` ${text(pickerIssue)}`}
       </p>}
     </section>
      {format==='wav'?<p className="studio-export-section studio-export-format-note">{text('选区混音 · 48 kHz · 24 位立体声 PCM')}</p>:
       <section className="studio-export-section studio-export-fields" aria-label={text('画面规格')}>
       <label><span>{text('导出分辨率')}</span>
        <Select value={customSize?'custom':`${values.width}x${values.height}`} disabled={controlsBusy} onValueChange={value=>{if(!value)return;if(value==='custom'){setCustomSize(true);return;}setCustomSize(false);const [width,height]=value.split('x');setValues({...values,width,height});}}>
          <SelectTrigger data-telemetry-id="components.history.export-settings-dialog.selecttrigger.002" aria-label={text('导出分辨率')} title={text('工程原始：{0} × {1}',[settings.width,settings.height])}><SelectValue/></SelectTrigger>
          <SelectContent position="popper" align="start">{sizes.map(value=><SelectItem data-telemetry-id="components.history.export-settings-dialog.selectitem.003" key={value} value={value}>{value.replace('x',' × ')}</SelectItem>)}<SelectItem data-telemetry-id="components.history.export-settings-dialog.selectitem.004" value="custom">{text('自定义')}</SelectItem></SelectContent>
        </Select>
       </label>
       <label><span>{text('帧率')}</span><Select value={customFps?'custom':values.fps} disabled={controlsBusy} onValueChange={value=>{if(!value)return;if(value==='custom'){setCustomFps(true);return;}setCustomFps(false);setValues({...values,fps:value});}}>
        <SelectTrigger data-telemetry-id="components.history.export-settings-dialog.selecttrigger.001" aria-label={text('输出 FPS')}><SelectValue/></SelectTrigger>
        <SelectContent position="popper" align="start">{[...new Set([...(format==='gif'?[10,15,20,25,50]:[23.976,24,25,29.97,30,50,59.94,60]),settings.fps,...(!customFps&&Number(values.fps)>0?[Number(values.fps)]:[])])].sort((a,b)=>a-b).map(value=><SelectItem data-telemetry-id="components.history.export-settings-dialog.selectitem.001" key={value} value={String(value)}>{value}</SelectItem>)}<SelectItem data-telemetry-id="components.history.export-settings-dialog.selectitem.002" value="custom">{text('自定义')}</SelectItem></SelectContent>
       </Select></label>
       {customSize&&(['width','height'] as const).map(name=><label key={name}><span>{text(name==='width'?'宽度':'高度')}</span><Input data-telemetry-id={`export.${name}`} type="number" aria-label={text(name==='width'?'宽度':'高度')} value={values[name]} disabled={controlsBusy} onChange={event=>setValues({...values,[name]:event.target.value})}/></label>)}
       {customFps&&<label><span>{text('自定义帧率')}</span><Input data-telemetry-id="export.fps" type="number" step="any" aria-label={text('自定义帧率')} value={values.fps} disabled={controlsBusy} onChange={event=>setValues({...values,fps:event.target.value})}/></label>}
       {format==='mp4'&&capabilities?.hevc&&<label><span>{text('视频编码')}</span><Select value={videoCodec} disabled={controlsBusy} onValueChange={v=>{if(v==='h264'||v==='hevc')setMp4Codec(v);}}><SelectTrigger data-telemetry-id="export.mp4.codec" aria-label={text('视频编码')}><SelectValue/></SelectTrigger><SelectContent>{capabilities.mp4!==false&&<SelectItem data-telemetry-id="export.mp4.h264" value="h264">H.264</SelectItem>}<SelectItem data-telemetry-id="export.mp4.hevc" value="hevc">H.265 / HEVC</SelectItem></SelectContent></Select></label>}
       {format==='mp4'&&capabilities?.mp4===false&&capabilities?.hevc&&<small className="studio-export-format-note" title={capabilities.mp4Issue}>{text('当前环境缺少可用的 H.264 编码器，已自动切换为 H.265 / HEVC。如需导出 H.264，请在 Windows 安装 Media Feature Pack，或通过 MH_FFMPEG 指定外部 FFmpeg。')}</small>}
       {format==='mov'&&
       <label><span>{text('ProRes 编码')}</span><Select value={movCodec} disabled={controlsBusy} onValueChange={value=>{setCodec(value as NonNullable<ExportOptions['codec']>);setResult(undefined);}}><SelectTrigger data-telemetry-id="export.prores.codec" aria-label={text('ProRes 编码')}><SelectValue/></SelectTrigger><SelectContent>{capabilities?.proRes422&&<><SelectItem data-telemetry-id="export.prores.422" value="prores-422">ProRes 422</SelectItem><SelectItem data-telemetry-id="export.prores.422-hq" value="prores-422-hq">ProRes 422 HQ</SelectItem></>}{capabilities?.proRes&&<><SelectItem data-telemetry-id="export.prores.4444" value="prores-4444">ProRes 4444</SelectItem><SelectItem data-telemetry-id="export.prores.4444-xq" value="prores-4444-xq">ProRes 4444 XQ</SelectItem></>}</SelectContent></Select></label>
       }
       {(format==='mov'||alphaImages.includes(format))&&
       <label><span>{text('背景')}</span><Select value={format==='mov'&&is422(movCodec)?'none':alpha} disabled={controlsBusy||format==='mov'&&is422(movCodec)} onValueChange={value=>{if(value==='none'||value==='straight'){setAlpha(value);setResult(undefined);}}}><SelectTrigger data-telemetry-id="export.alpha" aria-label={text('视频背景')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="export.alpha.straight" value="straight">{text('保留透明')}</SelectItem><SelectItem data-telemetry-id="export.alpha.none" value="none">{text('不透明')}</SelectItem></SelectContent></Select></label>
       }
       {format==='mp4'&&<label><span>{text('输出质量')}</span>
        <Select value={quality} disabled={controlsBusy} onValueChange={value=>{
         const choice=outputQualities.find(option=>option.id===value);
         if(choice){setQuality(choice.id);setResult(undefined);}
        }}>
         <SelectTrigger data-telemetry-id="export.quality" aria-label={text('导出质量')}><SelectValue/></SelectTrigger>
         <SelectContent>{outputQualities.map(({id,label})=><SelectItem key={id} value={id} data-telemetry-id={`export.quality.${id}`}>{text(label)}</SelectItem>)}</SelectContent>
        </Select>
       </label>}
       {capabilities?.motionBlur&&<>
        <div className="studio-export-blur-field">
         <div className="studio-export-blur-label">{text('运动模糊')} <InfoHelp label={text('运动模糊说明')} description={[
          text('开启后，每帧会渲染多次，导出会明显变慢。高质量的拖影更平滑，耗时也更长。'),
          text('作品已包含运动拖影时请关闭此项，避免重复模糊。普通景深或阴影模糊不受影响。'),
         ]}/></div>
         <Select value={blurPreset} disabled={controlsBusy} onValueChange={value=>{
          const preset=motionBlurPresets.find(option=>option.id===value);
          if(preset)setMotionBlur(preset.samples?{shutterAngle:motionBlur?.shutterAngle??180,samples:preset.samples}:undefined);
         }}>
          <SelectTrigger data-telemetry-id="export.blur.mode" aria-label={text('运动模糊')}><SelectValue/></SelectTrigger>
          <SelectContent>{motionBlurPresets.map(({id,label})=><SelectItem key={id} value={id} data-telemetry-id={`export.blur.mode.${id}`}>{text(label)}</SelectItem>)}</SelectContent>
         </Select>
       </div>
       {motionBlur&&<>
        <label><span>{text('快门角度')}</span><Select value={String(motionBlur.shutterAngle)} disabled={controlsBusy} onValueChange={value=>setMotionBlur({...motionBlur,shutterAngle:Number(value)})}><SelectTrigger data-telemetry-id="export.blur.shutter" aria-label={text('快门角度')}><SelectValue/></SelectTrigger><SelectContent>{[90,180,270,360].map(angle=><SelectItem key={angle} data-telemetry-id={`export.blur.shutter.${angle}`} value={String(angle)}>{angle}°</SelectItem>)}</SelectContent></Select></label>
         {blurPreset==='high'&&<details className="studio-export-blur-details">
         <summary>{text('采样质量')}</summary>
         <label><span>{text('每帧采样次数')}</span><Select value={String(motionBlur.samples)} disabled={controlsBusy} onValueChange={value=>setMotionBlur({...motionBlur,samples:Number(value)})}><SelectTrigger data-telemetry-id="export.blur.samples" aria-label={text('每帧采样次数')}><SelectValue/></SelectTrigger><SelectContent>{[highBlurSamples,16,32].map(samples=><SelectItem key={samples} data-telemetry-id={`export.blur.samples.${samples}`} value={String(samples)}>{text('{0} 次',[samples])}</SelectItem>)}</SelectContent></Select></label>
         <small>{text('采样越多，运动拖影越平滑，导出也越慢。')}</small>
        </details>}
       </>}
       </>}
       {format==='gif'&&<small className="studio-export-format-note">{text('循环动图，无声音；GIF 仅保留全透明或不透明像素。')}</small>}
       {format==='webp'&&<small className="studio-export-format-note">{text('无损循环动图，可保留半透明，无声音。')}</small>}
       {format==='apng'&&<small className="studio-export-format-note">{text('无损循环 PNG 动画，无声音。')}</small>}
       {format==='png-sequence'&&<small className="studio-export-format-note">{text('按顺序编号的 PNG 和帧率说明将保存为 ZIP。')}</small>}
      </section>}
     <p className="studio-export-notice"><Info size={13} aria-hidden="true"/>{text('导出期间暂停编辑和预览，完成或取消后恢复。')}</p>
     {problem&&<p role="alert" className="studio-field-error">{text(problem)}</p>}
    </form>
   </div>
  </div>
  <ActionBar className="studio-export-console-actions">
   <div className="studio-export-output-readout" role="status" aria-label={text('导出配置摘要')}>
    {needsAttention||pendingTime?<span>{text(needsAttention?'检查导出设置':'时间待确认')}</span>:result?<>
     <div title={format==='wav'?text('选区混音 · 48 kHz · 24 位立体声 PCM'):text('{0} 帧 · {1} × {2}',[result.frameCount,result.request.width,result.request.height])+(result.targetBitrate!==null?` · ${text('当前目标码率：{0}',[`${(result.targetBitrate/1000000).toFixed(1)} Mbps`])}`:'')}>
      <b>{format!=='png'?`${text(outputLabel(format,result.request.codec))} · ${text('成片时长：{0} 秒',[Number(result.encodedDuration.toFixed(3))])}`:text('单帧 PNG')}</b>
      <span>{format==='wav'?'48 kHz · PCM 24-bit':<>{result.request.width} × {result.request.height}{format!=='png'?` · ${result.request.fps} fps`:''}</>}</span>
     </div>
     <small title={destination}>{estimatedSize&&<span title={text('实际大小可能不同')}>{text('预计 {0}',[estimatedSize])} · </span>}{destination}</small>
    </>:<span>{text('正在检查配置…')}</span>}
   </div>
   <div className="studio-export-output-actions">
    <Button className="studio-export-action" data-telemetry-id="components.history.export-settings-dialog.button.001" type="button" variant="outline" disabled={controlsBusy} onClick={close}><X size={15}/>{text('取消')}</Button>
    <Button className="studio-export-action studio-export-start" data-telemetry-id="components.history.export-settings-dialog.button.003" type="submit" form={formId} disabled={controlsBusy}><ArrowUpRight size={15}/>{text(choosing?'等待选择…':busy&&!actionBusy?'正在准备…':'开始导出')}</Button>
    {actions?.({options:options(parsedRange??range,Number(frameInput)),busy:controlsBusy,run,observe})}
   </div>
  </ActionBar>
 </>;
}
