import {useLayoutEffect, useRef, useState} from 'react';
import {AudioClip} from '@motionharness/ui/audio-clip';
import {MarkerCard} from '@motionharness/ui/marker';
import {TimelineGrid, TimelinePlayhead, TimelineRange, TimelineRuler, TimelineRulerTicks, TimelineTrack} from '@motionharness/ui/timeline';
import {WaveformCanvas, type WaveformReader} from '@motionharness/ui/waveform';
import './timeline-example.css';

const duration = 8;
const waveform: WaveformReader = (start, end, columns) => {
  const peaks = new Float32Array(columns * 2);
  for (let index = 0; index < columns; index++) {
    const time = start + (end - start) * index / columns;
    const rise = .12 + Math.abs(Math.sin(time * 2.5) * Math.cos(time * 11));
    const texture = .3 + .7 * Math.abs(Math.sin(time * 31.4 + Math.cos(time * 15.2)));
    peaks[index * 2] = -rise * texture;
    peaks[index * 2 + 1] = rise * texture;
  }
  return peaks;
};

export function TimelineExample() {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [time, setTime] = useState(2.35);
  const [selection, setSelection] = useState<'layer' | 'audio'>('audio');
  const [audio, setAudio] = useState({start: .8, end: 6.8});
  useLayoutEffect(() => {
    const element = container.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = Math.max(1, width) / duration;
  const ticks = Array.from({length: 5}, (_, index) => ({time: index * 2, pixel: index * 2 * scale, label: `${index * 2}s`}));
  const trim = (edge: 'start' | 'end', delta: number) => setAudio(current => ({
    ...current,
    [edge]: edge === 'start'
      ? Math.max(0, Math.min(current.end - .4, current.start + delta))
      : Math.max(current.start + .4, Math.min(duration, current.end + delta)),
  }));
  return <section className="style-library-timeline-example" aria-labelledby="style-library-timeline-title">
    <h2 id="style-library-timeline-title">时间线与音频</h2>
    <div ref={container} className="style-library-timeline-tracks">
      <TimelineRuler role="slider" tabIndex={0} aria-label="播放位置"
        aria-valuemin={0} aria-valuemax={duration} aria-valuenow={time} aria-valuetext={`${time.toFixed(2)} 秒`}
        onPointerDown={event => setTime((event.clientX - event.currentTarget.getBoundingClientRect().left) / scale)}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setTime(previous => Math.min(duration, Math.max(0, previous + (event.key === 'ArrowRight' ? .1 : -.1))));
        }}>
        <TimelineRulerTicks ticks={ticks} minorSpacing={scale / 2} duration={duration} scroll={0}/>
        <button type="button" data-marker-anchor="lane" className="style-library-timeline-marker" style={{left: 4.3 * scale}}
          onPointerDown={event => event.stopPropagation()} onClick={() => setTime(4.3)} aria-label="标记 01，定位到 4.3 秒">
          <MarkerCard size="lane" number={1} color="#ff8a3d" note="标题入场"/>
        </button>
        <TimelinePlayhead variant="cap" x={time * scale}/>
      </TimelineRuler>
      <TimelineTrack className="style-library-timeline-track">
        <TimelineGrid spacing={scale * 2} scroll={0}/>
        <TimelineRange position={{left: .2 * scale, width: 7.5 * scale}} visible={{left: .25 * scale, width: 6.65 * scale}}
          data-selected={selection === 'layer' || undefined} move={{'aria-label': '选择画面片段', onClick: () => setSelection('layer')}}/>
        <TimelinePlayhead x={time * scale}/>
      </TimelineTrack>
      <TimelineTrack className="style-library-timeline-track">
        <TimelineGrid spacing={scale * 2} scroll={0}/>
        <AudioClip startPx={audio.start * scale} endPx={audio.end * scale} viewportWidth={width} data-selected={selection === 'audio' || undefined}
          move={{'aria-label': '选择音频片段', onClick: () => setSelection('audio')}}
          start={{'aria-label': '缩短音频起点', onClick: () => trim('start', .2)}}
          end={{'aria-label': '缩短音频终点', onClick: () => trim('end', -.2)}}>
          <WaveformCanvas reader={waveform} start={audio.start} pixelsPerSecond={scale} width={(audio.end - audio.start) * scale} sourcePeak={1.12} aria-label="环境声波形"/>
          <span className="style-library-timeline-clip-label">A1 · 环境声</span>
        </AudioClip>
        <TimelinePlayhead x={time * scale}/>
      </TimelineTrack>
    </div>
  </section>;
}
