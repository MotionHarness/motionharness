import {Minus,Plus,Scan,ZoomIn} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {Fader} from '@motionharness/ui/fader';
import {Popover,PopoverTrigger,PopoverContent} from '@motionharness/ui/popover';
import {useStudioI18n} from '../../lib/i18n.js';
import type {TimelineState,TimelineOperation} from '../../studio/timeline.js';

type Props={timeline:TimelineState;time:number;locked:boolean;operation(operation:TimelineOperation):void};
/** Both presentations operate on the same timeline, scale and playhead anchor. */
function ZoomGroup({timeline,time,locked,operation}:Props){
 const {text}=useStudioI18n(),base=timeline.width/timeline.duration,ratio=timeline.pixelsPerSecond/base;
 const pixel=time*timeline.pixelsPerSecond-timeline.scroll,anchorPixel=pixel>=0&&pixel<=timeline.width?pixel:timeline.width/2;
 const zoom=(pixelsPerSecond:number)=>operation({type:'zoom',pixelsPerSecond,anchorPixel});
 return <ButtonGroup size="sm" data-studio-menu-interactive="" className="studio-zoom-group" aria-label={text('时间线缩放')}>
  <Button data-telemetry-id="components.timeline.timeline-transport.button.004" variant="outline" size="icon-sm" aria-label={text('缩小时间轴')} title={text('缩小时间轴')} disabled={locked} onClick={()=>zoom(timeline.pixelsPerSecond/1.25)}><Minus/></Button>
  <Fader aria-label={text('时间线缩放')} min={0} max={Math.max(6,Math.log2(ratio))} step={.01} value={[Math.log2(ratio)]} disabled={locked} onValueChange={([value])=>zoom(base*2**value)}/>
  <Button data-telemetry-id="components.timeline.timeline-transport.button.005" variant="outline" size="icon-sm" aria-label={text('放大时间轴')} title={text('放大时间轴')} disabled={locked} onClick={()=>zoom(timeline.pixelsPerSecond*1.25)}><Plus/></Button>
  <Button data-telemetry-id="components.timeline.timeline-transport.button.006" variant="outline" size="icon-sm" aria-label={text('适配时间轴')} title={text('适配时间轴')} disabled={locked} onClick={()=>operation({type:'fit'})}><Scan/></Button>
 </ButtonGroup>;
}
export function TimelineZoomControls({compact=false,...props}:Props&{compact?:boolean}){
 const {text}=useStudioI18n();
 return <div className="studio-timeline-zoom-controls" data-compact={compact||undefined}>
  <div className="studio-zoom-inline"><ZoomGroup {...props}/></div>
  <Popover><PopoverTrigger asChild><Button data-telemetry-id="timeline.zoom.open" className="studio-zoom-trigger" variant="outline" size="icon-sm" aria-label={text('时间线缩放')} title={text('时间线缩放')} disabled={props.locked}><ZoomIn/></Button></PopoverTrigger>
   <PopoverContent className="studio-zoom-popover" side="top" align="end" collisionPadding={12} aria-label={text('时间线缩放')}><span className="studio-zoom-title">{text('时间线缩放')}</span><ZoomGroup {...props}/></PopoverContent>
  </Popover>
 </div>;
}
