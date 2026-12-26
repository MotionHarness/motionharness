import {useEffect,useId,useRef,useState} from 'react';
import {LockKeyhole,LockKeyholeOpen,X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {Input} from '@motionharness/ui/input';
import {FieldGroup,Field,FieldHeader,FieldLabel,FieldControl} from '@motionharness/ui/field';
import {Popover,PopoverTrigger,PopoverContent,PopoverHeader,PopoverTitle,PopoverDescription} from '@motionharness/ui/popover';
import {Tooltip,TooltipTrigger,TooltipContent,TooltipProvider} from '@motionharness/ui/tooltip';
import {standardAudioTiming} from '@motionharness/core/standard-audio';
import {useStudioI18n} from '../lib/i18n.js';
import type {StandardAudioEditor} from './useAudioEditor.js';
import type {StandardTimelineAudio} from './useTimelineAudio.js';

export function StandardAudioControls({editor,audio,revision,locked}:{editor:StandardAudioEditor;audio:StandardTimelineAudio;revision:number;locked:boolean}) {
  const {text}=useStudioI18n();
  const [opened,setOpened]=useState<number>();
  const [helpOpen,setHelpOpen]=useState(false);
  const controls=useRef<HTMLDivElement>(null);
  const fieldId=useId();
  const {selected,selectedTrack:track,audioLocked}=editor;
  useEffect(()=>setOpened(undefined),[selected]);
  if(!editor.hasAudio||!editor.canEdit)return null;
  const pending=selected===undefined?undefined:editor.pendingDeletion(selected),disabled=selected===undefined||editor.disabled(selected);
  const panelOpen=selected!==undefined&&Boolean(track)&&opened===selected;
  return <TooltipProvider delayDuration={400} disableHoverableContent><Tooltip open={helpOpen&&!panelOpen} onOpenChange={setHelpOpen}>
    <Popover open={panelOpen} onOpenChange={open=>{setOpened(open?selected:undefined);setHelpOpen(false);}}>
    <TooltipTrigger asChild><ButtonGroup ref={controls} size="sm" className="studio-audio-controls" data-locked={audioLocked||undefined} data-studio-menu-interactive="" aria-label={text('音频控制')}>
    <Button data-telemetry-id="timeline.standard.audio.lock" className="studio-audio-lock" variant="outline" size="icon-sm" data-attention={editor.lockNotice||undefined} aria-label={text(audioLocked?'解锁全部音频':'锁定全部音频')} aria-pressed={audioLocked} disabled={locked||editor.saving} onClick={editor.toggleLock}>{audioLocked?<LockKeyhole size={13}/>:<LockKeyholeOpen size={13}/>}</Button>
      <PopoverTrigger asChild><Button data-telemetry-id="timeline.standard.audio.controls" className="studio-audio-controls-trigger" variant="outline" size="sm" disabled={locked||!track}>{text('音频控制')}</Button></PopoverTrigger>
    </ButtonGroup></TooltipTrigger>
      {selected!==undefined&&track&&<PopoverContent className="studio-standard-audio-panel" side="top" align="start" sideOffset={10} collisionPadding={12} aria-label={text('音频控制')} data-standard-audio-editor={selected} onOpenAutoFocus={event=>event.preventDefault()}
        onInteractOutside={event=>{if(controls.current?.contains(event.target as Node))event.preventDefault();}}>
        <header><PopoverHeader><PopoverTitle>{text('音频控制')}</PopoverTitle><PopoverDescription title={track.src}>{track.src.split('/').at(-1)}</PopoverDescription></PopoverHeader><Button data-telemetry-id="timeline.standard.audio.close" variant="ghost" size="icon-xs" aria-label={text('关闭')} onClick={()=>setOpened(undefined)}><X size={14}/></Button></header>
        {audioLocked&&<p className="studio-audio-lock-hint"><LockKeyhole size={12}/>{text('全部音频已锁定，点击左侧锁头解锁编辑')}</p>}
        <FieldGroup className="studio-standard-audio-fields">
          {([['start','位置','s'],['offset','素材起点','s'],['duration','时长','s'],['volume','音量','dB'],['fadeIn','淡入','s'],['fadeOut','淡出','s']] as const).map(([field,label,unit])=>{
            const number=track[field]??(field==='duration'?standardAudioTiming(track,audio.durations.get(selected)??0).duration:0),displayed=Number(number.toFixed(4));
            return <Field key={field} layout="stacked"><FieldHeader><FieldLabel htmlFor={`${fieldId}-${field}`}>{text(label)}</FieldLabel></FieldHeader><FieldControl><Input id={`${fieldId}-${field}`} key={`${revision}:${selected}:${field}:${audioLocked}`} data-telemetry-id={`timeline.standard.audio.${field}`} aria-label={text(label)} type="number" step={field==='volume'?1:.01} min={field==='volume'?-96:0} disabled={disabled||Boolean(pending)} defaultValue={displayed}
              onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.blur();}}
              onBlur={event=>{const next=event.currentTarget.valueAsNumber;if(Number.isFinite(next)&&next!==displayed&&next!==number)void editor.submit(selected,{[field]:next});}}/><small>{unit}</small></FieldControl></Field>;
          })}
        </FieldGroup>
        <footer>{editor.canDelete&&<Button data-telemetry-id="timeline.standard.audio.delete" className="studio-standard-audio-delete" variant="outline" size="sm" aria-label={text(pending?'取消删除这次音频引用':'删除这次音频引用')} disabled={disabled} onClick={()=>void editor.requestDeletion(selected)}>{text(pending?'取消删除':'删除')}</Button>}{pending&&<small className="studio-standard-audio-pending">{text('待 Agent 删除')}</small>}{editor.saving&&<small role="status">{text('正在保存音频…')}</small>}</footer>
        {editor.error&&<p className="studio-standard-audio-error" role="alert">{text(editor.error)}</p>}
      </PopoverContent>}
    </Popover>
  <TooltipContent data-help-content="" className="studio-info-tooltip studio-audio-controls-help" showArrow={false} side="top" sideOffset={8} collisionPadding={12}>
    <strong>{text('音频控制')}</strong><p>{text('锁头统一锁定或解锁所有音频。')}</p><p>{text('选中音频后，点击右侧调整时间、音量等参数。')}</p>
  </TooltipContent></Tooltip></TooltipProvider>;
}
