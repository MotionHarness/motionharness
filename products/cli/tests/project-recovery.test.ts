import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectSession, ProjectSessionSnapshot } from '@motionharness/studio';
import { createProjectRecovery, retainProjectEntry } from '../../../packages/studio/src/studio/project-recovery.js';

const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach(dispose => dispose()); vi.useRealTimers(); });
function fixture(connected = false) {
  let snapshot = { connection: connected ? 'connected' : 'disconnected' } as ProjectSessionSnapshot;
  const observers = new Set<() => void>();
  const reconnect = vi.fn(async () => { if (snapshot.connection !== 'connected') throw new Error('Session unavailable'); });
  const project = { getSnapshot: () => snapshot, reconnect, subscribe: (listener: () => void) => { observers.add(listener); return () => { observers.delete(listener); }; } } as Pick<ProjectSession, 'getSnapshot' | 'reconnect' | 'subscribe'> as ProjectSession;
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ sessionUrl: 'http://127.0.0.1:12345/s/replacement' })));
  const reload = vi.fn(), beforeReload = vi.fn(async () => {});
  const recovery = createProjectRecovery({ project, entry: '/projects/entry', sessionUrl: 'http://127.0.0.1:12345/s/original', beforeReload, reload, fetch: fetcher });
  cleanups.push(recovery.dispose);
  return { recovery, fetcher, reconnect, reload, beforeReload, publish: (connection: ProjectSessionSnapshot['connection']) => { snapshot = { ...snapshot, connection }; observers.forEach(listener => listener()); } };
}
it('reopens only the registered project once when several recovery requests overlap', async () => {
  const f = fixture();
  await Promise.all([f.recovery.reopen(), f.recovery.reopen()]);
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  expect(f.fetcher.mock.calls[0]).toMatchObject(['/projects/entry/open', { method: 'POST' }]);
  expect(f.beforeReload).toHaveBeenCalledOnce();
  expect(f.reload).toHaveBeenCalledOnce();
});
it('keeps the existing editor on a successful automatic reconnect', async () => {
  vi.useFakeTimers(); const f = fixture();
  f.reconnect.mockImplementation(async () => {});
  await vi.advanceTimersByTimeAsync(1500);
  expect(f.reconnect).toHaveBeenCalledOnce();
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(f.reload).not.toHaveBeenCalled();
  f.publish('connected');
});
it('bounds automatic retries and leaves a usable manual retry after failure', async () => {
  vi.useFakeTimers(); const f = fixture();
  f.fetcher.mockRejectedValue(new Error('Local service unavailable'));
  await vi.advanceTimersByTimeAsync(60000);
  expect(f.fetcher).toHaveBeenCalledTimes(3);
  expect(f.recovery.getSnapshot()).toMatchObject({ pending: false, error: expect.stringContaining('Local service unavailable') });
  await expect(f.recovery.reopen()).rejects.toThrow('Local service unavailable');
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});
it('does not discard an unfinished edit or navigate after disposal', async () => {
  const f = fixture();
  f.beforeReload.mockRejectedValue(new Error('Unconfirmed edit'));
  await expect(f.recovery.reopen()).rejects.toThrow('Unconfirmed edit');
  expect(f.reload).not.toHaveBeenCalled();
  let finish!: (value: Response) => void;
  f.fetcher.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const work = f.recovery.reopen();
  await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(2));
  f.recovery.dispose();
  finish(new Response(JSON.stringify({ sessionUrl: 'http://127.0.0.1:12345/s/new' })));
  await work;
  expect(f.reload).not.toHaveBeenCalled();
});
it('retains the entry across missed heartbeats and releases it once when the page closes', async () => {
  vi.useFakeTimers();
  const events = Object.assign(new EventTarget(), { document: new EventTarget() }) as unknown as Window;
  const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Host unavailable')).mockResolvedValue(new Response('{}'));
  const dispose = retainProjectEntry('/projects/project/id', { events, fetch: fetcher });
  cleanups.push(dispose);
  await vi.advanceTimersByTimeAsync(30000);
  expect(fetcher).toHaveBeenCalledTimes(2);
  events.dispatchEvent(new Event('online'));
  expect(fetcher).toHaveBeenCalledTimes(3);
  const retained = JSON.parse(fetcher.mock.calls[0][1]?.body as string);
  expect(retained).toMatchObject({ clientId: expect.any(String), released: false });
  events.dispatchEvent(new Event('pagehide'));
  dispose(); events.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(60000);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls[3]).toMatchObject(['/projects/project/id/page', { keepalive: true }]);
  expect(JSON.parse(fetcher.mock.calls[3][1]?.body as string)).toEqual({ ...retained, released: true });
});
it.each([false,true])('recovers after the retry budget even if the outage falls between heartbeats (initially alive=%s)',async initiallyAlive=>{
  vi.useFakeTimers();
  const events=Object.assign(new EventTarget(),{document:new EventTarget()}) as unknown as Window;
  let available=initiallyAlive,connection=initiallyAlive?'connected':'disconnected';
  const listeners=new Set<()=>void>();
  const opens=vi.fn(),reload=vi.fn(()=>{connection='connected';});
  const fetcher=vi.fn<typeof fetch>(async url=>{
    if(String(url).endsWith('/open'))opens();
    if(!available)throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({sessionUrl:'http://127.0.0.1:12345/s/replacement'}));
  });
  const recovery=createProjectRecovery({entry:'/projects/entry',sessionUrl:'http://127.0.0.1:12345/s/old',events,fetch:fetcher,
    project:{getSnapshot:()=>({connection:connection as 'disconnected'|'connected'}),subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);},reconnect:async()=>{throw new Error('Old session expired');}},
    beforeReload:async()=>{},reload});
  cleanups.push(recovery.dispose);
  await vi.advanceTimersByTimeAsync(0);available=false;connection='disconnected';listeners.forEach(listener=>listener());
  await vi.advanceTimersByTimeAsync(initiallyAlive?25000:60000);expect(opens).toHaveBeenCalledTimes(3);expect(reload).not.toHaveBeenCalled();
  available=true;await vi.advanceTimersByTimeAsync(initiallyAlive?5000:30000);
  expect(opens).toHaveBeenCalledTimes(4);expect(reload).toHaveBeenCalledOnce();
});
it('does not revive recovery from an in-flight heartbeat after disposal',async()=>{
  vi.useFakeTimers();
  const events=Object.assign(new EventTarget(),{document:new EventTarget()}) as unknown as Window;
  let finish!:(response:Response)=>void;
  const reconnect=vi.fn(async()=>{}),fetcher=vi.fn<typeof fetch>(()=>new Promise(resolve=>{finish=resolve;}));
  const recovery=createProjectRecovery({entry:'/projects/entry',sessionUrl:'http://127.0.0.1:12345/s/old',events,fetch:fetcher,
    project:{getSnapshot:()=>({connection:'disconnected'}),subscribe:()=>()=>{},reconnect},beforeReload:async()=>{},reload:vi.fn()});
  const finishHeartbeat=finish;recovery.dispose();finishHeartbeat(new Response('{}'));await vi.advanceTimersByTimeAsync(60000);
  expect(reconnect).not.toHaveBeenCalled();
});
