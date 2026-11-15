import {expect,it} from 'vitest';
import {graphValueTickLabel,panGraphValueRange,zoomGraphValueRange} from '../src/studio/value-graph-viewport.js';

it('zooms around a chosen value and pans without changing the scale',()=>{
 const range={min:-100,max:300},zoomed=zoomGraphValueRange(range,4,0);
 expect(zoomed).toEqual({min:-25,max:75});
 expect(panGraphValueRange(zoomed,.5)).toEqual({min:25,max:125});
 expect(zoomGraphValueRange(zoomed,.25,0)).toEqual(range);
});

it('keeps repeated zooms and large wheel inputs finite with a nonzero range',()=>{
 let range={min:1e9-1,max:1e9+1};
 for(let i=0;i<1000;i++)range=zoomGraphValueRange(range,1.5,1e9);
 expect(range.max).toBeGreaterThan(range.min);
 expect(Number.isFinite(range.max-range.min)).toBe(true);
 for(const factor of [0,-1,Infinity,NaN])expect(zoomGraphValueRange(range,factor)).toEqual(range);
 expect(panGraphValueRange(range,Infinity)).toEqual(range);
});

it('keeps small value ticks and close values distinct after zooming',()=>{
 expect(graphValueTickLabel(.00000125,.000001)).toBe('0.00000125');
 const ticks=[1e6,1e6+.0001,1e6+.0002,1e6+.0003,1e6+.0004].map(value=>graphValueTickLabel(value,.0004));
 expect(new Set(ticks).size).toBe(5);
});
