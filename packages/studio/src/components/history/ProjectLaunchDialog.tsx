import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect,useId,useRef,useState } from "react";
import { Dialog,DialogContent,DialogTitle,DialogDescription } from "@motionharness/ui/dialog";
import { Input } from "@motionharness/ui/input";
import { Button } from "@motionharness/ui/button";
import { Select,SelectTrigger,SelectValue,SelectContent,SelectItem } from "@motionharness/ui/select";
import type { StudioProjectType } from "../workspace/ProjectTypeInfo.js";
export type ProjectLaunchMode="open"|"create"|"import";
export function ProjectLaunchDialog({mode,close,launch,navigate,returnFocusTo,projectType="standard",template}:{mode:ProjectLaunchMode|null;projectType?:StudioProjectType;returnFocusTo?:HTMLElement|null;template?:{initialDirectory?:string;onDirectoryChange?(value:string):void};close():void;launch(request:{operation:ProjectLaunchMode;directory:string;packagePath?:string;projectType?:StudioProjectType}):Promise<{url:string;directory:string}>;navigate(url:string):void}){
 const {text,locale}=useStudioI18n();
 const [directory,setDirectory]=useState(template?.initialDirectory??""),[packagePath,setPackagePath]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState("");const busy=useRef(false);
 const [selectedType,setSelectedType]=useState<StudioProjectType>(projectType);
 const typeId=useId();
 useEffect(()=>{setSelectedType(projectType);},[mode,projectType]);
 const english=locale==="en";
 const description=template ? (english?"Choose a new directory for this fixed template version. Existing projects stay unchanged.":"为该固定模板版本选择一个尚不存在的目录，已有工程不会被覆盖。") : mode==="open"
  ? (english?"Open an existing Standard or Pro project directory.":"打开已有的 Standard 或 Pro 工程目录。")
  : mode==="import"?text("将 .vmg 工程解包到新目录，再准备锁定依赖。")
  : selectedType==="standard"
    ? (english?"Choose a new directory for a Standard project using an ordinary browser scene.":"选择一个尚不存在的目录，创建使用普通浏览器场景的 Standard 工程。")
    : (english?"Choose a new directory for a Pro React project with layer, parameter and keyframe editing.":"选择一个尚不存在的目录，创建可编辑图层、参数和关键帧的 Pro React 工程。");
 const title=template?"创建并打开":mode==="create"?"新建工程":mode==="import"?"导入工程文件":"打开工程目录";
 return <Dialog open={mode!==null} onOpenChange={open=>{if(!open&&!busy.current)close();}}><DialogContent returnFocusTo={returnFocusTo} showCloseButton={!pending} onEscapeKeyDown={event=>{if(pending)event.preventDefault();}} onInteractOutside={event=>{if(pending)event.preventDefault();}}>
  <DialogTitle>{template?(english?"Create and open":"创建并打开"):text(title)}</DialogTitle><DialogDescription>{description}</DialogDescription>
  <form className="studio-project-launch" onSubmit={event=>{
    event.preventDefault();if(!mode||busy.current||!directory.trim()||mode==="import"&&!packagePath.trim())return;
    busy.current=true;setPending(true);setError("");void launch({operation:mode,directory:directory.trim(),...(mode==="import"?{packagePath:packagePath.trim()}:{}),...(mode==="create"?{projectType:selectedType}:{})})
      .then(result=>navigate(result.url)).catch(cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>{busy.current=false;setPending(false);});
  }}>
   {mode==="create"&&!template&&<div><label htmlFor={typeId}>{english?"Project type":"工程类型"}</label><Select value={selectedType} onValueChange={value=>setSelectedType(value as StudioProjectType)} disabled={pending}><SelectTrigger data-telemetry-id="components.history.project-launch-dialog.type" id={typeId} aria-label={english?"Project type":"工程类型"}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="components.history.project-launch-dialog.type.standard" value="standard">Standard</SelectItem><SelectItem data-telemetry-id="components.history.project-launch-dialog.type.pro" value="pro">Pro</SelectItem></SelectContent></Select></div>}
   {mode==="import"&&<label>{text("工程文件路径")}<Input data-telemetry-id="project.launch.package" aria-label={text("待导入的工程文件路径")} value={packagePath} onChange={event=>setPackagePath(event.target.value)} disabled={pending} placeholder={text("/Users/你的名字/Downloads/作品.vmg")}/></label>}
   <label>{text(mode==="open"?"工程目录":"新工程目录")}<Input data-telemetry-id="project.launch.directory" aria-label={text("工程目录路径")} value={directory} onChange={event=>{setDirectory(event.target.value);template?.onDirectoryChange?.(event.target.value);}} disabled={pending} placeholder={text("/Users/你的名字/Projects/作品")}/></label>
   {pending&&<p role="status">{text("正在准备工程与依赖，完成后将切换页面…")}</p>}{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
   <div className="studio-table-actions"><Button data-telemetry-id="components.history.project-launch-dialog.button.001" type="submit" disabled={pending||!directory.trim()||mode==="import"&&!packagePath.trim()}>{template?(english?"Create and open":"创建并打开"):text(title)}</Button><Button data-telemetry-id="components.history.project-launch-dialog.button.002" type="button" variant="ghost" disabled={pending} onClick={close}>{text("取消")}</Button></div>
  </form>
 </DialogContent></Dialog>;
}
