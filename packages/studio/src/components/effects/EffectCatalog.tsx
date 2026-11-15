import { useStudioScope, inStudioScope } from '../../studio/scope.js';
import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "react";
import type { EffectType } from "@motionharness/sdk/effects";
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";

export const effectNames: Record<EffectType, string> = {
  blur:"模糊", "backdrop-blur":"背景模糊", "color-adjust":"颜色调整", shadow:"投影",
  "inner-shadow":"内阴影",glow:"发光","blend-mode":"混合模式","effect-mask":"效果遮罩",
  "gradient-overlay":"渐变叠加",vignette:"暗角",light:"光照",grain:"噪点",
  "texture-overlay":"纹理叠加","svg-distortion":"扭曲",frame:"边框",
};
export function EffectCatalog({label,locked,version,add,onDragStart,dropEffect}:{label:string;locked:boolean;version:{expectedRevision:number;expectedBuildId:string};add?(type:EffectType):void;onDragStart?():void;dropEffect?(instanceId:string,payload:string):void}) {
  const {text}=useStudioI18n();
  const studioScope = useStudioScope();
  const [search,setSearch]=useState(""),[dragHint,setDragHint]=useState("");
  const gesture=useRef<{pointer:number;x:number;y:number;payload:string;moved:boolean}|null>(null),suppressClick=useRef(false);
  const cancel=()=>{if(gesture.current){gesture.current=null;suppressClick.current=true;setDragHint("");}};
  useEffect(()=>{const key=(event:KeyboardEvent)=>{ if (!inStudioScope(studioScope, event)) return;if(event.key==="Escape"&&gesture.current){event.preventDefault();event.stopPropagation();cancel();}};window.addEventListener("blur",cancel);document.addEventListener("keydown",key,true);return()=>{gesture.current=null;window.removeEventListener("blur",cancel);document.removeEventListener("keydown",key,true);};},[]);
  useEffect(()=>{if(locked)cancel();},[locked]);
  return <>
    <Input data-telemetry-id="effects.search" aria-label={text("搜索{0}效果",[label])} placeholder={text("搜索效果")} value={search} onChange={event=>setSearch(event.target.value)} />
    <div className="studio-effect-catalog">
      {(Object.keys(effectNames) as EffectType[]).filter(type=>`${type} ${effectNames[type]} ${text(effectNames[type])}`.toLowerCase().includes(search.toLowerCase())).map(type=><Button data-telemetry-id={`effects.catalog.${type}`}
        key={type} className="studio-effect-catalog-card" variant="outline" size="sm" disabled={locked} style={{touchAction:"none"}}
        title={text(add?"添加到当前效果栈，或拖到时间线图层":"拖到已开放效果的时间线图层")}
        onClick={event=>{if(suppressClick.current){suppressClick.current=false;return;}if(event.detail===0){if(add)add(type);else setDragHint("请拖到已开放效果的时间线图层。");}}}
        onDoubleClick={()=>{if(suppressClick.current){suppressClick.current=false;return;}if(add)add(type);else setDragHint("请拖到已开放效果的时间线图层。");}}
        onPointerDown={event=>{
          if(locked||event.button!==0||!dropEffect)return;
          suppressClick.current=false;
          gesture.current={pointer:event.pointerId,x:event.clientX,y:event.clientY,payload:JSON.stringify({type,...version}),moved:false};
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event=>{
          const active=gesture.current;if(!active||active.pointer!==event.pointerId)return;
          if(!active.moved&&Math.hypot(event.clientX-active.x,event.clientY-active.y)<6)return;
          if(!active.moved){active.moved=true;onDragStart?.();}
          event.preventDefault();
          const candidate=document.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLElement>("[data-effect-drop-instance]");
          const target=!studioScope||candidate&&studioScope.root.current?.contains(candidate)?candidate:null;
          setDragHint(target?"松开以添加效果":"拖到时间线图层，Escape 取消");
        }}
        onPointerUp={event=>{
          const active=gesture.current;if(!active||active.pointer!==event.pointerId)return;
          gesture.current=null;setDragHint("");
          if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
          if(!active.moved)return;
          suppressClick.current=true;event.preventDefault();
          const candidate=document.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLElement>("[data-effect-drop-instance]");
          const target=!studioScope||candidate&&studioScope.root.current?.contains(candidate)?candidate:null;
          if(!locked&&target?.dataset.effectDropInstance)dropEffect?.(target.dataset.effectDropInstance,active.payload);
        }}
        onPointerCancel={cancel} onLostPointerCapture={cancel}
>{text(effectNames[type])}</Button>)}
    </div>
    {dragHint&&<p role="status" className="studio-field-description">{text(dragHint)}</p>}
  </>;
}
