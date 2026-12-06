import { useStudioScope, inStudioScope } from '../../studio/scope.js';
import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, GripVertical, RotateCcw, Trash2 } from "lucide-react";
import { EFFECT_DEFINITIONS, effectParameter, type EffectTrack, type EffectInstance, type EffectType, type EffectValue } from "@motionharness/sdk/effects";
import { Button } from "@motionharness/ui/button";
import { CornerFrame } from "@motionharness/ui/decoration";
import { EffectCatalog, effectNames } from "./EffectCatalog.js";
import { ParameterField } from "../parameters/ParameterField.js";
import type { AssetReference } from "@motionharness/sdk";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@motionharness/ui/select";

const labels:Record<string,string>={enabled:"启用效果",intensity:"强度",radius:"半径",brightness:"亮度",contrast:"对比度",saturation:"饱和度",hue:"色相",grayscale:"灰度",sepia:"褐色",x:"水平偏移",y:"垂直偏移",blur:"模糊",spread:"扩散",color:"颜色",alpha:"使用透明轮廓",gradient:"渐变",size:"尺寸",amount:"数量",frequency:"频率",seed:"随机种子",asset:"纹理素材",blendMode:"混合模式",octaves:"细节层数",scale:"扭曲幅度",mask:"遮罩",position:"位置",mode:"模式",width:"宽度",slice:"切片"};
export function EffectStackPanel({label,stack,evaluated,contextKey,locked,edit,preview,assets,version,dropEffect,reset,hideCatalog=false,keyframeTarget}: {
  hideCatalog?:boolean;
  keyframeTarget?:{instanceId:string;parameter:string};
  label:string;stack:EffectInstance[];evaluated:EffectInstance[];contextKey:string;locked:boolean;
  edit(change:Record<string,unknown>):Promise<void>;
  reset?():Promise<void>;
  preview(change:Record<string,unknown>|undefined):void;
  assets:AssetReference[];
  dropEffect?(instanceId:string,payload:string):void;
  version:{expectedRevision:number;expectedBuildId:string};
}) {
  const {text}=useStudioI18n();
  const studioScope = useStudioScope();
  const [error,setError]=useState(""),[pending,setPending]=useState(false);
  const dragging=useRef<{id:string;context:string;version:typeof version;pointer:number;x:number;y:number;moved:boolean}|null>(null);
  const [dropTarget,setDropTarget]=useState<string|null>(null);
  const root=useRef<HTMLElement>(null);
  const cancel=()=>{dragging.current=null;setDropTarget(null);};
  useEffect(()=>{const key=(event:KeyboardEvent)=>{ if (!inStudioScope(studioScope, event)) return;if(event.key==="Escape"&&dragging.current){event.preventDefault();event.stopPropagation();cancel();}};window.addEventListener("blur",cancel);document.addEventListener("keydown",key,true);return()=>{dragging.current=null;window.removeEventListener("blur",cancel);document.removeEventListener("keydown",key,true);};},[]);
  useEffect(()=>{if(locked)cancel();},[locked]);
  const targetAt=(x:number,y:number)=>{const card=document.elementFromPoint(x,y)?.closest<HTMLElement>("[data-effect-order-id]");return card&&root.current?.contains(card)?card.dataset.effectOrderId:undefined;};
  async function apply(change:Record<string,unknown>){
    if(locked||pending)return;
    setPending(true);setError("");preview(undefined);
    try{await edit(change);}catch(cause){setError(cause instanceof Error?cause.message:String(cause));throw cause;}
    finally{setPending(false);}
  }
  const action=(change:Record<string,unknown>)=>void apply(change).catch(()=>{});
  return <section ref={root} className="studio-effects-panel" aria-label={text("{0}效果栈",[label])}>
    <header className="studio-effect-header"><h2>{label}</h2>{reset&&<Button data-telemetry-id="components.effects.effect-stack-panel.button.001" variant="ghost" size="icon-xs" disabled={locked||pending} aria-label={text("恢复{0}源码默认效果",[label])} title={text("恢复整个效果栈的当前源码默认值，替换现有效果和动画")}
      onClick={()=>{if(locked||pending)return;setPending(true);setError("");preview(undefined);void reset().catch(cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>setPending(false));}}><RotateCcw/></Button>}</header>
    {!hideCatalog && <EffectCatalog dropEffect={dropEffect} label={label} locked={locked||pending} version={version} add={type=>action({operation:"add",effect:{type}})} onDragStart={()=>preview(undefined)} />}
    {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
    {!stack.length&&<p className="studio-field-description">{text(hideCatalog ? "尚未添加效果。请从效果库添加。" : "尚未添加效果。选择上方效果应用到当前元素。")}</p>}
    <div className="studio-effect-stack">
      {stack.map((effect,index)=>{
        const current=evaluated.find(item=>item.id===effect.id)??effect;
        return <CornerFrame key={effect.id} asChild tone="neutral" surface><details open className="studio-effect-card" data-testid={`effect-card-${effect.id}`}
          data-drop-target={dropTarget===effect.id||undefined}
          data-effect-order-id={effect.id}>
          <summary>{text(effectNames[effect.type])}</summary>
          <div className="studio-effect-actions">
            <Button data-telemetry-id="components.effects.effect-stack-panel.button.002" variant="ghost" size="icon-xs" aria-label={text("拖动{0}排序",[text(effectNames[effect.type])])} disabled={locked||pending}
              style={{touchAction:"none",cursor:"grab"}} onPointerDown={event=>{
                if(locked||pending||event.button!==0)return;
                dragging.current={id:effect.id,context:contextKey,version:{...version},pointer:event.pointerId,x:event.clientX,y:event.clientY,moved:false};
                event.currentTarget.setPointerCapture(event.pointerId);
              }} onPointerMove={event=>{
                const active=dragging.current;if(!active||active.pointer!==event.pointerId)return;
                if(!active.moved&&Math.hypot(event.clientX-active.x,event.clientY-active.y)<6)return;
                if(!active.moved){active.moved=true;preview(undefined);}
                event.preventDefault();setDropTarget(targetAt(event.clientX,event.clientY)??null);
              }} onPointerUp={event=>{
                const active=dragging.current;if(!active||active.pointer!==event.pointerId)return;
                cancel();if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
                if(!active.moved||locked||pending)return;
                if(active.context!==contextKey){setError("工程或选区已变化，请重新拖动效果。");return;}
                const target=targetAt(event.clientX,event.clientY),index=stack.findIndex(item=>item.id===target);
                if(index>=0&&target!==active.id)action({operation:"move",effectId:active.id,index,...active.version});
              }} onPointerCancel={cancel} onLostPointerCapture={cancel}><GripVertical/></Button>
            <Button data-telemetry-id="components.effects.effect-stack-panel.button.003" variant="ghost" size="icon-xs" aria-label={text("上移{0}",[text(effectNames[effect.type])])} disabled={locked||pending||index===0} onClick={()=>action({operation:"move",effectId:effect.id,index:index-1})}><ArrowUp/></Button>
            <Button data-telemetry-id="components.effects.effect-stack-panel.button.004" variant="ghost" size="icon-xs" aria-label={text("下移{0}",[text(effectNames[effect.type])])} disabled={locked||pending||index===stack.length-1} onClick={()=>action({operation:"move",effectId:effect.id,index:index+1})}><ArrowDown/></Button>
            <Button data-telemetry-id="components.effects.effect-stack-panel.button.005" variant="ghost" size="icon-xs" aria-label={text("复制{0}",[text(effectNames[effect.type])])} disabled={locked||pending} onClick={()=>action({operation:"duplicate",effectId:effect.id})}><Copy/></Button>
            <Button data-telemetry-id="components.effects.effect-stack-panel.button.006" variant="ghost" size="icon-xs" aria-label={text("删除{0}",[text(effectNames[effect.type])])} disabled={locked||pending} onClick={()=>action({operation:"remove",effectId:effect.id})}><Trash2/></Button>
          </div>
          {["enabled",...(effect.type==="blend-mode"?[]:["intensity"]),...Object.keys(EFFECT_DEFINITIONS[effect.type])].map(name=>{
            const definition=effectParameter(effect.type,name),value=name==="enabled"?current.enabled:name==="intensity"?current.intensity:(current.params as Record<string,EffectValue>)[name];
            const change=(value:unknown)=>({operation:"set",effectId:effect.id,name,value:value as EffectValue});
            if(definition.kind==="asset")return <label key={name} className="studio-effect-asset"><span>{text(labels[name]??name)}</span>
              <Select value={(value as AssetReference|null)?.$asset??"none"} disabled={locked||pending} onValueChange={hash=>action(change(hash==="none"?null:assets.find(asset=>asset.$asset===hash)??null))}>
                <SelectTrigger data-telemetry-id="components.effects.effect-stack-panel.selecttrigger.007" aria-label={text(labels[name]??name)}><SelectValue placeholder={text("从素材中心选择图片")}/></SelectTrigger>
                <SelectContent><SelectItem data-telemetry-id="components.effects.effect-stack-panel.selectitem.008" value="none">{text("未选择")}</SelectItem>{assets.filter(asset=>asset.kind==="image").map(asset=><SelectItem data-telemetry-id="components.effects.effect-stack-panel.selectitem.009" key={asset.$asset} value={asset.$asset}>{asset.name}</SelectItem>)}</SelectContent>
              </Select></label>;
            return <ParameterField keyframeTracks={keyframeTarget?[{...keyframeTarget,effectId:effect.id,name}]:undefined} key={name} testId={`effect-${effect.id}-${name}`} contextKey={`${contextKey}:${effect.id}:${name}`}
              parameter={{kind:definition.kind,label:text(labels[name]??name),min:definition.min,max:definition.max,options:definition.options?.map(value=>({value,label:value})),animatable:["number","color","boolean","select"].includes(definition.kind)}}
              value={value} disabled={locked||pending} animated={Boolean((effect.tracks as Record<string,EffectTrack>|undefined)?.[name])}
              onCommit={value=>apply(change(value))} onPreview={value=>preview(value===undefined?undefined:change(value))}
              onReset={()=>apply(change(definition.default))}
              resetDescription={text((effect.tracks as Record<string,EffectTrack>|undefined)?.[name]?"在当前时间写入内置默认值，保留其他关键帧":"设为此效果类型的内置默认值")}
              onKeyframe={["number","color","boolean","select"].includes(definition.kind)?()=>apply({operation:"keyframe-set",effectId:effect.id,name}):undefined}/>
          })}
        </details></CornerFrame>;
      })}
    </div>
  </section>;
}
