import type { CompositionEditHistoryEntry } from "@motionharness/core/composition-history";
import { InspectorSection } from "../common/InspectorSection.js";
import { useStudioI18n } from "../../lib/i18n.js";
import { useRef, useState } from "react";
import { Redo2, RotateCcw, Save, Undo2 } from "lucide-react";
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";
import { HistoryTimeline } from './HistoryTimeline.js';
import { EmptyPoster } from '../common/Constructs.js';
export function ProjectHistoryPanel({edits = [],entries,cursor,locked,seekLocked,operation,createBlocked,create,restore,seek}: {
 edits?:readonly CompositionEditHistoryEntry[];
 entries:readonly {id:string;label:string;created:string}[];cursor:string|null;locked:boolean;seekLocked?:boolean;operation?:string;createBlocked?:string;
 /** Without these the product has no Checkpoints; only session edits are listed. */
 create?(label:string):Promise<void>;restore?(id:string):Promise<void>;seek?(id:string):Promise<void>;
}) {
 const {text}=useStudioI18n();
 const [label,setLabel]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
 const busy=useRef(false);
 const run=async(work:()=>Promise<void>,message:string)=>{
  if(locked||operation||busy.current)return;
  busy.current=true;setPending(true);setError("");setMessage("");
  try{await work();setMessage(message);}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{busy.current=false;setPending(false);}
 };
 const disabled=locked||Boolean(operation)||pending;
 const timeline = [
  ...edits.map(entry => ({kind:'edit' as const, entry, timestamp:entry.timestamp})),
  ...entries.map(entry => ({kind:'checkpoint' as const, entry, timestamp:Date.parse(entry.created)})),
 ].map((item,index)=>({...item,index,timestamp:Number.isFinite(item.timestamp)?item.timestamp:0}))
  .sort((a,b)=>b.timestamp-a.timestamp||b.index-a.index);
 return <InspectorSection className="studio-unified-history" title={text("创作历史")} meta={<small>{text("{0} 条",[timeline.length])}</small>}>

  <p className="studio-field-description">{text(create?"编辑记录保留于本次会话，点击记录可撤回或重做到该位置；Checkpoint 保存源码、参数和素材。最近的记录显示在上方。":"编辑记录保留于本次会话，点击记录可撤回或重做到该位置。最近的记录显示在上方。")}</p>
  {create&&<form className="studio-checkpoint-create" onSubmit={event=>{event.preventDefault();if(!label.trim()||createBlocked)return;void run(async()=>{await create(label.trim());setLabel("");},"Checkpoint 已创建");}}>
   <label htmlFor="checkpoint-label">{text("记录名称")}</label><Input data-telemetry-id="checkpoint.label" id="checkpoint-label" aria-label="Checkpoint label" value={label} disabled={disabled} onChange={event=>setLabel(event.target.value)} placeholder={text("例如：完成入场动画")}/>
   <Button data-telemetry-id="components.history.project-history-panel.button.001" type="submit" disabled={disabled||!label.trim()||Boolean(createBlocked)}><Save size={14}/>{text("创建 Checkpoint")}</Button>
  </form>}
  {create&&createBlocked&&<p className="studio-field-description">{text(createBlocked)}</p>}
  {(pending||operation)&&<p role="status">{text(operation==="restore"?"正在恢复源码、参数和素材…":"正在处理创作历史…")}</p>}
  {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}{message&&<p role="status">{text(message)}</p>}
  {entries.length>0&&<p className="studio-field-description">{text("恢复会替换当前工作并清空普通撤销记录。回到旧节点继续创建时，将替换其后的历史。")}</p>}
  {timeline.length?<HistoryTimeline items={timeline.map(item=>item.kind==='checkpoint'?{
   kind:'checkpoint', id:item.entry.id, timestamp:item.entry.created, label:item.entry.label, current:item.entry.id===cursor,
   action:restore&&<Button data-telemetry-id="components.history.project-history-panel.button.002" variant="outline" size="sm" disabled={disabled} aria-label={`Restore checkpoint ${item.entry.id}`} onClick={()=>void run(()=>restore(item.entry.id),text("已恢复“{0}”，可继续编辑源码和参数",[item.entry.label]))}><RotateCcw size={13}/>{text("恢复")}</Button>,
  }:{
   kind:'edit', id:item.entry.id, source:item.entry.source, timestamp:item.timestamp, current:item.entry.current, undone:item.entry.undone,
   label:<>{text(item.entry.label)}{item.entry.parameters.length?` · ${item.entry.parameters.map(value=>text(value)).join('、')}`:''}</>,
   action:seek&&!item.entry.current?<Button data-telemetry-id="components.history.project-history-panel.seek" variant="outline" size="sm" disabled={disabled||seekLocked} aria-label={`${item.entry.undone?'Redo':'Undo'} to edit ${item.entry.id}`} onClick={()=>void run(()=>seek(item.entry.id),text(item.entry.undone?"已重做到所选操作":"已撤回到所选操作"))}>{item.entry.undone?<Redo2 size={13}/>:<Undo2 size={13}/>}{text(item.entry.undone?"重做到此":"撤回至此")}</Button>:undefined,
  })}/>:<EmptyPoster en="VERSIONS · 00" zh="版本 · 00" title={<span className="studio-history-empty">{text(create?"还没有创作记录。编辑作品或创建 Checkpoint 后会显示在这里。":"还没有创作记录。编辑作品后会显示在这里。")}</span>}/>}

 </InspectorSection>;
}
