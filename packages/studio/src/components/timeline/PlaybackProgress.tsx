import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {useStudioI18n} from '../../lib/i18n.js';
import {createTimelineState} from '../../studio/timeline.js';
import {useTimelineNavigation} from '../../studio/useTimelineNavigation.js';
import type {PlaybackOperation, PlaybackState} from '../../studio/playback.js';
import type {TimelineGeometry} from './TimelineRanges.js';

/** The collapsed timeline shares both time coordinates and marker gestures with full tracks. */
export function PlaybackProgress({state,fps,locked,playback,renderMarkers}:{
  state:PlaybackState;fps:number;locked:boolean;playback(operation:Extract<PlaybackOperation,{type:'pause'|'seek'}>):void;
  renderMarkers?(view:TimelineGeometry):ReactNode;
}) {
  const {text}=useStudioI18n(),surface=useRef<HTMLDivElement>(null),slider=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(1);
  useLayoutEffect(()=>{
    const element=surface.current!;
    const resize=()=>setWidth(Math.max(1,element.clientWidth));
    resize();const observer=new ResizeObserver(resize);observer.observe(element);
    return ()=>observer.disconnect();
  },[]);
  const view=createTimelineState({duration:state.duration,time:state.time,fps,width});
  const navigation=useTimelineNavigation({view,locked,coordinateElement:surface,focusElement:slider,
    seek:time=>{playback({type:'pause'});playback({type:'seek',time});}});
  const position=`${state.time/state.duration*100}%`;
  return <div className="studio-playback-progress">
    <div ref={surface} className="studio-playback-surface">
      <div ref={slider} data-telemetry-id="timeline.playback-position" className="studio-playback-scrubber" role="slider" tabIndex={locked?-1:0} data-timeline-position="" data-timeline-playback=""
        aria-label={text('播放位置')} aria-valuemin={0} aria-valuemax={state.duration} aria-valuenow={state.time} aria-valuetext={text('{0} 秒',[state.time.toFixed(2)])} aria-disabled={locked}
        {...navigation.scrubHandlers} onKeyDown={navigation.keyNavigation}>
        <div className="studio-playback-track" aria-hidden="true">
          <span style={{width:position}}><i className="studio-playback-thumb" data-timeline-playhead=""/></span>
        </div>
      </div>
      {renderMarkers?.(view)}
    </div>
  </div>;
}
