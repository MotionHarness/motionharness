import {Meter} from '@motionharness/ui/meter';
import {Button} from '@motionharness/ui/button';
import {ControlFrame} from '@motionharness/ui/control-frame';
import {Tooltip,TooltipContent,TooltipProvider,TooltipTrigger} from '@motionharness/ui/tooltip';
import {Volume2,VolumeX} from 'lucide-react';
import {useEffect,useState} from 'react';
import type {createCompositionAudioPlayer} from '@motionharness/core/composition-audio';
import {NumericEditor} from '../parameters/NumericEditor.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {writeMonitorVolume} from '../../studio/monitor-storage.js';

export function AudioMonitor({player,muted,onMutedChange}:{player:ReturnType<typeof createCompositionAudioPlayer>;muted:boolean;onMutedChange(muted:boolean):void}){
 const {text}=useStudioI18n(),[volume,setVolume]=useState(()=>player.monitorVolume??0),[peaks,setPeaks]=useState([0,0]);
 useEffect(()=>{setPeaks([0,0]);if(muted)return;const timer=setInterval(()=>setPeaks(player.meter()),80);return()=>clearInterval(timer);},[player,muted]);
 return <div className="studio-audio-monitor" data-muted={muted||undefined}>
  <span>{text('监听')}</span><ControlFrame className="studio-monitor-window" size="sm" aria-label={text('监听')}>
   <Button className="studio-monitor-mute" data-telemetry-id="timeline.audio.monitor-mute" size="icon-sm" variant="ghost" aria-label={text('关闭监听')} aria-pressed={muted} title={text(muted?'开启监听':'关闭监听')} onClick={()=>{
    if(muted)void player.activate().catch(()=>{/* The playback transport reports an unsuccessful audio start. */});
    onMutedChange(!muted);
   }}>{muted?<VolumeX size={14}/>:<Volume2 size={14}/>}</Button>
   <TooltipProvider delayDuration={400}><Tooltip><TooltipTrigger asChild><div className="studio-monitor-level">
    <NumericEditor contextKey={`monitor:${volume}`} label={text('监听音量 (dB)')} value={volume} unit="dB" onCommit={async value=>{player.setMonitorVolume(value);setVolume(value);writeMonitorVolume(value);}}/>
   </div></TooltipTrigger><TooltipContent data-help-content="" className="studio-info-tooltip" showArrow={false} side="top" sideOffset={8} collisionPadding={12}>
    <strong>{text('监听音量 (dB)')}</strong><p>{text('监听开关、音量和独奏仅影响试听')}</p><p>{text('如果预览非常卡顿，可以试着点击监听栏的喇叭按钮关闭声音。')}</p>
   </TooltipContent></Tooltip></TooltipProvider>
   <div className="studio-monitor-meters" aria-label={text('输出电平')}>{(muted?[0,0]:peaks).map((peak,index)=>{
    const db=peak>0?20*Math.log10(peak):-Infinity,level=Math.max(-60,Math.min(0,db));
    const label=index?'R':'L',valueText=`${Number.isFinite(db)?db.toFixed(1):'−∞'} dBFS`;
    return <Meter key={index} value={level} label={label} valueText={valueText} title={`${label} ${valueText}`}/>;
   })}</div>
  </ControlFrame>
 </div>;
}
