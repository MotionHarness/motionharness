import { ParameterKeyframeNavigation } from '../parameters/ParameterKeyframeNavigation.js';
import type {AuthorComputed} from '../../studio/work-runtime.js';
import {createAudioSourceClock,createAudioFadeReader,audioFadeGain} from '@motionharness/core/composition-audio';
import {useAsyncAction} from '../../studio/useAsyncAction.js';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {CompositionSchema} from '@motionharness/sdk';
import {isComputedParameter,instanceTimeInputRange,type CompositionDocument} from '@motionharness/core/composition';
import {useStudioI18n} from '../../lib/i18n.js';
import {Slider} from '@motionharness/ui/slider';
import {Button} from '@motionharness/ui/button';
import {Diamond,RotateCcw} from 'lucide-react';
import {NumericEditor} from '../parameters/NumericEditor.js';
import {InspectorSection} from '../common/InspectorSection.js';
export function AudioFadePanel({document,schema,composition,time,instanceId,locked,onEditStart,commit,preview,reset,keyframe}:{document:CompositionDocument;schema:CompositionSchema;composition:AuthorComputed|undefined;time:number;instanceId:string;onEditStart?():void;locked:boolean;commit(parameter:string,value:number):Promise<unknown>;preview?(parameter:string,value:number|undefined):void;reset?(parameter:string):Promise<void>;keyframe?(parameter:string):Promise<void>}){
 const {text}=useStudioI18n(),instance=document.instances[instanceId],binding=schema.components[instance.componentId].audio;
 const [draft,setDraft]=useState<[number,number]>([0,0]);const {busy,error,setError,execute,run}=useAsyncAction();const cancelled=useRef(false);
 const source=useMemo(()=>binding?createAudioSourceClock(document,schema,instanceId,composition):undefined,[document,schema,instanceId,composition]);
 const fadeWindowFor=useMemo(()=>createAudioFadeReader(document,schema),[document,schema]);
 const window=useMemo(()=>source?fadeWindowFor(instanceId,source.mediaId):undefined,[source,fadeWindowFor,instanceId]);
 const duration=useMemo(()=>{
  if(!source)return 0;
  const clip=document.instances[source.mediaId];
  return clip.timing.duration??((instanceTimeInputRange(document,schema,source.mediaId)?.end??0)-(clip.timing.offset??0));
 },[document,schema,source]);
 const fields=[binding?.fadeIn,binding?.fadeOut];
 const local=source?.clock(time).time??0;
 const values=fields.map(field=>Number(field&&source?source.value(field,local):0));
 useEffect(()=>{setDraft([values[0],values[1]]);setError('');},[document.revision,instanceId,values[0],values[1]]);
 const previews=useRef(preview);previews.current=preview;
 useEffect(()=>()=>{if(binding?.fadeIn)previews.current?.(binding.fadeIn,undefined);if(binding?.fadeOut)previews.current?.(binding.fadeOut,undefined);},[instanceId,binding?.fadeIn,binding?.fadeOut]);
 if(!binding||!source||!fields.some(Boolean))return null;
 const maximum=Math.max(duration,1,...draft),points=Array.from({length:65},(_,index)=>{const x=index/64,gain=audioFadeGain(x*Math.max(0,duration),draft[0],draft[1],window!);return `${x*100},${30-gain*26}`;}).join(' ');
 const change=(index:number,value:number|undefined)=>{setDraft(previous=>previous.map((old,i)=>i===index?value??values[index]:old) as [number,number]);preview?.(fields[index]!,value);};
 const save=async(index:number,value:number)=>{if(locked||isComputedParameter(instance,schema,fields[index]!))return;try{if(value!==values[index])await execute(()=>commit(fields[index]!,value));}catch(error){change(index,undefined);throw error;}finally{preview?.(fields[index]!,undefined);}};
 return <InspectorSection title={text('淡入淡出')} className="studio-audio-fade-panel">
  {duration>0&&<svg aria-hidden viewBox="0 0 100 32" className="studio-audio-fade-curve" preserveAspectRatio="none"><polyline points={points} fill="none" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke"/></svg>}
  {fields.map((field,index)=>{if(!field)return null;const label=text(index?'淡出时长':'淡入时长'),computed=isComputedParameter(instance,schema,field),disabled=locked||busy||computed;return <div key={field} className="studio-audio-fade-control" data-pro-parameter={field}>
   <header><span>{label}</span><div>{keyframe&&schema.components[instance.componentId].parameters[field].animatable&&<ParameterKeyframeNavigation tracks={[{instanceId,parameter:field}]} label={label} disabled={disabled}><Button data-telemetry-id={index?'audio.fade-out.keyframe':'audio.fade-in.keyframe'} size="icon-xs" variant="ghost" aria-label={text('启用{0}关键帧',[label])} disabled={disabled} onClick={()=>void run(()=>keyframe(field))}><Diamond size={12}/></Button></ParameterKeyframeNavigation>}{reset&&<Button data-telemetry-id={index?'audio.fade-out.reset':'audio.fade-in.reset'} size="icon-xs" variant="ghost" aria-label={text('重置{0}',[label])} disabled={disabled} onClick={()=>void run(()=>reset(field))}><RotateCcw size={12}/></Button>}</div></header>
   <NumericEditor label={label} value={values[index]} previewValue={draft[index]} min={0} step={.01} unit="s" contextKey={`${document.revision}:${instanceId}:${time}:${field}`} disabled={disabled} onStart={onEditStart} onPreview={value=>change(index,value)} onCommit={value=>save(index,value)}/>
   <Slider appearance="fader" data-telemetry-id={index?'audio.fade-out.slider':'audio.fade-in.slider'} aria-label={text('{0}滑条',[label])} min={0} max={maximum} step={.001} value={[draft[index]]} disabled={disabled}
    onPointerDown={()=>{cancelled.current=false;onEditStart?.();}} onPointerCancel={()=>{cancelled.current=true;change(index,undefined);}}
    onKeyDown={event=>{onEditStart?.();cancelled.current=event.key==='Escape';if(cancelled.current){event.preventDefault();event.stopPropagation();change(index,undefined);}}}
    onValueChange={([value])=>{if(!cancelled.current)change(index,value);}} onValueCommit={([value])=>{if(!cancelled.current)void save(index,value).catch(()=>{});}}/>
   {computed&&<p className="studio-field-description">{text('由代码计算')}</p>}
  </div>;})}
  <p className="studio-field-description">{text('淡化使用变速前的片段秒数，并与音量关键帧相乘。')}</p>{error&&<p role="alert">{text(error)}</p>}
 </InspectorSection>;
}
