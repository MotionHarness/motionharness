import {exportInitiator} from '../components/workspace/ExportStatus.js';
import type { NativeExportFormat } from '@motionharness/sdk/host/render';
import { isExportFormat } from './export-formats.js';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Dialog, DialogContent } from '@motionharness/ui/dialog';
import { CornerFrame } from '@motionharness/ui/decoration';
import { Button } from '@motionharness/ui/button';
import { ExportSettingsDialog, type ExportSettingsDraft } from '../components/history/ExportSettingsDialog.js';
import { ExportDialog, type StudioExport } from './ExportDialog.js';
import { chooseExportFile, exportFileName, supportsExportFilePicker, type ExportFileDelivery, type ExportFileDestination } from './export-file.js';
import { useStudioI18n } from '../lib/i18n.js';
import {emitStudioTelemetry} from './ui-telemetry.js';

export interface ExportDismissal { read(): string | null; write(id: string | null): void }

/** One surface follows the task from configuration through browser file delivery. */
export function ExportPanel({ open, setOpen, configuration, result, fileName, presentExport }: {
  open:boolean;setOpen(open:boolean):void;fileName:string;
  presentExport?(task:StudioExport):boolean;
  configuration:Omit<ComponentProps<typeof ExportSettingsDialog>,'start'|'close'|'draft'|'onBusyChange'|'chooseDestination'|'locked'>&{start(options:Parameters<ComponentProps<typeof ExportSettingsDialog>['start']>[0]):Promise<StudioExport>};
  result:Pick<ComponentProps<typeof ExportDialog>,'task'>&{status(id:string,signal:AbortSignal):Promise<StudioExport>;artifactUrl(id:string):string;cancel(id:string):void;dismissal?:ExportDismissal};
}) {
  const {text}=useStudioI18n();
  const [view,setView]=useState<'settings'|'result'>('settings');
  const [busy,setBusy]=useState(false);
  const [deliveries,setDeliveries]=useState<Record<string,ExportFileDelivery>>({});
  const [receipt,setReceipt]=useState<StudioExport>();
  const pending=useRef(new Map<string,ExportFileDestination>());
  const transfers=useRef(new Map<string,AbortController>());
  const seen=useRef<string|null>(null);
  const activePreview=useRef<string|null>(null);
  const draft=useRef<ExportSettingsDraft|undefined>(undefined);
  const dialog=useRef<HTMLDivElement>(null);
  // Follow our accepted job even if the host's most recent job changes.
  const observed=result.task?.id===receipt?.id?result.task:undefined;
  const task=receipt&&(!observed||observed.locked&&!receipt.locked)?receipt:result.task;
  const artifactUrl=task?result.artifactUrl(task.id):undefined;
  const status=useRef(result.status);status.current=result.status;
  const missingId=receipt?.locked&&!observed?receipt.id:undefined;
  const cancel=()=>{if(task)result.cancel(task.id);};
  const presented=Boolean(task&&!task.previewOnly&&presentExport?.(task)!==false);
  const showingResult=view==='result'&&presented;
  const delivery=task?deliveries[task.id]:undefined;
  const canChoose=supportsExportFilePicker();
  const saving=delivery?.status==='saving'||delivery?.status==='pending'&&task?.phase==='completed'&&task.saved;
  const locked=Boolean(task?.locked||busy||saving);
  const closeLocked=Boolean(saving||busy&&!task?.locked);
  const choose=(format:NativeExportFormat)=>chooseExportFile(format,fileName);
  const write=async(id:string,destination:ExportFileDestination,url:string)=>{
    const controller=new AbortController();transfers.current.set(id,controller);
    setDeliveries(previous=>({...previous,[id]:{name:destination.name,status:'saving'}}));
    try{
      await destination.write(url,controller.signal);
      emitStudioTelemetry(dialog.current,'export.delivery_saved',{operation_id:id});
      if(!controller.signal.aborted)setDeliveries(previous=>({...previous,[id]:{name:destination.name,status:'saved'}}));
    }catch(cause){
      emitStudioTelemetry(dialog.current,'export.delivery_failed',{operation_id:id,error_code:controller.signal.aborted?'cancelled':'save_error',error_stage:'delivery'});
      if(!controller.signal.aborted)setDeliveries(previous=>({...previous,[id]:{name:destination.name,status:'failed',error:cause instanceof Error?cause.message:String(cause)}}));
    }finally{transfers.current.delete(id);}
  };
  useEffect(()=>()=>{for(const controller of transfers.current.values())controller.abort();transfers.current.clear();pending.current.clear();},[]);
  useEffect(()=>{
    if(!missingId)return;
    const controller=new AbortController();
    const read=async()=>{
      let delay=300;
      try{
        const next=await status.current(missingId,controller.signal);
        if(controller.signal.aborted)return;
        setReceipt(current=>current?.id===missingId?next:current);
        if(!next.locked)return;
      }catch{delay=1000;/* The host may be temporarily unavailable. */}
      if(!controller.signal.aborted)timer=window.setTimeout(read,delay);
    };
    let timer=window.setTimeout(read,300);
    return()=>{controller.abort();window.clearTimeout(timer);};
  },[missingId]);
  useEffect(()=>{
    if(!task||!presented)return;
    const destination=pending.current.get(task.id);
    if(!destination)return;
    if(task.phase==='failed'||task.phase==='cancelled'){pending.current.delete(task.id);return;}
    if(task.phase!=='completed'||!task.saved||!artifactUrl)return;
    pending.current.delete(task.id);
    void write(task.id,destination,artifactUrl);
  },[task?.id,task?.phase,task?.saved,artifactUrl,delivery?.status,presented]);
  useEffect(()=>{
    if(receipt&&observed&&!observed.locked&&!saving)setReceipt(undefined);
  },[receipt,observed,saving]);
  useEffect(()=>{
    // Recover cancellation controls after a page reload during effect preview.
    // Keep it on settings; a preview never becomes a delivered export result.
    if(task?.previewOnly){
      if(task.locked&&activePreview.current!==task.id){activePreview.current=task.id;setView('settings');setOpen(true);}
      return;
    }
    if(activePreview.current){
      activePreview.current=null;
      // The host reveals the previous delivery when the preview unlocks. It is
      // available on the Recent tab, but we are still reviewing the effect.
      if(!task?.locked){seen.current=task?.id??null;return;}
    }
    // CLI renders already own file delivery. They may be Agent verification
    // renders and must not interrupt the user's current editor workflow.
    if(task&&exportInitiator(task)!=='user'&&!open)return;
    if(!task||!presented||seen.current===task.id)return;
    seen.current=task.id;
    let dismissed:string|null=null;
    try{dismissed=result.dismissal?.read()??null;}catch{/* Optional preference. */}
    if(task.locked||dismissed!==task.id){setView('result');setOpen(true);}
  },[task?.id,task?.owner,task?.initiator,task?.locked,open,result.dismissal,setOpen,presented]);
  const saveCopy=async()=>{
    if(!task||!presented||!artifactUrl)return;
    const id=task.id,url=artifactUrl;
    const destination=await choose(isExportFormat(task.request?.format)?task.request.format:'mp4');
    if(destination)await write(id,destination,url);
  };
  const close=()=>{
    if(closeLocked)return;
    setBusy(false);
    setOpen(false);
    if(task&&presented&&!task.locked){
      setReceipt(undefined);
      try{result.dismissal?.write(task.id);}catch{/* Optional preference. */}
    }
  };
  const configure=()=>{if(!task?.locked)setReceipt(undefined);setView('settings');};
  return <Dialog open={open} onOpenChange={next=>{if(next)setOpen(true);else close();}}>
    <CornerFrame asChild tone="neutral" surface><DialogContent ref={dialog} className="studio-export-dialog" data-complete={showingResult&&task?.phase==='completed'&&task.saved||undefined} aria-label={text('导出')} showCloseButton={!closeLocked}
      onKeyDownCapture={event=>{
        if(event.key!=='Escape'||event.nativeEvent.isComposing||closeLocked||(event.target as Element).closest('[role="dialog"]')!==dialog.current||dialog.current?.querySelector('.studio-export-jog[data-dragging], [data-export-time-editing]'))return;
        event.preventDefault();event.stopPropagation();close();
      }}
      onEscapeKeyDown={event=>{if(closeLocked||dialog.current?.querySelector('.studio-export-jog[data-dragging], [data-export-time-editing]'))event.preventDefault();}} onInteractOutside={event=>{if(closeLocked||dialog.current?.querySelector('.studio-export-jog[data-dragging]'))event.preventDefault();}}>
      <div>
        <nav className="studio-export-tabs" aria-label={text('导出面板')}>
          <Button data-telemetry-id="studio.export-panel.settings" variant="ghost" aria-pressed={!showingResult} disabled={locked} onClick={configure}>{text('导出设置')}</Button>
          <Button data-telemetry-id="studio.export-panel.result" variant="ghost" aria-pressed={showingResult} disabled={!presented||locked} onClick={()=>setView('result')}>{text(presented&&task?.locked?'导出进度':'最近导出')}</Button>
        </nav>
        {task?.previewOnly&&task.locked&&!busy&&<div className="studio-export-preview-tools" role="status"><span>{text('正在生成导出效果…')}</span><Button data-telemetry-id="export.preview.recover-cancel" variant="outline" disabled={task.cancelRequested} onClick={cancel}>{text(task.cancelRequested?'正在取消…':'取消预览')}</Button></div>}
      </div>
      {!showingResult?<ExportSettingsDialog {...configuration} locked={Boolean(task?.locked&&!presented)} chooseDestination={canChoose?choose:undefined} draft={draft} close={close} onBusyChange={setBusy}
        start={async(options,destination)=>{
          const accepted=await configuration.start(options);
          const {id}=accepted;
          if(destination){
            pending.current.set(id,destination);
            setDeliveries(previous=>({...previous,[id]:{name:destination.name,status:'pending'}}));
          }
          if(draft.current)draft.current.output=null;
          setReceipt(accepted);
          setView('result');setBusy(false);
        }}/>
        :<ExportDialog task={task} cancel={cancel} artifactUrl={artifactUrl} downloadName={isExportFormat(task?.request?.format)?exportFileName(fileName,task.request.format):undefined} delivery={delivery} saveFile={canChoose&&artifactUrl?saveCopy:undefined} onBusyChange={setBusy} onClose={close} onConfigure={configure}/>}
    </DialogContent></CornerFrame>
  </Dialog>;
}
