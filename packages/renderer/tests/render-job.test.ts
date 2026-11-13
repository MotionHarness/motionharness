import { describe, expect, it, vi } from 'vitest';
import { createRenderJob, type RenderJobContext } from '../src/render-job.js';
import type { Renderer, SceneSession, RenderArtifact, RenderOutcome } from '../src/render-contracts.js';
const artifact: RenderArtifact = { blob: new Blob(['output']), mimeType: 'application/test', format: 'test', width: 1, height: 1 };
const deferred = <T>() => { let resolve!: (value: T) => void, reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

describe('renderer-independent task lifecycle', () => {
  it.each([
    ['null-prototype rejection', () => Object.create(null)],
    ['throwing error message', () => Object.defineProperty({}, 'message', { get() { throw new Error('message unavailable'); } })],
    ['throwing error name', () => Object.defineProperty({}, 'name', { get() { throw new Error('name unavailable'); } })],
  ] as const)('cleans up and settles unreadable %s values', async (_name, reason) => {
    const dispose = vi.fn();
    const execution = createRenderJob({ run: async () => { throw reason(); }, dispose });
    execution.start();
    expect(await execution.done).toMatchObject({ status: 'failed', failure: { code: 'render_failed' } });
    expect(dispose).toHaveBeenCalledTimes(1);
    const cleanup = createRenderJob({ run: async () => artifact, dispose: async () => { throw reason(); } });
    cleanup.start();
    expect(await cleanup.done).toMatchObject({ status: 'failed', failure: { code: 'render_failed' } });
  });
  it('runs a non-DOM Scene implementation, reports progress and settles only after disposal', async () => {
    const cleanup = deferred<void>(), frames: number[] = [], disposed = vi.fn(() => cleanup.promise);
    const scene: SceneSession = { prepareFrame: async time => { frames.push(time); }, dispose: disposed };
    const renderer: Renderer<SceneSession> = {
      capabilities: () => ({ id: 'headless-test', available: true, outputs: [{ format: 'test', mimeType: artifact.mimeType }], issues: [], requiresForeground: false, requiresUserAction: false, maxConcurrentJobs: 1 }),
      createJob: (scene, request) => createRenderJob({ run: async context => { await scene.prepareFrame(request.start, { signal: context.signal }); context.update('rendering', { progress: { completed: 1, total: 1 } }); return artifact; }, dispose: () => scene.dispose() }),
    };
    const job = renderer.createJob(scene, { format: 'test', width: 1, height: 1, fps: 1, start: 4, duration: 1, quality: 'high' });
    const events: string[] = []; job.subscribe(event => { if (event.type === 'state') events.push(event.state.phase); });
    let outcome: RenderOutcome | undefined; void job.done.then(value => { outcome = value; });
    job.start(); job.start(); await vi.waitFor(() => expect(disposed).toHaveBeenCalledTimes(1));
    expect(outcome).toBeUndefined(); expect(frames).toEqual([4]);
    cleanup.resolve(); expect((await job.done).status).toBe('completed'); expect(events).toEqual(['created', 'preparing', 'rendering', 'completed']);
  });
  it('does not let observers or late callbacks change terminal state', async () => {
    let context!: RenderJobContext;
    const job = createRenderJob({ run: async ctx => { context = ctx; ctx.update('rendering', { progress: { completed: 1, total: 2 } }); return artifact; }, dispose() {} });
    job.subscribe(() => { throw new Error('bad UI listener'); }); job.start(); await job.done;
    const state = job.read(); context.update('paused'); context.status('late'); context.diagnostic('late', {}); job.cancel(); job.start();
    expect(job.read()).toBe(state); expect(Object.isFrozen(state)).toBe(true);
  });
  it('cancels before start and disposes without running', async () => {
    const run = vi.fn(async () => artifact), dispose = vi.fn();
    const job = createRenderJob({ run, dispose }); job.cancel(); job.start(); job.cancel();
    expect(await job.done).toEqual({ status: 'cancelled' }); expect(run).not.toHaveBeenCalled(); expect(dispose).toHaveBeenCalledTimes(1);
  });
  it('discards success arriving after cancellation and waits for actual cleanup', async () => {
    const result = deferred<RenderArtifact>(), cleanup = deferred<void>();
    const job = createRenderJob({ run: () => result.promise, dispose: () => cleanup.promise });
    job.start(); job.cancel(); expect(job.read().phase).toBe('cancelling'); result.resolve(artifact);
    let finished = false; void job.done.then(() => { finished = true; }); await Promise.resolve(); expect(finished).toBe(false);
    cleanup.resolve(); expect(await job.done).toEqual({ status: 'cancelled' });
  });
  it('turns executor and disposal failures into explicit results', async () => {
    const execute = createRenderJob({ run: async () => { throw Object.assign(new Error('bad execution'), { code: 'specific' }); }, dispose() {} }); execute.start();
    expect(await execute.done).toEqual({ status: 'failed', failure: { code: 'specific', message: 'bad execution' } });
    const cleanup = createRenderJob({ run: async () => artifact, dispose: async () => { throw new Error('resource cleanup failed'); } }); cleanup.start();
    expect((await cleanup.done).status).toBe('failed');
  });
  it('calls a user action synchronously in the performAction stack, exactly once', async () => {
    let inClick = false; const acquisition = vi.fn(() => { expect(inClick).toBe(true); return 'granted'; });
    const job = createRenderJob({ run: async context => { expect(await context.requestAction({ kind: 'permission', label: 'Allow', description: 'Select input' }, acquisition)).toBe('granted'); return artifact; }, dispose() {} });
    job.start(); const id = job.read().action!.id; expect(acquisition).not.toHaveBeenCalled();
    expect(job.performAction('wrong')).toBe(false); inClick = true; expect(job.performAction(id)).toBe(true); inClick = false;
    expect(job.performAction(id)).toBe(false); expect((await job.done).status).toBe('completed'); expect(acquisition).toHaveBeenCalledTimes(1);
  });
  it('cancels an unperformed action without opening a native prompt', async () => {
    const acquisition = vi.fn(() => 'value');
    const job = createRenderJob({ run: async context => { await context.requestAction({ kind: 'permission', label: 'Allow', description: 'Select input' }, acquisition); return artifact; }, dispose() {} });
    job.start(); const id = job.read().action!.id; job.cancel(); expect(job.performAction(id)).toBe(false);
    expect(await job.done).toEqual({ status: 'cancelled' }); expect(acquisition).not.toHaveBeenCalled();
  });
  it('keeps cancelling until the native result and asynchronous late-result cleanup have settled', async () => {
    const pending = deferred<{ stop(): void }>(), cleanup = deferred<void>(), stop = vi.fn(), dispose = vi.fn();
    const job = createRenderJob({ run: async context => { await context.requestAction({ kind: 'permission', label: 'Allow', description: 'Select input' }, () => pending.promise, async value => { value.stop(); await cleanup.promise; }); return artifact; }, dispose });
    let finished = false; void job.done.then(() => { finished = true; });
    job.start(); job.performAction(job.read().action!.id); job.cancel();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(finished).toBe(false); expect(dispose).not.toHaveBeenCalled(); expect(job.read().phase).toBe('cancelling');
    pending.resolve({ stop }); await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(finished).toBe(false); expect(dispose).not.toHaveBeenCalled();
    cleanup.resolve(); expect(await job.done).toEqual({ status: 'cancelled' }); expect(dispose).toHaveBeenCalledTimes(1);
  });
  it('also disposes a pending native result when another executor operation fails without explicit cancellation', async () => {
    const pending = deferred<{ stop(): void }>(), execution = deferred<void>(), stop = vi.fn(), dispose = vi.fn();
    const job = createRenderJob({ run: async context => {
      await Promise.all([context.requestAction({ kind: 'permission', label: 'Allow', description: 'Select input' }, () => pending.promise, value => value.stop()), execution.promise]);
      return artifact;
    }, dispose });
    let finished = false; void job.done.then(() => { finished = true; });
    job.start(); job.performAction(job.read().action!.id); execution.reject(new Error('other operation failed'));
    await new Promise(resolve => setTimeout(resolve, 0)); expect(finished).toBe(false); expect(dispose).not.toHaveBeenCalled();
    pending.resolve({ stop });
    expect(await job.done).toEqual({ status: 'failed', failure: { code: 'render_failed', message: 'other operation failed' } });
    expect(stop).toHaveBeenCalledTimes(1); expect(dispose).toHaveBeenCalledTimes(1);
  });
  it('waits for a pending native refusal after cancellation before disposing', async () => {
    const pending = deferred<string>(), dispose = vi.fn();
    const job = createRenderJob({ run: async context => { await context.requestAction({ kind: 'permission', label: 'Allow', description: 'Select input' }, () => pending.promise); return artifact; }, dispose });
    job.start(); job.performAction(job.read().action!.id); job.cancel();
    await new Promise(resolve => setTimeout(resolve, 0)); expect(dispose).not.toHaveBeenCalled();
    pending.reject(new Error('native refused')); expect(await job.done).toEqual({ status: 'cancelled' }); expect(dispose).toHaveBeenCalledTimes(1);
  });
  it.each([undefined, null, new Error('late disposal failed')])('reports any late-result cleanup rejection as failure (%s)', async reason => {
    const pending = deferred<string>(), dispose = vi.fn();
    const job = createRenderJob({ run: async context => { await context.requestAction({ kind: 'permission', label: 'Allow', description: 'Select input' }, () => pending.promise, () => Promise.reject(reason)); return artifact; }, dispose });
    job.start(); job.performAction(job.read().action!.id); job.cancel(); pending.resolve('resource');
    expect((await job.done).status).toBe('failed'); expect(dispose).toHaveBeenCalledTimes(1);
  });
  it.each([undefined, null])('reports falsy executor disposal rejection as failure (%s)', async reason => {
    const job = createRenderJob({ run: async () => artifact, dispose: () => Promise.reject(reason) }); job.start();
    expect((await job.done).status).toBe('failed'); expect(job.read().phase).toBe('failed');
  });
  it('queues reentrant cancellation so every observer sees monotonic state revisions', async () => {
    const pending = deferred<RenderArtifact>(), cleanup = deferred<void>();
    const job = createRenderJob({ run: context => { context.update('rendering'); return pending.promise; }, dispose: () => cleanup.promise });
    const a: number[] = [], b: number[] = [], added: number[] = [];
    job.subscribe(event => {
      if (event.type !== 'state') return;
      a.push(event.state.revision);
      if (event.state.phase === 'rendering') {
        job.cancel();
        job.subscribe(next => { if (next.type === 'state') added.push(next.state.revision); });
      }
    });
    job.subscribe(event => { if (event.type === 'state') b.push(event.state.revision); });
    job.start(); expect(a).toEqual([0, 1, 2, 3]); expect(b).toEqual([0, 1, 2, 3]); expect(added).toEqual([3]);
    expect(job.read().phase).toBe('cancelling'); pending.resolve(artifact); cleanup.resolve(); await job.done;
    expect(b).toEqual([0, 1, 2, 3, 4]); expect(added).toEqual([3, 4]);
  });
  it('isolates async rejection from initial replay, later notifications and terminal replay', async () => {
    const rejected = vi.fn(async () => { throw new Error('async observer failed'); });
    const job = createRenderJob({ run: async context => { context.status('still running'); return artifact; }, dispose() {} });
    job.subscribe(rejected); job.start(); expect((await job.done).status).toBe('completed'); job.subscribe(rejected);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(rejected).toHaveBeenCalledTimes(5);
  });
  it('handles native prompt refusal and synchronous acquisition errors', async () => {
    for (const perform of [() => Promise.reject(new Error('denied')), () => { throw new Error('denied'); }]) {
      const job = createRenderJob({ run: async context => { await context.requestAction({ kind: 'permission', label: 'Allow', description: 'Select input' }, perform); return artifact; }, dispose() {} });
      job.start(); job.performAction(job.read().action!.id); expect(await job.done).toEqual({ status: 'failed', failure: { code: 'render_failed', message: 'denied' } });
    }
  });
});
