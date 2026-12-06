import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCompositionFrameScope } from "../src/composition/frames.js";

beforeEach(() => { vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0)); });
afterEach(() => vi.unstubAllGlobals());
it("waits for asynchronous work and work registered by its completion", async () => {
  const frames = createCompositionFrameScope();
  let releaseFirst!: () => void, releaseSecond!: () => void;
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const second = new Promise<void>(resolve => { releaseSecond = resolve; });
  frames.track(first.then(() => frames.track(second)));
  let done = false;
  const waiting = frames.wait().then(() => { done = true; });
  releaseFirst(); await new Promise(resolve => setTimeout(resolve, 10)); expect(done).toBe(false);
  releaseSecond(); await waiting; expect(done).toBe(true); await frames.dispose();
});
it("cancels obsolete waits, aborts owned work, and awaits cleanup", async () => {
  const frames = createCompositionFrameScope(), cancelled = new AbortController();
  frames.track(new Promise<void>((_, reject) => frames.signal.addEventListener("abort", () => reject(frames.signal.reason), { once: true })), frames.signal);
  const waiting = frames.wait({ signal: cancelled.signal });
  cancelled.abort(); await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  let cleaned = false;
  frames.cleanup(new Promise<void>(resolve => setTimeout(() => { cleaned = true; resolve(); }, 10)));
  await frames.dispose(); expect(cleaned).toBe(true); expect(frames.signal.aborted).toBe(true);
});
it("reports frame failures and cleanup failures rather than marking a frame ready", async () => {
  const frames = createCompositionFrameScope();
  frames.track(Promise.reject(new Error("drawing failed")));
  await expect(frames.wait()).rejects.toThrow("Frame preparation failed");
  frames.cleanup(Promise.reject(new Error("release failed")));
  await expect(frames.dispose()).rejects.toThrow("Frame cleanup failed");
});
it('preview readiness completes without paint ticks, while capture retains two ticks', async()=>{
 const callbacks:FrameRequestCallback[]=[];
 vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{callbacks.push(cb);return callbacks.length;});
 const frames=createCompositionFrameScope();let resolve!:()=>void;
 frames.track(new Promise<void>(done=>{resolve=done;}));
 const preview=frames.wait({mode:'preview'});resolve();await preview;
 expect(callbacks).toHaveLength(0);
 let captured=false;const capture=frames.wait().then(()=>{captured=true;});
 await new Promise(done=>setTimeout(done,0));expect(captured).toBe(false);expect(callbacks).toHaveLength(1);
 callbacks.shift()!(0);expect(captured).toBe(false);expect(callbacks).toHaveLength(1);
 callbacks.shift()!(0);await capture;expect(captured).toBe(true);await frames.dispose();
});
it('preview still waits for chained work and rejects drawing failures',async()=>{
 const frames=createCompositionFrameScope();let release!:()=>void;
 const second=new Promise<void>(done=>{release=done;});
 frames.track(Promise.resolve().then(()=>frames.track(second)));
 let done=false;const wait=frames.wait({mode:'preview'}).then(()=>{done=true;});
 await new Promise(resolve=>setTimeout(resolve,0));expect(done).toBe(false);release();await wait;
 frames.track(Promise.reject(new Error('bad draw')));
 await expect(frames.wait({mode:'preview'})).rejects.toThrow('bad draw');await frames.dispose();
});

it('native screenshot readiness drains cascading work without display paint ticks', async () => {
 const raf = vi.fn(); vi.stubGlobal('requestAnimationFrame', raf);
 const frames = createCompositionFrameScope(); let resolve!: () => void;
 const second = new Promise<void>(r => { resolve = r; });
 frames.track(Promise.resolve().then(() => { frames.track(second); }));
 let done = false; const waiting = frames.wait({ mode: 'screenshot' }).then(() => { done = true; });
 await Promise.resolve(); await Promise.resolve(); expect(done).toBe(false);
 resolve(); await waiting; expect(raf).not.toHaveBeenCalled(); await frames.dispose();
});
