import {useEffect,useRef,useState} from 'react';
import {drawMarkerOverlay,type MarkerHistoryEntry} from '@motionharness/core/composition-markers';
import {formatDate} from '@motionharness/core/i18n';
import {Button} from '@motionharness/ui/button';
import {MarkerNoteCard} from '@motionharness/ui/marker';
import {ChevronRight,LocateFixed} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import {timecode} from '../../lib/timecode.js';
import {savedMarkerAttachments} from '../../studio/marker-attachments.js';
import {MarkerCard} from '../markers/MarkerCard.js';
import {MarkerAgentComment} from '../markers/MarkerAgentComment.js';
import {MarkerAttachmentStrip,type MarkerAttachmentAccess} from '../timeline/MarkerAttachments.js';

function HistoryImage({entry,assetUrl}:{entry:MarkerHistoryEntry;assetUrl?:MarkerAttachmentAccess['assetUrl']}){
 const {text}=useStudioI18n();
 const canvas=useRef<HTMLCanvasElement>(null);
 const [failedUrl,setFailedUrl]=useState<string>();
 const url=entry.screenshot&&assetUrl?.(entry.screenshot);
 const showImage=Boolean(url&&url!==failedUrl);
 const size=entry.canvasSize,draw=Boolean(size&&(entry.anchor||entry.sketch?.items.length));
 const scale=size?640/Math.max(size.width,size.height):1;
 const width=size?Math.max(1,Math.round(size.width*scale)):1,height=size?Math.max(1,Math.round(size.height*scale)):1;
 useEffect(()=>{
  const context=canvas.current?.getContext('2d');
  if(!context||!size)return;
  context.clearRect(0,0,width,height);
  drawMarkerOverlay(context,{anchor:entry.anchor,sketch:entry.sketch,width:size.width,canvasWidth:width,color:entry.color});
 },[entry,width,height,size,showImage]);
 if(showImage&&url)return <img className="studio-marker-history-image" src={url} alt={text('原始标注')} onError={()=>setFailedUrl(url)}/>;
 if(draw)return <canvas ref={canvas} className="studio-marker-history-image" width={width} height={height} role="img" aria-label={text('原始标注')}/>;
 return null;
}

export function MarkerHistoryCard({entry,locate,access}:{entry:MarkerHistoryEntry;locate?():void;access?:MarkerAttachmentAccess}){
 const {locale,text}=useStudioI18n();
 const [open,setOpen]=useState(false);
 const {position}=entry;
 const where=position?position.end>position.start?`${timecode(position.start)}–${timecode(position.end)}`:timecode(position.start):entry.targetName??text('无定位');
 return <MarkerNoteCard active={open} className="studio-note studio-marker-history-card" data-done="">
  <button type="button" className="studio-note-head" aria-expanded={open} aria-label={text('查看标记记录：{0}',[entry.notes||entry.label])}
   data-telemetry-id="markers.history.open" onClick={()=>setOpen(value=>!value)}>
   <MarkerCard size="lane" number={entry.number} color={entry.color} done/>
   <span className="studio-note-where" title={where}>{where}</span>
   <time dateTime={new Date(entry.completedAt).toISOString()}>{formatDate(entry.completedAt,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'},locale)}</time>
   <ChevronRight aria-hidden="true" size={13}/>
  </button>
  <div className="studio-note-body studio-marker-history-body" data-expanded={open||undefined}>
   <p>{entry.notes||entry.label||text('没有备注')}</p>
   {open&&<>
    {entry.targetName&&position&&<small>{entry.targetName}</small>}
    <HistoryImage entry={entry} assetUrl={access?.assetUrl}/>
    <MarkerAttachmentStrip items={savedMarkerAttachments(entry.attachments)} assetUrl={access?.assetUrl} preview={access?.preview}/>
   </>}
   <div className="studio-note-meta"><MarkerAgentComment marker={{completion:{requestVersion:entry.requestVersion,summary:entry.summary}}}/></div>
   {open&&locate&&<Button type="button" size="xs" variant="outline" data-telemetry-id="markers.history.locate" onClick={locate}>
    <LocateFixed aria-hidden="true"/>{text('定位标记')}
   </Button>}
  </div>
 </MarkerNoteCard>;
}
