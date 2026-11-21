import { randomUuid } from '@motionharness/core/browser-crypto';
import {projectFailure,responseError,StudioRequestError,type ProjectFailure} from './transport.js';
import type { ProjectSessionSnapshot } from './project-session.js';
import {emitStudioTelemetry,telemetryId} from './ui-telemetry.js';

/** Keep the project entry usable even while its directory is unavailable.
 * Losing a heartbeat cannot prove that a sleeping page has been closed. */
export function retainProjectEntry(entry: string, options: { events: Window; fetch?: typeof fetch; available?(): void }) {
  const clientId = randomUuid();
  let closed = false;
  const send = async (released: boolean) => {
    try {
      const response = await (options.fetch ?? fetch)(`${entry}/page`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, released }),
        keepalive: released, signal: AbortSignal.timeout(10000) });
      if (!closed && !released && response.ok) options.available?.();
    } catch { /* The next heartbeat or wake can observe the service returning. */ }
  };
  const retain = () => { if (!closed) void send(false); };
  const dispose = () => {
    if (closed) return;
    closed = true; clearInterval(timer);
    for (const event of ['focus', 'online', 'pageshow']) options.events.removeEventListener(event, retain);
    options.events.document.removeEventListener('visibilitychange', retain);
    options.events.removeEventListener('pagehide', dispose);
    void send(true);
  };
  const timer = setInterval(retain, 30000);
  for (const event of ['focus', 'online', 'pageshow']) options.events.addEventListener(event, retain);
  options.events.document.addEventListener('visibilitychange', retain);
  options.events.addEventListener('pagehide', dispose);
  retain();
  return dispose;
}

/** Product-owned recovery can locate a replacement session. Ordinary Studio
 * polling only reconnects the existing host and never retries a data write. */
export type ProjectRecoveryState = ProjectFailure & {pending:boolean};

export function createProjectRecovery(options: {
  project: {
    reconnect(): Promise<void>;
    getSnapshot(): Pick<ProjectSessionSnapshot, 'connection'>;
    subscribe(listener: () => void): () => void;
  };
  entry: string;
  sessionUrl: string;
  beforeReload(manual: boolean): Promise<void>;
  reload(): void;
  fetch?: typeof fetch;
  events?: Window;
}) {
  let closed = false, attempts = 0, waitingForHost = false, timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let snapshot: ProjectRecoveryState = Object.freeze({ pending: false });
  const listeners = new Set<() => void>(), controller = new AbortController();
  const report=(name:string,fields:Record<string,unknown>={})=>emitStudioTelemetry(options.events?.document??null,name,fields);
  let previousConnection=options.project.getSnapshot().connection;
  const notify = (next: typeof snapshot) => {
    if (closed) return;
    snapshot = Object.freeze(next);
    for (const listener of listeners) try { listener(); } catch { /* Observers cannot cancel recovery. */ }
  };
  const reopen = (manual = true): Promise<void> => {
    if (closed) return Promise.reject(new Error('Project recovery is closed'));
    if (running) return running;
    clearTimeout(timer); timer = undefined;
    notify({ pending: true });
    const started=performance.now(),operation_id=telemetryId();report('studio.reopen_started',{operation_id});
    running = (async () => {
      let connected = false;
      try { await options.project.reconnect(); connected = true; } catch { /* Resolve the project entry next. */ }
      if (closed) return;
      if (connected) waitingForHost = false;
      if (connected && !manual) {report('studio.reopen_completed',{operation_id,duration_ms:Math.round(performance.now()-started)});return;}
      const response = await (options.fetch ?? fetch)(`${options.entry}/open`, {
        method: 'POST', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]),
      }).catch(error => { waitingForHost = true; throw error; });
      waitingForHost = false;
      const result = await response.json();
      if (!response.ok) throw responseError(result,response.status,'Could not reopen project');
      if (closed) return;
      if (typeof result.sessionUrl !== 'string' || new URL(result.sessionUrl, options.sessionUrl).origin !== new URL(options.sessionUrl).origin) throw new Error('Invalid project recovery response');
      if (manual || new URL(result.sessionUrl, options.sessionUrl).href !== new URL(options.sessionUrl).href) {
        try { await options.beforeReload(manual); }
        catch(error){throw new StudioRequestError(error instanceof Error?error.message:String(error),409,'PROJECT_REOPEN_BLOCKED');}
        if (!closed) {report('studio.reopen_completed',{operation_id,duration_ms:Math.round(performance.now()-started)});options.reload();}
      } else {await options.project.reconnect();report('studio.reopen_completed',{operation_id,duration_ms:Math.round(performance.now()-started)});}
    })().catch(error => { if(!closed)report('studio.reopen_failed',{operation_id,duration_ms:Math.round(performance.now()-started),error_code:waitingForHost?'unavailable':'operation_error',error_stage:'reopen'});notify({ pending: false, ...projectFailure(error) }); throw error; })
      .finally(() => { running = undefined; if (!snapshot.error) notify({ pending: false }); schedule(); });
    return running;
  };
  const schedule = () => {
    if (closed || running || timer || options.project.getSnapshot().connection !== 'disconnected' || attempts >= 3) return;
    timer = setTimeout(() => { timer = undefined; attempts++; void reopen(false).catch(() => {}); }, [1500, 5000, 15000][attempts]);
  };
  const unsubscribe = options.project.subscribe(() => {
    const connection=options.project.getSnapshot().connection;
    if(connection!==previousConnection){
      if(connection==='disconnected')report('studio.connection_lost');
      else if(previousConnection==='disconnected'&&connection==='connected')report('studio.reconnected');
      previousConnection=connection;
    }
    if (options.project.getSnapshot().connection === 'connected') {
      attempts = 0; clearTimeout(timer); timer = undefined;
      if (!running && snapshot.error) notify({ pending: false });
    } else schedule();
  });
  const wake = () => {
    if (options.events?.document.hidden) return;
    attempts = 0;
    if (options.project.getSnapshot().connection === 'disconnected') void reopen(false).catch(() => {});
  };
  for (const event of ['focus', 'online', 'pageshow']) options.events?.addEventListener(event, wake);
  options.events?.document.addEventListener('visibilitychange', wake);
  // A failed open can exhaust retries during an outage shorter than the page
  // heartbeat interval. Its next success must wake recovery even if that heartbeat
  // never observed the outage. Source/draft errors do not replenish the budget.
  const releaseEntry = options.events ? retainProjectEntry(options.entry, { events: options.events, fetch: options.fetch,
    available: () => { if (waitingForHost) wake(); },
  }) : undefined;
  schedule();
  return {
    reopen: () => reopen(true),
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() {
      closed = true; clearTimeout(timer); controller.abort(); unsubscribe(); listeners.clear(); releaseEntry?.();
      for (const event of ['focus', 'online', 'pageshow']) options.events?.removeEventListener(event, wake);
      options.events?.document.removeEventListener('visibilitychange', wake);
    },
  };
}
