import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect,useId,useRef,useState } from "react";
import { Dialog,DialogContent,DialogTitle,DialogDescription } from "@motionharness/ui/dialog";
import { Button } from "@motionharness/ui/button";
import { Select,SelectTrigger,SelectValue,SelectContent,SelectItem } from "@motionharness/ui/select";
import type { StudioProjectType } from "../workspace/ProjectTypeInfo.js";
export type ProjectLaunchMode="open"|"create"|"import";
export type PickLocalPath=(kind:"directory"|"destination"|"vmg"|"file",english:boolean)=>Promise<{path:string|null}>;
export function ProjectLaunchDialog({mode,close,launch,navigate,pickPath,returnFocusTo,projectType="standard",template}:{mode:ProjectLaunchMode|null;projectType?:StudioProjectType;returnFocusTo?:HTMLElement|null;template?:{initialDirectory?:string;onDirectoryChange?(value:string):void};close():void;pickPath:PickLocalPath;launch(request:{operation:ProjectLaunchMode;directory:string;packagePath?:string;projectType?:StudioProjectType}):Promise<{url:string;directory:string}>;navigate(url:string):void}){
 const {text,locale}=useStudioI18n();
 const [directory,setDirectory]=useState(template?.initialDirectory??""),[packagePath,setPackagePath]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState("");const busy=useRef(false);
 const [selecting,setSelecting]=useState(false);
 const [selectedType,setSelectedType]=useState<StudioProjectType>(projectType);
 const typeId=useId();
 useEffect(()=>{setSelectedType(projectType);},[mode,projectType]);
 const english=locale==="en";
 const copy=(zh:string,en:string)=>english?en:zh;
 const description=template ? copy("选择保存位置并给工程命名。","Choose where to save the project and give it a name.") : mode==="open"
  ? (english?"Open an existing Standard or Pro project directory.":"打开已有的 Standard 或 Pro 工程目录。")
  : mode==="import"?copy("选择 .vmg 工程文件和新工程的保存位置。","Choose a .vmg file and where to save the imported project.")
  : selectedType==="standard"
    ? copy("创建使用普通浏览器场景的 Standard 工程。","Create a Standard project using a browser scene.")
    : copy("创建可编辑图层、参数和关键帧的 Pro 工程。","Create a Pro project with editable layers, parameters and keyframes.");
 const title=template?"创建并打开":mode==="create"?"新建工程":mode==="import"?"导入工程文件":"打开工程目录";
 const locked=pending||selecting;
 const choose=async(kind:Parameters<PickLocalPath>[0])=>{
  if(busy.current)return;
  busy.current=true;setSelecting(true);setError("");
  try{
   const {path}=await pickPath(kind,english);
   if(!path)return;
   if(kind==="vmg")setPackagePath(path);
   else {setDirectory(path);template?.onDirectoryChange?.(path);}
  }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  finally{busy.current=false;setSelecting(false);}
 };
 return <Dialog open={mode!==null} onOpenChange={open=>{if(!open&&!busy.current)close();}}><DialogContent returnFocusTo={returnFocusTo} showCloseButton={!locked} onEscapeKeyDown={event=>{if(busy.current)event.preventDefault();}} onInteractOutside={event=>{if(busy.current)event.preventDefault();}}>
  <DialogTitle>{template?(english?"Create and open":"创建并打开"):text(title)}</DialogTitle><DialogDescription>{description}</DialogDescription>
  <form className="studio-project-launch" onSubmit={event=>{
    event.preventDefault();if(!mode||busy.current||!directory||mode==="import"&&!packagePath)return;
    busy.current=true;setPending(true);setError("");void launch({operation:mode,directory,...(mode==="import"?{packagePath}:{}),...(mode==="create"?{projectType:selectedType}:{})})
      .then(result=>navigate(result.url)).catch(cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>{busy.current=false;setPending(false);});
  }}>
   {mode==="create"&&!template&&<div><label htmlFor={typeId}>{copy("工程类型","Project type")}</label><Select value={selectedType} onValueChange={value=>setSelectedType(value as StudioProjectType)} disabled={locked}><SelectTrigger data-telemetry-id="components.history.project-launch-dialog.type" id={typeId} aria-label={copy("工程类型","Project type")}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="components.history.project-launch-dialog.type.standard" value="standard">Standard</SelectItem><SelectItem data-telemetry-id="components.history.project-launch-dialog.type.pro" value="pro">Pro</SelectItem></SelectContent></Select></div>}
   {mode==="import"&&<div className="studio-project-path">
    <Button data-telemetry-id="project.launch.package" type="button" variant="outline" disabled={locked} onClick={()=>void choose("vmg")}>{copy("选择 .vmg 文件…","Choose .vmg file…")}</Button>
    {packagePath&&<span>{packagePath}</span>}
   </div>}
   <div className="studio-project-path">
    <Button data-telemetry-id="project.launch.directory" type="button" variant="outline" disabled={locked} onClick={()=>void choose(mode==="open"?"directory":"destination")}>{mode==="open"?copy("选择工程文件夹…","Choose project folder…"):copy("选择保存位置…","Choose save location…")}</Button>
    {directory&&<span>{directory}</span>}
   </div>
   {selecting&&<p role="status">{copy("请在系统窗口中完成选择…","Complete your selection in the system dialog…")}</p>}
   {pending&&<p role="status">{text("正在准备工程与依赖，完成后将切换页面…")}</p>}{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
   <div className="studio-table-actions"><Button data-telemetry-id="components.history.project-launch-dialog.button.001" type="submit" disabled={locked||!directory||mode==="import"&&!packagePath}>{template?copy("创建并打开","Create and open"):text(title)}</Button><Button data-telemetry-id="components.history.project-launch-dialog.button.002" type="button" variant="ghost" disabled={locked} onClick={close}>{text("取消")}</Button></div>
  </form>
 </DialogContent></Dialog>;
}
