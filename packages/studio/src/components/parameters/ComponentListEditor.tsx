import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from "lucide-react";
import { Button } from "@motionharness/ui/button";
import { useStudioI18n } from "../../lib/i18n.js";
export type ListChange = { operation: "add" | "duplicate" | "remove" | "move"; instanceId?: string; index?: number };
export function ComponentListEditor({label,items,minItems=0,maxItems=Infinity,locked,children,commit}:{
  label:string;items:readonly {id:string;label:string}[];minItems?:number;maxItems?:number;locked:boolean;
  children?:ReactNode;commit(change:ListChange):Promise<void>;
}) {
  const {text}=useStudioI18n();
  const [pending,setPending]=useState(false),[error,setError]=useState("");
  const gate=useRef(false);
  const actions=useRef({locked,commit});
  useLayoutEffect(()=>{actions.current={locked,commit};},[locked,commit]);
  const run=useCallback((change:ListChange)=>{
    if(actions.current.locked||gate.current)return;
    gate.current=true;setPending(true);setError("");
    void actions.current.commit(change).catch(cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>{gate.current=false;setPending(false);});
  },[]);
  return <section className="studio-component-list" aria-label={label} aria-busy={pending}>
    <header><strong>{label}</strong><span>{text("{0} 项",[items.length])}</span></header>
    {children}
    <Button data-telemetry-id="components.parameters.component-list-editor.button.001" variant="outline" size="sm" disabled={locked||pending||items.length>=maxItems} onClick={()=>run({operation:"add"})}><Plus size={13}/>{text("添加一项")}</Button>
    <ol>{items.map((item,index)=><ComponentListRow key={item.id} id={item.id} label={item.label} index={index}
      busy={locked||pending} atMaximum={items.length>=maxItems} atMinimum={items.length<=minItems}
      last={index===items.length-1} run={run}/>)}</ol>
    {pending&&<p role="status">{text("正在保存…")}</p>}{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
  </section>;
}

const ComponentListRow = memo(function ComponentListRow({id,label,index,busy,atMaximum,atMinimum,last,run}:{
 id:string;label:string;index:number;busy:boolean;atMaximum:boolean;atMinimum:boolean;last:boolean;run(change:ListChange):void;
}) {
 const {text}=useStudioI18n();
 return <li data-list-instance={id}>
      <span className="studio-list-item-index" aria-label={text("第 {0} 项",[index+1])}>{index+1}</span>
      <span className="studio-list-item-label" title={label}>{label}</span>
      <div className="studio-list-item-actions">
        <Button data-telemetry-id="components.parameters.component-list-editor.button.002" variant="ghost" size="icon-xs" aria-label={text("复制{0}",[label])} title={text("复制")} disabled={busy||atMaximum} onClick={()=>run({operation:"duplicate",instanceId:id})}><Copy size={12}/></Button>
        <Button data-telemetry-id="components.parameters.component-list-editor.button.003" variant="ghost" size="icon-xs" aria-label={text("将{0}在排列中前移",[label])} title={text("排列前移（影响布局位置）")} disabled={busy||index===0} onClick={()=>run({operation:"move",instanceId:id,index:index-1})}><ArrowUp size={12}/></Button>
        <Button data-telemetry-id="components.parameters.component-list-editor.button.004" variant="ghost" size="icon-xs" aria-label={text("将{0}在排列中后移",[label])} title={text("排列后移（影响布局位置）")} disabled={busy||last} onClick={()=>run({operation:"move",instanceId:id,index:index+1})}><ArrowDown size={12}/></Button>
        <Button data-telemetry-id="components.parameters.component-list-editor.button.005" variant="ghost" size="icon-xs" aria-label={text("删除{0}",[label])} title={text("删除")} disabled={busy||atMinimum} onClick={()=>run({operation:"remove",instanceId:id})}><Trash2 size={12}/></Button>
      </div>
    </li>;
});
