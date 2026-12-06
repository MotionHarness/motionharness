import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Pause, Play } from 'lucide-react';
import { useStudioI18n } from '../../lib/i18n.js';
import { Annot } from '../common/Annot.js';

/** The render monitor: the frame being encoded, and the time it has covered.
 * An orange caret travels the rail as frames finish; encoding draws the rail in
 * to its end; a finished file closes its frame and a pulse runs once around it. */
export function ExportMonitor({preview,progress,status,complete=false,phase,audioOnly=false,audioUrl}:{
 audioOnly?:boolean;audioUrl?:string;
 preview?:{frame:number;time:number;base64:string};
 progress?:{completed:number;total:number};
 status?:string;
 complete?:boolean;
 phase?:string;
}) {
 const {text}=useStudioI18n();
 const ratio=progress?Math.min(1,progress.completed/Math.max(1,progress.total)):complete?1:0;
 const percentage=Math.round(ratio*100);
 const digits=String(progress?.total??0).length;
 const counter=progress?`${String(progress.completed).padStart(digits,'0')} / ${progress.total}`:'— / —';
 const deckControls=!complete&&<div className="studio-export-deck-controls">
  <p className="studio-export-status" role="status">{status??text('等待开始导出')}</p>
  <div className="studio-export-progress"><div><span>{text('导出进度')}</span><strong>{percentage}%</strong></div><progress aria-label={text('导出进度')} value={progress?.completed??0} max={Math.max(1,progress?.total??1)}/>{progress&&<small>{text('{0} / {1} 帧',[progress.completed,progress.total])}</small>}</div>
 </div>;
 if(audioOnly)return <section className="studio-export-monitor studio-export-task-preview studio-export-audio-monitor" data-phase={complete?'completed':phase} aria-label={text('WAV 混音')} style={{'--progress':ratio} as CSSProperties}>
  <div className="studio-export-deck-monitor">
   <div className="studio-export-monitor-heading"><b>{text('WAV 混音')}</b><Annot en={complete?'DONE':'MIX'} zh={complete?'完成':'混音'}/></div>
   <p className="studio-export-audio-spec">{text('选区混音 · 48 kHz · 24 位立体声 PCM')}</p>
   {complete&&audioUrl?<MixPlayer src={audioUrl}/>:<>
    <div className="studio-export-rail" aria-hidden="true"><span className="studio-export-rail-fill"/><i className="studio-export-rail-caret"/></div>
    <div className="studio-export-counter" aria-hidden="true"><span>{counter}</span></div>
   </>}
  </div>
  {deckControls}
 </section>;
 return <section className="studio-export-monitor studio-export-task-preview" data-phase={complete?'completed':phase} aria-label={text(complete?'导出预览':'编码前帧预览')} style={{'--progress':ratio} as CSSProperties}>
  <div className="studio-export-deck-monitor">
   <div className="studio-export-monitor-heading"><b>{text(complete?'成片画面':'编码前截图')}</b><Annot en={complete?'DONE':phase==='finalizing'?'ENCODE':'RENDER'} zh={complete?'完成':phase==='finalizing'?'编码':'渲染'}/></div>
   <div className="studio-export-screen-bezel">
    <ProgressStrands ratio={ratio}/>
    <i className="studio-export-corner" aria-hidden="true"/><i className="studio-export-corner" aria-hidden="true"/><i className="studio-export-corner" aria-hidden="true"/><i className="studio-export-corner" aria-hidden="true"/>
    {preview?<img src={`data:image/png;base64,${preview.base64}`} alt={text(complete?'成片画面':'导出中的实际画面')}/>:<div className="studio-export-preview-placeholder">{text('等待帧预览')}</div>}
    {complete&&<svg className="studio-export-pulse" aria-hidden="true"><rect pathLength="1"/></svg>}
    {complete&&<i className="studio-export-stamp" aria-hidden="true"><Annot en="DONE" zh="完成"/></i>}
   </div>
   <div className="studio-export-monitor-foot"><span aria-hidden="true"/><small>{preview?text('第 {0} 帧 · {1} 秒',[preview.frame,preview.time.toFixed(3)]):text('等待帧预览')}</small></div>
   <div className="studio-export-rail" aria-hidden="true"><span className="studio-export-rail-fill"/><i className="studio-export-rail-caret"/></div>
   <div className="studio-export-counter" aria-hidden="true"><span>{counter}</span></div>
  </div>
  {deckControls}
 </section>;
}

const clock=(seconds:number)=>{const whole=Math.max(0,Math.floor(Number.isFinite(seconds)?seconds:0));return `${Math.floor(whole/60)}:${String(whole%60).padStart(2,'0')}`;};
/** The finished mix: play, scrub and time on the export rail's orange. */
function MixPlayer({src}:{src:string}){
 const {text}=useStudioI18n();
 const audio=useRef<HTMLAudioElement>(null);
 const [playing,setPlaying]=useState(false),[time,setTime]=useState(0),[duration,setDuration]=useState(0);
 useEffect(()=>{
  if(!playing)return;
  let frame=requestAnimationFrame(function tick(){const node=audio.current;if(node)setTime(node.currentTime);frame=requestAnimationFrame(tick);});
  return()=>cancelAnimationFrame(frame);
 },[playing]);
 useEffect(()=>()=>audio.current?.pause(),[]);
 const measure=(node:HTMLAudioElement)=>setDuration(Number.isFinite(node.duration)?node.duration:0);
 const toggle=()=>{const node=audio.current;if(!node)return;if(node.paused)void node.play().catch(()=>setPlaying(false));else node.pause();};
 const ratio=duration>0?Math.min(1,time/duration):0;
 return <div className="studio-export-audio-player" role="group" aria-label={text('混音试听')} style={{'--progress':ratio} as CSSProperties}>
  <audio ref={audio} src={src} preload="metadata" onLoadedMetadata={event=>measure(event.currentTarget)} onDurationChange={event=>measure(event.currentTarget)}
   onPlay={()=>setPlaying(true)} onPause={event=>{setPlaying(false);setTime(event.currentTarget.currentTime);}} onEnded={()=>setPlaying(false)} onTimeUpdate={event=>{if(event.currentTarget.paused)setTime(event.currentTarget.currentTime);}}/>
  <button type="button" className="studio-export-audio-toggle" data-telemetry-id="export.audio-preview.toggle" aria-label={text(playing?'暂停试听':'播放试听')} aria-pressed={playing} onClick={toggle}>
   {playing?<Pause size={14} aria-hidden="true"/>:<Play size={14} aria-hidden="true"/>}
  </button>
  <input type="range" className="studio-export-audio-seek" data-telemetry-id="export.audio-preview.seek" aria-label={text('试听位置')} aria-valuetext={`${clock(time)} / ${clock(duration)}`}
   min={0} max={duration||1} step="any" value={time} disabled={!duration}
   onChange={event=>{const node=audio.current,next=event.currentTarget.valueAsNumber;if(node)node.currentTime=next;setTime(next);}}/>
  <span className="studio-export-audio-time">{clock(time)}<i>/</i>{clock(duration)}</span>
 </div>;
}

const STRANDS=280,MARGIN=26;
const hash=(n:number)=>{const x=Math.sin(n*127.1+311.7)*43758.5453;return x-Math.floor(x);};
/** Frames become lines: as the render covers the time, strands grow one by one
 * round the picture, clockwise from the top left; a finished file is fully ringed.
 * Each progress update draws only the new strands. */
function ProgressStrands({ratio}:{ratio:number}){
 const canvas=useRef<HTMLCanvasElement>(null),drawn=useRef(0),wanted=useRef(0);
 const draw=(to:number)=>{
  const node=canvas.current,context=node?.getContext('2d');if(!node||!context)return;
  const w=node.clientWidth-2*MARGIN,h=node.clientHeight-2*MARGIN,perimeter=2*(w+h);
  if(w<=0||h<=0)return;
  for(let i=drawn.current;i<to;i++){
   let s=(i+hash(i)*.8)/STRANDS*perimeter,x:number,y:number,nx=0,ny=0;
   if(s<w){x=s;y=0;ny=-1;}else if((s-=w)<h){x=w;y=s;nx=1;}else if((s-=h)<w){x=w-s;y=h;ny=1;}else{s-=w;x=0;y=h-s;nx=-1;}
   const wave=.5+.5*Math.sin(i*.21)*Math.sin(i*.053+1.3),length=3+20*(.1+wave**2)*(.5+hash(i+9)*.5),alpha=hash(i+3)<.12?.85:.25+hash(i+5)*.3;
   const x0=MARGIN+x+nx*5,y0=MARGIN+y+ny*5;
   const gradient=context.createLinearGradient(x0,y0,x0+nx*length,y0+ny*length);
   gradient.addColorStop(0,`rgba(255,238,210,${alpha})`);gradient.addColorStop(1,'rgba(243,194,122,0)');
   context.strokeStyle=gradient;context.beginPath();context.moveTo(x0,y0);context.lineTo(x0+nx*length,y0+ny*length);context.stroke();
  }
  drawn.current=Math.max(drawn.current,to);
 };
 useEffect(()=>{
  const node=canvas.current;if(!node)return;
  const size=()=>{const scale=devicePixelRatio||1;node.width=Math.round(node.clientWidth*scale);node.height=Math.round(node.clientHeight*scale);const context=node.getContext('2d');if(!context)return;context.setTransform(scale,0,0,scale,0,0);context.lineWidth=1/scale;drawn.current=0;};
  size();draw(wanted.current);
  if(typeof ResizeObserver!=='function')return;
  const observer=new ResizeObserver(()=>{size();draw(wanted.current);});
  observer.observe(node);
  return()=>observer.disconnect();
 },[]);
 useEffect(()=>{wanted.current=Math.round(ratio*STRANDS);draw(wanted.current);},[ratio]);
 return <canvas ref={canvas} className="studio-export-strands" style={{inset:-MARGIN}} aria-hidden="true"/>;
}
