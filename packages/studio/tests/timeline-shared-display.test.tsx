// @vitest-environment jsdom
import {cleanup,render} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {WaveformCanvas,waveformEnvelope} from '../src/components/timeline/WaveformCanvas.js';
import {timelineAxis,TimelineGrid,TimelineRulerTicks} from '../src/components/timeline/TimelineAxis.js';
import {createTimelineState,timelineTimeToPixel} from '../src/studio/timeline.js';
import {AudioClip} from '../src/components/timeline/AudioClip.js';
import {visibleAudioLanes} from '../src/studio/audio-timeline-layout.js';

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('clips audio to the viewport with its contents and exposes only actual trim endpoints',()=>{
 const view=createTimelineState({duration:20,fps:30,width:200,pixelsPerSecond:100,scroll:100});
 const props={view,startTime:.5,endTime:4,move:{'aria-label':'Move'},start:{'aria-label':'Trim start'},end:{'aria-label':'Trim end'}};
 const ui=render(<AudioClip {...props}><canvas/></AudioClip>),clip=ui.container.firstElementChild as HTMLElement;
 expect(clip.style.left).toBe('0px');expect(clip.style.width).toBe('200px');expect(clip.style.height).toBe('40px');
 expect(clip.hasAttribute('data-clipped-start')).toBe(true);expect(clip.hasAttribute('data-clipped-end')).toBe(true);
 expect(ui.queryByRole('button',{name:'Trim start'})).toBeNull();expect(ui.queryByRole('button',{name:'Trim end'})).toBeNull();
 expect(clip.querySelector('[data-slot="audio-clip-content"] canvas')).toBeTruthy();
 ui.rerender(<AudioClip {...props} startTime={1.2} endTime={2.5}><canvas/></AudioClip>);
 expect(clip.hasAttribute('data-clipped-start')).toBe(false);expect(clip.hasAttribute('data-clipped-end')).toBe(false);
 expect(ui.getByRole('button',{name:'Trim start'})).toBeTruthy();expect(ui.getByRole('button',{name:'Trim end'})).toBeTruthy();
 ui.rerender(<AudioClip {...props} startTime={.5} endTime={2.5}/>);
 expect(clip.hasAttribute('data-clipped-start')).toBe(true);expect(clip.hasAttribute('data-clipped-end')).toBe(false);
 expect(ui.queryByRole('button',{name:'Trim start'})).toBeNull();expect(ui.getByRole('button',{name:'Trim end'})).toBeTruthy();
 ui.rerender(<AudioClip {...props} startTime={1.2} endTime={4}/>);
 expect(clip.hasAttribute('data-clipped-start')).toBe(false);expect(clip.hasAttribute('data-clipped-end')).toBe(true);
 expect(ui.getByRole('button',{name:'Trim start'})).toBeTruthy();expect(ui.queryByRole('button',{name:'Trim end'})).toBeNull();
 // A real endpoint exactly on the viewport edge still has its cap and trim grip.
 ui.rerender(<AudioClip {...props} startTime={1} endTime={3}/>);
 expect(clip.hasAttribute('data-clipped-start')).toBe(false);expect(clip.hasAttribute('data-clipped-end')).toBe(false);
 expect(ui.getByRole('button',{name:'Trim start'})).toBeTruthy();expect(ui.getByRole('button',{name:'Trim end'})).toBeTruthy();
});
it('windows individual lanes even when a large group intersects the viewport',()=>{
 expect(visibleAudioLanes(1000,60,530,765,47)).toEqual([10,11,12,13,14]);
 expect(visibleAudioLanes(1000,60,0,60,47)).toEqual([]);
 expect(visibleAudioLanes(2,60,1000,1100,47)).toEqual([]);
});
it('makes quiet sources readable by default while retaining edited gain and real-amplitude scaling',()=>{
 const quiet=new Float32Array([-.05,.1,-.1,.2]),loud=new Float32Array([-.25,.5,-.5,1]);
 const normal=waveformEnvelope(quiet,40,.2),reference=waveformEnvelope(loud,40,1);
 for(let i=0;i<normal.length;i++)expect(normal[i][1]).toBeCloseTo(reference[i][1]);
 const actual=waveformEnvelope(quiet,40,.2,true),lower=waveformEnvelope(quiet,40,.2,false,.5);
 expect(Math.abs(actual[1][1]-20)).toBeCloseTo(Math.abs(normal[1][1]-20)*.2);
 expect(Math.abs(lower[1][1]-20)).toBeCloseTo(Math.abs(normal[1][1]-20)*.5);
 expect(waveformEnvelope(new Float32Array(4),40,0).every(point=>Number.isFinite(point[1])&&point[1]===20)).toBe(true);
});
it('changes amplitude display without sampling again, and translates a prepared canvas without repainting',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 const stroke=vi.fn(),context={setTransform(){},beginPath(){},moveTo(){},lineTo(){},quadraticCurveTo(){},createLinearGradient:()=>({addColorStop(){}}),stroke};
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
 const reader=vi.fn((_start:number,_end:number,columns:number)=>new Float32Array(columns*2).fill(.1));
 const props={reader,start:0,pixelsPerSecond:100,width:200,sourcePeak:.1};
 const ui=render(<WaveformCanvas {...props}/>);expect(reader).toHaveBeenCalledOnce();stroke.mockClear();
 ui.rerender(<WaveformCanvas {...props} actualAmplitude/>);expect(reader).toHaveBeenCalledOnce();expect(stroke).toHaveBeenCalledTimes(2);
 stroke.mockClear();ui.rerender(<WaveformCanvas {...props} actualAmplitude style={{transform:'translateX(-20px)'}}/>);
 expect(reader).toHaveBeenCalledOnce();expect(stroke).not.toHaveBeenCalled();
});
it('keeps the same grid phase as labels with partial scroll and a single visible tick',()=>{
 const view=createTimelineState({duration:20,fps:30,width:130,pixelsPerSecond:100,scroll:40});
 const axis=timelineAxis(view);expect(axis.ticks).toHaveLength(1);expect(axis.spacing).toBe(100);
 const ui=render(<div><TimelineGrid spacing={axis.spacing} scroll={view.scroll}/><TimelineRulerTicks {...axis} scroll={view.scroll} duration={view.duration}/></div>);
 const grid=ui.container.querySelector<HTMLElement>('[data-timeline-grid]')!;
 expect(grid.style.backgroundSize).toBe('100px 100%');expect(grid.style.backgroundPositionX).toBe('-40px');
 expect(ui.container.querySelector<HTMLElement>('[data-tick-time="1"]')!.style.left).toBe(`${timelineTimeToPixel(view,1)}px`);
 expect(axis.minorSpacing).toBe(20);
});
it('does not draw sub-frame ruler subdivisions at high zoom',()=>{
 const view=createTimelineState({duration:2,fps:30,width:600,pixelsPerSecond:6000,scroll:2000});
 const axis=timelineAxis(view);expect(axis.ticks.every(tick=>tick.frame!==undefined)).toBe(true);
 expect(axis.minorSpacing).toBe(axis.spacing);
});
