import { useStudioI18n } from "../../lib/i18n.js";
import { useRef,useState } from "react";
import { Button } from "@motionharness/ui/button";
import { FolderDown } from 'lucide-react';
export function ProjectSavePanel({locked,save}:{locked:boolean;save():Promise<{output:string;saved:boolean}|null>}){
 const {text}=useStudioI18n();
 const [pending,setPending]=useState(false),[error,setError]=useState(""),[saved,setSaved]=useState<{output:string;saved:boolean}|null>(null);
 const busy=useRef(false);
 const run=async()=>{
  if(locked||busy.current)return;
  busy.current=true;setPending(true);setError("");setSaved(null);
  try{const result=await save();if(result)setSaved(result);}
  catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  finally{busy.current=false;setPending(false);}
 };
 return <div className="studio-project-file-save">
  <p className="studio-field-description">{text("选择文件名和保存位置，将当前工程保存为可再次编辑的 .vmg 文件。")}</p>
  <Button data-telemetry-id="components.history.project-save-panel.button.001" type="button" variant="outline" disabled={locked||pending} onClick={()=>void run()}><FolderDown size={15}/>{text(pending?"保存中…":"导出工程（.vmg）")}</Button>
  {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
  {saved&&<p role="status">{text(saved.saved?"已保存：{0}":"已交给浏览器下载：{0}",[saved.output])}</p>}
 </div>;
}
