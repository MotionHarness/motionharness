import {afterEach,expect,it,vi} from 'vitest';
import {waitForFrameCommit} from '../src/studio/frame-commit.js';
const target={buildId:'b',generation:'2',revision:3,time:1.125};
afterEach(()=>vi.useRealTimers());
it('requires the saved target frame rather than only the selected transport time',async()=>{
  const wait=waitForFrameCommit(target,Date.now()+5000),done=vi.fn();void wait.promise.then(done);
  wait.update({...target,displayed:{...target,time:0}});await Promise.resolve();expect(done).not.toHaveBeenCalled();
  wait.update({...target,displayed:{...target,draft:true}});await Promise.resolve();expect(done).not.toHaveBeenCalled();
  wait.update({...target,displayed:target});await wait.promise;expect(done).toHaveBeenCalledOnce();
});
it.each([
  {time:2}, {generation:'3'}, {revision:4}, {buildId:'other'}, {playing:true}, {locked:true}, {sourceCurrent:false}, {error:'Frame failed'},
])('rejects invalidated or failed frame work: %j',async change=>{
  const wait=waitForFrameCommit(target,Date.now()+5000);const result=expect(wait.promise).rejects.toThrow();wait.update({...target,...change});await result;
});
it('bounds stalled work and cancels detached or replaced commands',async()=>{
  vi.useFakeTimers();const wait=waitForFrameCommit(target,Date.now()+2000);const result=expect(wait.promise).rejects.toThrow('timed out');await vi.advanceTimersByTimeAsync(1400);await result;
  const replacement=waitForFrameCommit(target,Date.now()+5000);const cancelled=expect(replacement.promise).rejects.toThrow('cancelled');replacement.cancel();await cancelled;
});
