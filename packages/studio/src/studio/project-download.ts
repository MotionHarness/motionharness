import { chooseExportFile, exportFileName, supportsExportFilePicker } from './export-file.js';

/** Download the saved working state without turning it into a checkpoint. */
export async function requestProjectDownload(url:string,fetcher:typeof fetch=fetch):Promise<Blob>{
 const response=await fetcher(url);
 if(!response.ok){
  let message="工程导出失败，请稍后重试。";
  try{const result=await response.json();if(typeof result.error==="string")message=result.error;}catch{/* Preserve an actionable error for non-JSON gateway responses. */}
  throw new Error(message);
 }
 const blob=await response.blob();
 if(!blob.size)throw new Error("工程文件为空，请重新导出。");
 return blob;
}
export function startProjectDownload(blob:Blob,name:string){
 const url=URL.createObjectURL(blob),link=document.createElement("a");
 link.href=url;link.download=exportFileName(name,'vmg');
 try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),60000);}
}

/** A successful unrelated write cannot clear an unsaved note. Check both
 * the local marker queue and the transport before requesting any archive. */
export async function prepareProjectArchive(saveMarkerDetails:()=>Promise<boolean>,flushMarkerNotes:()=>Promise<void>,flushWrites:()=>Promise<void>){
 if(!await saveMarkerDetails())throw new Error('请先确认或取消当前编辑，再导出。');
 try{await flushWrites();}finally{await flushMarkerNotes();}
}

/** Do not create even an empty destination for a blocked archive. If a long
 * save outlives the click's activation, use the ordinary browser download. */
export async function saveProjectFile({ name, prepare, download }: {
 name:string;prepare():Promise<void>;download():Promise<Blob>;
}):Promise<{output:string;saved:boolean}|null>{
 const controller=new AbortController(),abort=()=>controller.abort();
 window.addEventListener('pagehide',abort,{once:true});
 try{
  await prepare();
  controller.signal.throwIfAborted();
  const destination=supportsExportFilePicker()&&navigator.userActivation?.isActive!==false?await chooseExportFile('vmg',name):undefined;
  if(destination===null)return null;
  controller.signal.throwIfAborted();
  // The picker may stay open while the project receives new work.
  if(destination){await prepare();controller.signal.throwIfAborted();}
  const archive=await download();
  controller.signal.throwIfAborted();
  if(destination){await destination.write(archive,controller.signal);return {output:destination.name,saved:true};}
  startProjectDownload(archive,name);
  return {output:exportFileName(name,'vmg'),saved:false};
 }finally{window.removeEventListener('pagehide',abort);}
}
