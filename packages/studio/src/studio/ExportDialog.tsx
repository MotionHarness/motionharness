import {StudioDiagnosticNotice} from '../components/workspace/DiagnosticNotice.js';
import {isMissingMedia} from './feedback.js';
import type { NativeExportCodec } from '@motionharness/sdk/host/render';
import { isExportFormat, outputLabel } from './export-formats.js';
import { ExportMonitor } from "../components/history/ExportMonitor.js";
import { useStudioI18n } from "../lib/i18n.js";
import { useEffect, useState } from "react";
import { CheckCircle2, FileVideo } from "lucide-react";
import { DialogDescription, DialogTitle } from "@motionharness/ui/dialog";
import { Button } from "@motionharness/ui/button";
import type { ExportFileDelivery } from './export-file.js';
import {emitStudioTelemetry} from './ui-telemetry.js';

export interface StudioExport {
  id: string; phase: string; locked: boolean; cancelRequested: boolean; rendered: boolean; saved: boolean;
  /** Optional host-owned workflow identity, retained across page reloads. */
  owner?: string;
  initiator?: {kind: 'user'|'agent'|'cli';name?:string};
  startedAt?: number;
  buildId?: string; revision?: number;
  recordPerformance?: boolean;
  previewOnly?: boolean;
  error?: string; progress?: { completed: number; total: number };
  preview?:{frame:number;time:number;base64:string};
  request?:{format:string;codec?:NativeExportCodec;width:number;height:number;fps:number;start:number;duration:number};
}
export const exportPhases:Record<string,string>={preparing:"正在准备画面与素材",'awaiting-action':"等待导出准备完成",rendering:"正在渲染",paused:"导出已暂停",resuming:"正在恢复导出",finalizing:"正在完成编码",cancelling:"正在取消并清理",saving:"正在保存",completed:"导出完成",failed:"导出失败",cancelled:"导出已取消"};
/** Result content; ExportPanel owns the dialog and dismissal lifecycle. */
export function ExportDialog({ task, cancel, artifactUrl, downloadName, saveFile, delivery, onBusyChange, onClose, onConfigure }: {
  onBusyChange?(busy:boolean):void;onClose():void;onConfigure():void;
  task: StudioExport | null | undefined; cancel(): void; artifactUrl?:string;downloadName?:string;
  saveFile?():Promise<void>;delivery?:ExportFileDelivery;
}) {
  const {text}=useStudioI18n();
  const [savingCopy,setSavingCopy]=useState(false),[fileError,setFileError]=useState('');
  useEffect(()=>{setFileError('');},[task?.id]);
  useEffect(()=>{onBusyChange?.(savingCopy);},[savingCopy,onBusyChange]);
  const successful=task?.phase==='completed'&&task.saved;
  const writing=delivery?.status==='saving'||delivery?.status==='pending'&&successful;
  const closeLocked=Boolean(savingCopy||writing);
  const delivered=delivery?.status==='saved';
  const saveCopy=async()=>{
    if(savingCopy||writing||!saveFile)return;
    setSavingCopy(true);setFileError('');
    try{await saveFile();}catch(cause){setFileError(cause instanceof Error?cause.message:String(cause));}
    finally{setSavingCopy(false);}
  };
  return <>
      <header className="studio-export-header"><DialogTitle>{text(writing?"正在保存":task?.locked?"正在导出":successful?delivered?"文件已保存":"导出完成":task?.phase==='cancelled'?"导出已取消":"导出失败")}</DialogTitle><span className="studio-export-machine-status" data-state={writing||task?.locked?'busy':successful?'complete':task?.phase==='failed'?'error':'idle'}><i aria-hidden="true"/>{task?text(exportPhases[task.phase]??task.phase):null}</span></header>
      <div className="studio-export-workspace"><ExportMonitor audioOnly={task?.request?.format==='wav'} audioUrl={successful?artifactUrl:undefined} complete={successful} phase={task?.phase} preview={task?.preview} progress={task?.progress} status={task?text(exportPhases[task.phase]??task.phase):undefined}/><div className="studio-export-options studio-export-result">
      <DialogDescription>{text(writing?"正在写入所选文件，请保持页面打开。":task?.locked?"本次导出使用开始时的版本，可继续编辑；后续修改不会包含在本次导出中。":successful?delivered?"文件已保存到你选择的位置。":saveFile?"渲染已完成，可以下载文件或选择保存位置。":"渲染结果已准备好，可以下载文件。":"作品可以继续编辑。")}</DialogDescription>
      {task?.request&&<div className="studio-export-summary"><span>{text("导出信息")}</span><b>{task.request.format==='wav'?text('选区混音 · 48 kHz · 24 位立体声 PCM'):<>{task.request.width} × {task.request.height} · {task.request.fps} FPS</>}</b><small>{isExportFormat(task.request.format)?text(outputLabel(task.request.format,task.request.codec)):task.request.format.toUpperCase()} · {Number(task.request.start.toFixed(3))}–{Number((task.request.start+task.request.duration).toFixed(3))} s</small></div>}
      {task?.error&&<StudioDiagnosticNotice title={text(isMissingMedia(task.error)?'导出所需的素材原件不可用':'导出失败')}
        advice={text(isMissingMedia(task.error)?'请找回素材原文件或替换素材，再试一次。':'请确认预览正常，检查导出设置后再试；仍失败时复制诊断以便排查。')} diagnostic={task.error}/>}
      {delivery&&task?.phase!=='failed'&&task?.phase!=='cancelled'&&<div className="studio-export-saved-file">
        {delivered?<CheckCircle2 aria-hidden="true" size={24}/>:<FileVideo aria-hidden="true" size={24}/>}
        <div><span>{text(delivered?'已保存文件':'保存文件')}</span><b>{delivery.name}</b><small>{text(delivered?'文件已保存到你选择的位置。':'导出完成后写入所选文件，请保持页面打开。')}</small></div>
      </div>}
      {(delivery?.status==='failed'||fileError)&&<StudioDiagnosticNotice title={text('文件保存失败。')}
        advice={text('渲染结果已保留，可以下载或重新选择保存位置。')} diagnostic={fileError||delivery?.error}/>}
      {savingCopy&&!writing&&<p role="status" className="studio-field-description">{text("请在保存窗口中选择文件名和位置。")}</p>}
      </div></div>
      <footer>{task?.locked?<><Button data-telemetry-id="studio.export-dialog.button.001" variant="outline" disabled={task.cancelRequested} onClick={cancel}>{text(task.cancelRequested?"等待清理完成…":"取消导出")}</Button><Button data-telemetry-id="export.continue-editing" onClick={onClose}>{text("继续编辑")}</Button></>:<>
        {successful&&artifactUrl&&!closeLocked&&<Button data-telemetry-id="export.result.download" variant={delivered?'outline':'default'} asChild><a data-telemetry-id="studio.export-dialog.button.002" href={artifactUrl} download={downloadName??true} onClick={event=>emitStudioTelemetry(event.currentTarget,'export.download_requested',{operation_id:task?.id})}>{text("下载导出文件")}</a></Button>}
        {successful&&saveFile&&<Button variant="outline" data-telemetry-id="studio.export-dialog.save" disabled={savingCopy||writing} onClick={()=>void saveCopy()}>{text(writing?'正在保存…':savingCopy?'等待选择…':delivered?'另存为…':'选择位置并保存')}</Button>}
        {onConfigure&&<Button data-telemetry-id="studio.export-dialog.configure" variant="outline" disabled={closeLocked} onClick={onConfigure}>{text("再次导出")}</Button>}
        <Button data-testid="export-dialog-close" data-telemetry-id="studio.export-dialog.button.003" variant="outline" disabled={closeLocked} onClick={()=>{if(task&&!closeLocked){onClose();}}}>{text("关闭")}</Button>
      </>}</footer>
  </>;
}
