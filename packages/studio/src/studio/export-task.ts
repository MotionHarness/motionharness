import type {ExportOptions,ExportPlan} from '../components/history/ExportSettingsDialog.js';
import type {StudioExport} from './ExportDialog.js';
import type {StudioRequest,StudioTransport,StudioVersion} from './transport.js';

export interface ExportPreviewSelection {kind:'frame'|'clip';time:number}
export interface RenderedExportPreview {blob:Blob;format:'png'|'mp4'|'gif'|'webp'|'apng'|'wav'}
export type RenderExportPreview=(options:ExportOptions,selection:ExportPreviewSelection,signal:AbortSignal,progress:(task:StudioExport)=>void)=>Promise<RenderedExportPreview>;

/** The same host-owned task lifecycle for both renderers. Preview polls task
 * state only; frame preparation and media readiness remain host responsibilities. */
export function createExportTask<S extends StudioVersion>({request,transport,read,refresh,owner,validate,artifactUrl}:{
 request:StudioRequest;transport:Pick<StudioTransport,'flush'>;read():S;refresh():Promise<S>;owner:string;validate?(state:S):void;artifactUrl?(id:string):string;
}) {
 const version=(state:S)=>({expectedRevision:state.document.revision,expectedBuildId:state.buildId});
 const submit=async(options:ExportOptions,extra:Record<string,unknown>={})=>{
  await transport.flush();
  const state=await refresh();validate?.(state);
  return request<StudioExport>('exports/start',{...extra,...version(state),owner,initiator:{kind:'user'},request:options});
 };
 const status=(id:string,signal?:AbortSignal)=>request<StudioExport>(`exports/${id}/state`,undefined,{signal});
 const preview:RenderExportPreview=async(options,selection,signal,progress)=>{
  if(!artifactUrl)throw new Error('Export preview is unavailable');
  signal.throwIfAborted();
  // Do not abort start: even a closed dialog must receive the accepted task id
  // so it can cancel the owned render, rather than leave an orphaned job.
  const {id}=await submit(options,{preview:selection});
  let settled=false;
  try{
   await refresh();
   while(true){
    signal.throwIfAborted();
    const task=await status(id,signal);progress(task);
    if(!task.locked){
     settled=true;
     if(task.phase!=='completed'||!task.saved)throw new Error(task.error??(task.phase==='cancelled'?'预览已取消':'预览生成失败'));
     const response=await fetch(artifactUrl(id),{signal});
     if(!response.ok)throw new Error('预览文件读取失败');
     const blob=await response.blob();signal.throwIfAborted();
     const type=options.format;
     return {blob,format:selection.kind==='frame'?'png':type==='gif'||type==='webp'||type==='wav'?type:type==='png-sequence'||type==='apng'?'apng':'mp4'};
    }
    await new Promise(resolve=>setTimeout(resolve,150));
   }
  }finally{
   if(!settled){
    await request(`exports/${id}/cancel`,{});
    // The export slot is reusable only after browser/encoder cleanup.
    while(true){const task=await status(id);progress(task);if(!task.locked)break;await new Promise(resolve=>setTimeout(resolve,150));}
   }
   await refresh();
  }
 };
 return {
  plan:(options:ExportOptions)=>request<ExportPlan>('exports/plan',{...version(read()),request:options}),
  // The start reply already owns a job. Let the panel bind its destination
  // now; the Studio's regular state reads can recover independently.
  start:submit,status,preview,
  async cancel(id:string){await request(`exports/${id}/cancel`,{});await refresh();},
 };
}
