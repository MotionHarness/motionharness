import { useState } from "react";
import { useStudioI18n } from "../../lib/i18n.js";
import type { CompositionSchema, InstanceReference } from "@motionharness/sdk";
import type { CompositionDocument } from "@motionharness/core/composition";
import { Button } from "@motionharness/ui/button";
import { NumericEditor } from "./NumericEditor.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@motionharness/ui/select";
export function SequenceEditor({document,schema,instanceId,parameter,locked,commit}:{document:CompositionDocument;schema:CompositionSchema;instanceId:string;parameter:string;locked:boolean;commit(change:Record<string,unknown>):Promise<void>}){
 const {text}=useStudioI18n();
 const owner=document.instances[instanceId],definition=schema.components[owner.componentId],list=definition.parameters[parameter],child=schema.components[list.componentId!];
 const isComputed=(name:string,component:typeof definition)=>Object.values(component.outputs??{}).some(output=>output.parameter===name);
 const progressFields=Object.entries(definition.parameters).filter(([name,field])=>field.kind==="number"&&!isComputed(name,definition));
 const itemFields=Object.entries(child.parameters).filter(([name,field])=>field.kind==="number"&&field.animatable&&!isComputed(name,child));
 const [progress,setProgress]=useState(""),[itemProgress,setItemProgress]=useState(""),[start,setStart]=useState(0),[end,setEnd]=useState(document.settings.duration),[duration,setDuration]=useState(document.settings.duration),[stagger,setStagger]=useState(0.1),[rate,setRate]=useState(30),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const [spacing,setSpacing]=useState<'fixed'|'fit'>('fixed'),[modeParameter,setModeParameter]=useState('');
 const modes=Object.entries(child.parameters).filter(([,field])=>field.kind==='select'&&field.options?.some(option=>option.value==='override'));
 const refs=owner.values[parameter] as InstanceReference[],missing=refs.filter(ref=>!document.instances[ref.$instance].tracks[itemProgress]).length;
 if(!progressFields.length||!itemFields.length)return null;
 const valid=progressFields.some(([name])=>name===progress)&&itemFields.some(([name])=>name===itemProgress);
 const select=(label:string,value:string,set:(value:string)=>void,fields:typeof progressFields)=><label><span>{text(label)}</span><Select value={value} onValueChange={set} disabled={locked||busy}><SelectTrigger data-telemetry-id="components.parameters.sequence-editor.selecttrigger.001" aria-label={text(label)}><SelectValue placeholder={text("选择声明的数值参数")}/></SelectTrigger><SelectContent>{fields.map(([name,field])=><SelectItem data-telemetry-id="components.parameters.sequence-editor.selectitem.002" key={name} value={name}>{field.label}</SelectItem>)}</SelectContent></Select></label>;
 return <details className="studio-sequence-editor"><summary>{text("补齐序列动画")}</summary>
  <p className="studio-field-description">{text("选择整体进度和逐项进度；只为尚无关键帧的项目生成动画，保留已有动画。")}</p>
  <label><span>{text("错峰策略")}</span><select value={spacing} disabled={locked||busy} onChange={event=>setSpacing(event.target.value as 'fixed'|'fit')}><option value="fixed">{text("固定间隔，每项保持时长")}</option><option value="fit">{text("固定总时长，缩短每项窗口")}</option></select></label>
  {modes.length>0&&<label><span>{text("生成后切换为绝对进度的参数（可选）")}</span><select value={modeParameter} disabled={locked||busy} onChange={event=>setModeParameter(event.target.value)}><option value="">{text("不修改组合方式")}</option>{modes.map(([name,field])=><option key={name} value={name}>{field.label}</option>)}</select></label>}
  {select("整体进度参数",progress,setProgress,progressFields)}{select("逐项进度参数",itemProgress,setItemProgress,itemFields)}
  {([["采样起点（秒）",start,setStart,0],["采样终点（秒）",end,setEnd,0],["序列时长（秒）",duration,setDuration,0.001],["错峰间隔（秒）",stagger,setStagger,0],["每秒采样数",rate,setRate,1]] as const).map(([label,value,set,min])=><label key={label}><span>{text(label)}</span><NumericEditor label={text(label)} value={value} min={min} contextKey={`${instanceId}:${parameter}`} disabled={locked||busy} onCommit={async value=>set(value)}/></label>)}
  {valid&&<p>{text("{0} / {1} 项待生成",[missing,refs.length])}</p>}
  <Button data-telemetry-id="components.parameters.sequence-editor.button.003" disabled={locked||busy||!valid||!missing} onClick={()=>{
   if(end<=start||end>document.settings.duration){setError("采样终点必须晚于起点，且不超过作品时长。");return;}
   setBusy(true);setError("");void commit({instanceId,parameter,progress,itemProgress,start,end,sampleRate:rate,...(modeParameter?{modeParameter}:{}),timing:{duration,stagger,spacing,easing:"linear"},expectedRevision:document.revision}).catch(cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>setBusy(false));
  }}>{text(busy?"正在生成…":"仅生成缺失动画")}</Button>{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
 </details>;
}
