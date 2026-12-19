import { ParameterKeyframeNavigation } from '../parameters/ParameterKeyframeNavigation.js';
import {useAsyncAction} from '../../studio/useAsyncAction.js';
import {useEffect,useMemo,useState} from 'react';
import type {CompositionSchema} from '@motionharness/sdk';
import {instanceTimeInputRange,type CompositionDocument} from '@motionharness/core/composition';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {PanelSection} from '@motionharness/ui/panel-section';
import {RotateCcw,Activity} from 'lucide-react';
import {NumericEditor} from '../parameters/NumericEditor.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {constantTimeSpeed,timeSpeedOperations,canAdjustTimeSpeed} from '../../studio/time-speed.js';
import {AiMarkerTarget} from './AiMarkerTarget.js';

export function TimeRemapPanel({document,schema,instanceId,locked,time,openRetime,retimeOpen,commit}:{document:CompositionDocument;schema:CompositionSchema;instanceId:string;locked:boolean;time?:number;retimeOpen?:boolean;openRetime?():void|Promise<void>;commit(operations:CompositionOperation[],revision:number):Promise<void>}){
 const {text}=useStudioI18n(),[open,setOpen]=useState(true);const {busy,error,setError,execute}=useAsyncAction();
 const rate=useMemo(()=>constantTimeSpeed(document,schema,instanceId),[document,schema,instanceId]),custom=rate===undefined||rate===0,instance=document.instances[instanceId];
 useEffect(()=>setError(''),[document.revision,instanceId]);
 const speedEditable=useMemo(()=>canAdjustTimeSpeed(document,schema,instanceId),[document,schema,instanceId]);
 const duration=useMemo(()=>instance.timing.duration??((instanceTimeInputRange(document,schema,instanceId)?.end??NaN)-(instance.timing.offset??0)),[document,schema,instanceId,instance]);
 const disabled=locked||busy||!speedEditable;
 const run=async(operations:CompositionOperation[])=>{if(locked||busy||!speedEditable||!operations.length)return;await execute(()=>commit(operations,document.revision));};
 return <AiMarkerTarget target={{kind:'timing',instanceId,channel:'time-remap'}}><CornerFrame asChild tone="neutral" surface><PanelSection className="studio-parameter-section studio-time-controls" title={text('时间与速度')} open={open} onOpenChange={setOpen}
  actions={instance.timeRemap&&custom&&<Button data-telemetry-id="timeline.time-remap.reset" variant="ghost" size="icon-xs" aria-label={text('重置时间曲线')} title={text('重置时间曲线')} disabled={locked||busy||!speedEditable} onClick={event=>{event.preventDefault();event.stopPropagation();if(!window.confirm(text('恢复正放 100% 并移除全部速度点、定格和过渡？')))return;void run([{type:'time-remap/retime',instanceId,operation:'reset'}]).catch(cause=>setError(String(cause)));}}><RotateCcw size={13}/></Button>}>
   {custom?<div className="studio-time-speed-row"><span>{text('播放速度')}</span><span className="studio-time-speed-state">{text(rate===0?'定格':'分段变速')}</span></div>:<div className="studio-time-speed-row studio-speed-duration"><span>{text('播放速度')}</span><NumericEditor label={text('播放速度')} value={Math.abs(rate)*100} unit="%" step={1} contextKey={`${document.revision}:${instanceId}`} disabled={locked||busy||!speedEditable} onCommit={percent=>run(timeSpeedOperations(document,schema,instanceId,Math.sign(rate)*Math.abs(percent)))}/>
    {Number.isFinite(duration)&&duration>0&&<NumericEditor label={text('变速后时长')} value={duration} step={.01} unit="s" contextKey={instanceId+':duration:'+document.revision} disabled={disabled} onCommit={seconds=>{if(seconds<=0)throw new Error(text('时长必须大于零'));return run(timeSpeedOperations(document,schema,instanceId,rate*100*duration/seconds));}}/>}
   </div>}
   {!custom&&<p className="studio-field-description">{text(!speedEditable?'片段时间由组件固定，无法编辑时间或变速。':instanceId===document.rootInstanceId?'时长随速度调整，包括工程总时长。':'时长随速度调整，显示范围仍受父组限制。')}</p>}
   <div className="studio-time-control-actions">
    {!custom&&<Button data-telemetry-id="timeline.retime.direction" size="sm" variant="outline" disabled={disabled} aria-pressed={rate<0} onClick={()=>{void run(timeSpeedOperations(document,schema,instanceId,-rate*100)).catch(cause=>setError(String(cause)));}}>{text('倒放')}</Button>}
    {time!==undefined&&<Button data-telemetry-id="timeline.retime.freeze" size="sm" variant="outline" disabled={disabled} title={text('定格 1 秒')} onClick={()=>{void run([{type:'time-remap/retime',instanceId,operation:'freeze',time,timeSpace:'project',duration:1}]).catch(cause=>setError(String(cause)));}}>{text('定格')}</Button>}
    {openRetime&&<ParameterKeyframeNavigation tracks={[{instanceId,channel:"time-remap"}]} label={text("变速控制")} disabled={locked||busy}><Button data-telemetry-id="timeline.retime.open" size="sm" variant="outline" disabled={locked||busy||(!speedEditable&&!retimeOpen)} onClick={()=>{void Promise.resolve(openRetime()).catch(cause=>setError(String(cause)));}}><Activity size={14}/>{text(retimeOpen?'关闭变速控制':'变速控制')}</Button></ParameterKeyframeNavigation>}</div>
   {error&&<p className="studio-field-error" role="alert">{text(error)}</p>}
 </PanelSection></CornerFrame></AiMarkerTarget>;
}
