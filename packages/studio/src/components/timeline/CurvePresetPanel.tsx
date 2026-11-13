import {useEffect,useState} from 'react';
import {NAMED_EASINGS,evaluateEasing} from '@motionharness/sdk/easing';
import type {ParameterEasing} from '@motionharness/sdk';
import {Button} from '@motionharness/ui/button';
import {X} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import {easingLabels} from './easing-presets.js';
import {NumericEditor} from '../parameters/NumericEditor.js';

export type CurvePresetScope='segment'|'curve';
export function curvePresetPath(easing:ParameterEasing):string{
 const points=Array.from({length:33},(_,index)=>({time:index/32,value:evaluateEasing(easing,index/32)}));
 if(easing==='step-start')points.unshift({time:0,value:evaluateEasing(easing,-Number.EPSILON)});
 if(easing==='step-end')points.splice(points.length-1,0,{time:1,value:evaluateEasing(easing,1-Number.EPSILON)});
 return points.map((point,index)=>`${index?'L':'M'}${4+point.time*56} ${32-point.value*28}`).join(' ');
}
const presets=NAMED_EASINGS.map(easing=>({easing,label:easingLabels[easing],path:curvePresetPath(easing)}));

function EasingPreview({easing,path,active}:{easing:ParameterEasing;path:string;active:boolean}){
 const [progress,setProgress]=useState(.5);
 useEffect(()=>{
  if(!active)return;
  const media=window.matchMedia?.('(prefers-reduced-motion: reduce)');let frame=0;
  const start=()=>{
   if(frame)cancelAnimationFrame(frame);
   if(media?.matches||typeof requestAnimationFrame!=='function'){setProgress(.5);return;}
   const began=performance.now();setProgress(0);
   const tick=(now:number)=>{setProgress(Math.min(1,((now-began)%1600)/1200));frame=requestAnimationFrame(tick);};
   frame=requestAnimationFrame(tick);
  };
  start();media?.addEventListener('change',start);
  return()=>{if(frame)cancelAnimationFrame(frame);media?.removeEventListener('change',start);};
 },[active]);
 return <svg viewBox="0 0 64 36" aria-hidden="true" className="studio-curve-preset-preview"><path className="studio-curve-preset-axis" d="M4 4V32H60"/><path className="studio-curve-preset-path" d={path}/>{active&&<circle className="studio-curve-preset-dot" cx={4+progress*56} cy={32-evaluateEasing(easing,progress)*28} r="2.7"/>}</svg>;
}

export function CurvePresetPanel({label,rangeLabel,scope,onScopeChange,easing,canApply,locked,close,apply,speed}:{label:string;rangeLabel?:string;scope:CurvePresetScope;onScopeChange(scope:CurvePresetScope):void;easing?:ParameterEasing;canApply:boolean;locked:boolean;close():void;apply(easing:ParameterEasing):void;speed?:{percent:number;contextKey:string;disabled?:boolean;reason?:string;change(percent:number):Promise<void>}}){
 const {text}=useStudioI18n(),[hovered,setHovered]=useState<string>(),[focused,setFocused]=useState<string>();
 return <aside data-keyframe-interaction="" className="studio-curve-presets" aria-label={text('曲线预设')} onKeyDown={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.preventDefault();event.stopPropagation();close();}}}>
  <header><div><b>{text('曲线预设')}</b><span title={label}>{label}</span></div><Button data-telemetry-id="timeline.curve-presets.close" type="button" variant="ghost" size="icon-sm" aria-label={text('关闭曲线预设')} onClick={close}><X/></Button></header>
  <div className="studio-curve-preset-scope" role="group" aria-label={text('应用范围')}>
   <Button data-telemetry-id="timeline.curve-presets.scope.segment" type="button" variant="outline" size="sm" aria-pressed={scope==='segment'} disabled={locked} onClick={()=>onScopeChange('segment')}>{text('当前曲线段')}</Button>
   <Button data-telemetry-id="timeline.curve-presets.scope.curve" type="button" variant="outline" size="sm" aria-pressed={scope==='curve'} disabled={locked} onClick={()=>onScopeChange('curve')}>{text('整条曲线')}</Button>
  </div>
  {rangeLabel&&<p>{rangeLabel}</p>}
  {speed&&<label className="studio-curve-preset-speed" title={speed.reason}><span>{text('平均速度')}</span><NumericEditor label={text('区间平均速度')} value={speed.percent} contextKey={speed.contextKey} unit="%" step={1} disabled={locked||speed.disabled} onCommit={speed.change}/></label>}
  {!canApply&&<p role="status">{text('当前范围没有可编辑的曲线段。')}</p>}
  <div className="studio-curve-preset-grid">{presets.map(preset=><Button key={preset.easing} data-telemetry-id={`timeline.curve-presets.${preset.easing}`} type="button" variant="outline" className="studio-curve-preset" aria-label={text(preset.label)} title={text(preset.label)} aria-pressed={easing===preset.easing} disabled={locked||!canApply}
   onPointerEnter={()=>setHovered(preset.easing)} onPointerLeave={()=>setHovered(undefined)} onFocus={()=>setFocused(preset.easing)} onBlur={()=>setFocused(undefined)} onClick={()=>apply(preset.easing)}>
   <EasingPreview easing={preset.easing} path={preset.path} active={(hovered??focused)===preset.easing&&!locked&&canApply}/><span>{text(preset.label)}</span>
  </Button>)}</div>
 </aside>;
}
