import type {MarkerTarget,CompositionSchema} from '@motionharness/sdk';
import {compositionInstanceNames,type CompositionDocument} from '@motionharness/core/composition';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from '@motionharness/ui/select';
import {useStudioI18n} from '../../lib/i18n.js';

export function MarkerTargetPicker({target,document,schema,disabled,change}:{target:MarkerTarget;document:CompositionDocument;schema:CompositionSchema;disabled:boolean;change(target:MarkerTarget):void}){
 const {text}=useStudioI18n(),names=compositionInstanceNames(document,schema);
 const instanceId=target.kind==='component'?document.rootInstanceId:target.instanceId;
 const instance=document.instances[instanceId];
 const parameters=instance?Object.entries(schema.components[instance.componentId].parameters):[];
 const chooseInstance=(id:string)=>change(target.kind==='parameter'?{kind:'parameter',instanceId:id,parameter:Object.keys(schema.components[document.instances[id].componentId].parameters)[0]??''}:target.kind==='timing'?{kind:'timing',instanceId:id,channel:target.channel}:{kind:'instance',instanceId:id});
 return <div className="studio-marker-target-picker">
  <Select value={target.kind} disabled={disabled} onValueChange={kind=>{
   if(kind==='component')change({kind:'component',componentId:instance?.componentId??Object.keys(schema.components)[0]});
   else if(kind==='instance')change({kind:'instance',instanceId});
   else if(kind==='timing')change({kind:'timing',instanceId,channel:'time-remap'});
   else if(parameters.length)change({kind:'parameter',instanceId,parameter:parameters[0][0]});
  }}><SelectTrigger data-telemetry-id="markers.target.kind" aria-label={text('标记目标类型')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.target.kind.instance" value="instance">{text('图层 / 对象')}</SelectItem><SelectItem data-telemetry-id="markers.target.kind.parameter" value="parameter" disabled={!parameters.length}>{text('参数')}</SelectItem><SelectItem data-telemetry-id="markers.target.kind.timing" value="timing">{text('时间与速度')}</SelectItem><SelectItem data-telemetry-id="markers.target.kind.component" value="component">{text('组件定义')}</SelectItem></SelectContent></Select>
  {target.kind==='component'?<Select value={target.componentId} disabled={disabled} onValueChange={componentId=>change({kind:'component',componentId})}><SelectTrigger data-telemetry-id="markers.target.component" aria-label={text('目标组件')}><SelectValue/></SelectTrigger><SelectContent>{!schema.components[target.componentId]&&<SelectItem data-telemetry-id="markers.target.component.missing" value={target.componentId} disabled>{target.componentId}</SelectItem>}{Object.keys(schema.components).map(id=><SelectItem data-telemetry-id="markers.target.component.option" value={id} key={id}>{id}</SelectItem>)}</SelectContent></Select>:
   <Select value={instanceId} disabled={disabled} onValueChange={chooseInstance}><SelectTrigger data-telemetry-id="markers.target.instance" aria-label={text('目标对象')}><SelectValue/></SelectTrigger><SelectContent>{!instance&&<SelectItem data-telemetry-id="markers.target.instance.missing" value={instanceId} disabled>{instanceId}</SelectItem>}{[...names].map(([id,name])=><SelectItem data-telemetry-id="markers.target.instance.option" value={id} key={id} disabled={target.kind==='parameter'&&!Object.keys(schema.components[document.instances[id].componentId].parameters).length}>{name}</SelectItem>)}</SelectContent></Select>}
  {target.kind==='parameter'&&<Select value={target.parameter} disabled={disabled||!parameters.length} onValueChange={parameter=>change({kind:'parameter',instanceId,parameter})}><SelectTrigger data-telemetry-id="markers.target.parameter" aria-label={text('目标参数')}><SelectValue/></SelectTrigger><SelectContent>{!parameters.some(([name])=>name===target.parameter)&&<SelectItem data-telemetry-id="markers.target.parameter.missing" value={target.parameter} disabled>{target.parameter}</SelectItem>}{parameters.map(([name,field])=><SelectItem data-telemetry-id="markers.target.parameter.option" value={name} key={name}>{field.label} · {name}</SelectItem>)}</SelectContent></Select>}
  {target.kind==='timing'&&<Select value={target.channel} disabled={disabled} onValueChange={channel=>change({kind:'timing',instanceId,channel:channel as 'timing'|'time-remap'})}><SelectTrigger data-telemetry-id="markers.target.timing" aria-label={text('时间目标')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.target.timing.clip" value="timing">{text('片段时间')}</SelectItem><SelectItem data-telemetry-id="markers.target.timing.remap" value="time-remap">{text('时间与速度')}</SelectItem></SelectContent></Select>}
 </div>;
}
