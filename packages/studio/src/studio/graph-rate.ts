import { cubicBezier } from '@motionharness/sdk/easing';
import { graphEasingOperation, graphValue, type GraphBezierSegment, type ValueCurve } from './value-graph.js';

export const rateScale = (curve: ValueCurve) => curve.retime ? 100 : 1;

export function rateHandle(segment: GraphBezierSegment, control: 1|2, scale: number) {
  const { start, end, startTime, endTime, controls: { x1, y1, x2, y2 } } = segment;
  const average = scale * (end.scalar - start.scalar) / (endTime - startTime);
  if (!average || !Number.isFinite(average)) return;
  const outgoing = control === 1;
  const width = outgoing ? x1 : 1-x2;
  const height = outgoing ? y1 : 1-y2;
  const fallback = outgoing ? y2/x2 : (1-y1)/(1-x1);
  const ratio = width ? height/width : height ? NaN : Number.isNaN(fallback) ? 1 : fallback;
  if (!Number.isFinite(ratio)) return;
  return {value: average * ratio, change(value: number) {
    const w = width || 1/3;
    const h = value / average * w;
    return graphEasingOperation(start, outgoing ? cubicBezier(w,h,x2,y2) : cubicBezier(x1,y1,1-w,1-h));
  }};
}

interface Samples {start:number; end:number; count:number; rate:boolean; points:readonly {time:number;value:number|null}[]; at:Map<number,number|null>}
const cache = new WeakMap<ValueCurve,Samples>();

export function graphSamples(curve:ValueCurve,start:number,end:number,count:number,rate:boolean):Samples {
  const saved=cache.get(curve);
  if(saved&&saved.start===start&&saved.end===end&&saved.count===count&&saved.rate===rate)return saved;
  const times=new Set(Array.from({length:count+1},(_,i)=>start+(end-start)*i/count));
  function addBoundary(time:number) {
    if(time<start||time>end)return;
    times.add(time);
    if(rate){
      const epsilon=Math.min((end-start)/count/100,Math.max(1,Math.abs(time))*1e-9);
      if(time-epsilon>=start)times.add(time-epsilon);
      if(time+epsilon<=end)times.add(time+epsilon);
    }
  }
  for(const key of curve.keys) {
    addBoundary(key.time);
    if(rate&&key.occurrenceEnd!==undefined)addBoundary(key.occurrenceEnd);
  }
  if(rate&&curve.projected)for(const time of curve.clockBreaks?.()??[])addBoundary(time);
  const sorted=[...times].sort((a,b)=>a-b);
  const rates=rate?curve.rates?.(sorted):undefined;
  const at=new Map<number,number|null>();
  const points=sorted.map((time,i)=>{
    const value=rates?(rates[i]===null?null:rates[i]*rateScale(curve)):graphValue(curve,time);
    at.set(time,value);
    return {time,value};
  });
  const samples={start,end,count,rate,points,at};
  cache.set(curve,samples);
  return samples;
}

export function graphPath(samples:Samples,x:(time:number)=>number,y:(value:number)=>number,from=-Infinity,to=Infinity) {
  let path='',move=true;
  for(const {time,value} of samples.points) {
    if(time<from||time>to)continue;
    if(value===null||!Number.isFinite(value)){move=true;continue;}
    path+=(move?'M':'L')+x(time)+' '+y(value);
    move=false;
  }
  return path;
}

export function sampleRange(plots:Samples[]) {
  let min=0,max=0;
  for(const samples of plots.values())for(const point of samples.points){
    if(point.value===null||!Number.isFinite(point.value))continue;
    min=Math.min(min,point.value);max=Math.max(max,point.value);
  }
  const pad=(max-min||1)*.15;
  return {min:min-pad,max:max+pad};
}
