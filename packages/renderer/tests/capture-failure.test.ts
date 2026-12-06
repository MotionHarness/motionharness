import { expect, it } from 'vitest';
import { captureFailure } from '../src/capture-failure';
import { createRenderJob } from '../src/render-job';
it('native capture name, stage and observed conditions survive the task receipt',async()=>{
 const job=createRenderJob({async run(){throw captureFailure(new DOMException('Invalid state','InvalidStateError'),{focused:true,visibility:'visible'});},dispose(){}});
 job.start();const outcome=await job.done;expect(outcome).toMatchObject({status:'failed',failure:{code:'capture_failed',details:{stage:'display-capture',originalName:'InvalidStateError',conditions:{focused:true,visibility:'visible'},nextAction:expect.stringContaining('unknown')}}});
});
