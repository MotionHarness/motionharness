import { expect, it } from 'vitest';
import { createPreviewCadence, createPreviewRate, previewMayAdvance } from '../src/studio/preview-playback.js';
import { createPlaybackController } from '../src/studio/playback.js';
it('waits for the exact saved frame, rejecting obsolete time, build, generation and draft receipts',()=>{
 const target={time:1,buildId:'b',generation:'g',revision:2};
 expect(previewMayAdvance(undefined,target)).toBe(false);
 const ready={...target,draft:false};expect(previewMayAdvance(ready,target)).toBe(true);
 for(const change of [{time:0},{buildId:'old'},{generation:'old'},{revision:1},{draft:true}])expect(previewMayAdvance({...ready,...change},target)).toBe(false);
});

it('estimates audio speed from preparation and recovers without depending on deliberate waits',()=>{
 const rate=createPreviewRate(30);
 expect(rate(10)).toBe(1);
 let slow=1;for(let i=0;i<10;i++)slow=rate(96);
 expect(slow).toBeCloseTo(1/3,3);
 const first=rate(10);expect(first).toBeGreaterThan(slow);expect(first).toBeLessThan(.5);
 let recovered=first;for(let i=0;i<40;i++)recovered=rate(10);
 expect(recovered).toBeGreaterThan(.99);
});

it('waits for complete frames and slows without skipping logical frames',()=>{
 const playback=createPlaybackController({duration:12,playing:true});
 const cadence=createPreviewCadence(30,0);
 expect(cadence.tick(16,0,0,12).seconds).toBe(0);
 expect(cadence.tick(200,undefined,0,12)).toEqual({slow:true,seconds:0});
 const first=cadence.tick(250,240,0,12);
 expect(first.slow).toBe(true);expect(first.seconds).toBeCloseTo(1/30);
 playback.dispatch({type:'advance',seconds:first.seconds});
 const second=cadence.tick(500,490,playback.read().view.time,12);
 playback.dispatch({type:'advance',seconds:second.seconds});
 expect(playback.read().view.time).toBeCloseTo(2/30);
});
it('paces fast frames and bounds suspended-tab debt to one interval',()=>{
 const cadence=createPreviewCadence(10,0);
 expect(cadence.tick(50,1,0,2).seconds).toBe(0);
 expect(cadence.tick(100,1,0,2)).toEqual({slow:false,seconds:.1});
 expect(cadence.tick(10000,undefined,.1,2).seconds).toBe(0);
 expect(cadence.tick(10010,10000,.1,2).seconds).toBeCloseTo(.1);
 expect(cadence.tick(10020,10015,.2,2).seconds).toBeCloseTo(.1);
 expect(cadence.tick(10030,10025,.3,2).seconds).toBe(0);
 expect(cadence.tick(10610,10100,.3,2).slow).toBe(false);
});
it('starts from off-grid seeks and loops non-frame-aligned durations without overshoot',()=>{
 const cadence=createPreviewCadence(30,0);
 expect(cadence.tick(34,0,.015,1).seconds).toBeCloseTo(1/30-.015);
 const playback=createPlaybackController({duration:1.01,time:1,playing:true});
 playback.dispatch({type:'advance',seconds:cadence.tick(68,40,1,1.01).seconds});
 expect(playback.read().view.time).toBe(0);
});
