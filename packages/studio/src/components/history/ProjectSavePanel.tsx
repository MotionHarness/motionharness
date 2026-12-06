import { useStudioI18n } from "../../lib/i18n.js";
import { useRef,useState } from "react";
import { Button } from "@motionharness/ui/button";
import { FolderDown,Upload } from 'lucide-react';
export function ProjectSavePanel({locked,save,publish}:{locked:boolean;save():Promise<{output:string;saved:boolean}|null>;publish?():Promise<void>}){
 const {text}=useStudioI18n();
 const [pending,setPending]=useState<"save"|"publish">(),[error,setError]=useState(""),[saved,setSaved]=useState<{output:string;saved:boolean}|null>(null);
 const busy=useRef(false);
 const run=async(action:"save"|"publish")=>{
  if(locked||busy.current)return;
  busy.current=true;setPending(action);setError("");setSaved(null);
  try{
   if(action==="publish")await publish?.();
   else setSaved(await save());
  }
  catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  finally{busy.current=false;setPending(undefined);}
 };
 return <div className="studio-project-file-save">
  <p className="studio-field-description">{text("选择文件名和保存位置，将当前工程保存为可再次编辑的 .vmg 文件。")}</p>
  <div className="studio-project-file-actions">
   <Button data-telemetry-id="components.history.project-save-panel.button.001" type="button" variant="outline" disabled={locked||Boolean(pending)} onClick={()=>void run("save")}>
    <FolderDown size={15}/>{text(pending==="save"?"保存中…":"导出工程（.vmg）")}
   </Button>
   {publish&&<Button data-telemetry-id="project.publish-template" type="button" variant="outline" disabled={locked||Boolean(pending)} onClick={()=>void run("publish")}>
    <Upload size={15}/>{text(pending==="publish"?"正在准备投稿…":"投稿模板…")}
   </Button>}
  </div>
  {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
  {saved&&<p role="status">{text(saved.saved?"已保存：{0}":"已交给浏览器下载：{0}",[saved.output])}</p>}
 </div>;
}
