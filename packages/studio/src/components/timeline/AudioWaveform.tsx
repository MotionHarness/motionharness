import {useContext,useMemo,useSyncExternalStore} from 'react';
import type {AuthorComputed} from '../../studio/work-runtime.js';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {createAudioWaveformReader,readAudioWaveform} from '@motionharness/core/composition-audio';
import type {TimelineGeometry} from './TimelineRanges.js';
import {WaveformActualAmplitude,WaveformCanvas,type WaveformReader} from './WaveformCanvas.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {animationDocument} from '../../studio/animation-document.js';
import {audioWaveformCache} from '../../studio/audio-waveform-cache.js';
import {sourceWaveformPeak,type DisplayAudioWaveform} from '../../studio/audio-waveform-computation.js';
import type {WaveformPriority} from '../../studio/waveform-task-queue.js';

/** Pro retains its real source clock and mapped peak cache behind the same
 * envelope renderer used by Standard. Navigation can translate a padded canvas. */
export function AudioWaveform({document,schema,instanceId,resources,composition,view,priority='visible'}:{document:CompositionDocument;schema:CompositionSchema;instanceId:string;resources:CompositionResources;composition:AuthorComputed|undefined;view:TimelineGeometry;priority?:WaveformPriority}){
 document=animationDocument(document,schema);
 const {text}=useStudioI18n(),actualAmplitude=useContext(WaveformActualAmplitude);
 const pad=Math.max(1,Math.ceil(view.width/4)),left=Math.max(0,(Math.floor(view.scroll/pad)-1)*pad),width=Math.max(1,Math.ceil(view.width))+2*pad;
 const start=left/view.pixelsPerSecond,end=(left+width)/view.pixelsPerSecond;
 const entry=useMemo(()=>audioWaveformCache(resources).get({document,schema,instanceId,composition},{start,end,width}),[document,schema,instanceId,resources,composition,left,width,view.pixelsPerSecond]);
 const subscribe=useMemo(()=>(listener:()=>void)=>entry.subscribe(listener,priority,{start,end,width}),[entry,priority,left,width,view.pixelsPerSecond]),read=useMemo(()=>entry.read.bind(entry),[entry]);
 const snapshot=useSyncExternalStore(subscribe,read,read),data=snapshot.waveform??snapshot.preview;
 const reader=useMemo<WaveformReader|undefined>(()=>snapshot.source?createAudioWaveformReader(document,schema,instanceId,snapshot.source.waveform,snapshot.source.buffer,composition,snapshot.source.mediaDuration):data?(a,b,columns)=>readAudioWaveform(data,a,b,columns):undefined,[snapshot.source,entry,data]);
 const sourcePeak=snapshot.source?sourceWaveformPeak(snapshot.source.waveform):(data as DisplayAudioWaveform|undefined)?.sourcePeak??1;
 const range=snapshot.range??data,visible=Boolean(range&&range.end>start&&range.start<end);
 return <>
  <WaveformCanvas reader={visible?reader:undefined} start={start} pixelsPerSecond={view.pixelsPerSecond} width={width} sourcePeak={sourcePeak} actualAmplitude={actualAmplitude} gain={snapshot.gain}
   data-audio-waveform={instanceId} data-waveform-status={snapshot.status} data-waveform-backend={snapshot.backend} data-waveform-kind={snapshot.source?'source':'mapped'} aria-label={text('声音波形')}
   style={{position:'absolute',left:0,top:'50%',transform:`translate3d(${left-view.scroll}px,-50%,0)`,width,height:'100%',pointerEvents:'none',visibility:visible?'visible':'hidden'}}/>
  {snapshot.status==='error'&&<span style={{position:'absolute',inset:4,fontSize:10,pointerEvents:'none'}} title={snapshot.error}>{text('波形暂不可用')}</span>}
  {snapshot.status==='pending'&&!data&&!snapshot.source&&<span style={{position:'absolute',inset:4,fontSize:10,pointerEvents:'none',opacity:.6}}>{text('波形加载中…')}</span>}
 </>;
}
