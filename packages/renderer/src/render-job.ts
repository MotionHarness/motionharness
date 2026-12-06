import type { RenderAction, RenderArtifact, RenderFailure, RenderJob, RenderJobEvent, RenderJobState, RenderOutcome, RenderPhase, RenderProgress } from "./render-contracts.js";

export interface RenderJobContext {
  readonly signal: AbortSignal;
  update(phase: Exclude<RenderPhase, "created" | "awaiting-action" | "cancelling" | "completed" | "cancelled" | "failed">, details?: { message?: string; progress?: RenderProgress }): void;
  status(message: string): void;
  diagnostic(kind: string, data: unknown): void;
  preview(blob: Blob, frame: number): void;
  requestAction<T>(action: Omit<RenderAction, "id">, perform: () => T | Promise<T>, disposeLateResult?: (value: T) => void | Promise<void>): Promise<T>;
}
export interface RenderJobExecutor {
  run(context: RenderJobContext): Promise<RenderArtifact>;
  dispose(): void | Promise<void>;
}
const aborted = () => new DOMException("Render cancelled", "AbortError");
const terminal = (phase: RenderPhase) => ["completed", "cancelled", "failed"].includes(phase);
function isAbortError(error: unknown): boolean {
  try { return (error as { name?: unknown } | null)?.name === "AbortError"; }
  catch { return false; }
}
function failure(error: unknown): RenderFailure {
  try {
    const value = error as { code?: unknown; message?: unknown; details?: RenderFailure["details"] } | null;
    return Object.freeze({ code: typeof value?.code === "string" ? value.code : "render_failed", message: typeof value?.message === "string" ? value.message : String(error), ...(value?.details ? { details: Object.freeze({ ...structuredClone(value.details), conditions: Object.freeze({ ...value.details.conditions }) }) } : {}) });
  } catch {
    // Rejection reasons need not be Error objects or support string conversion.
    // Reporting them must never skip cleanup or leave done pending.
    return Object.freeze({ code: "render_failed", message: "Render failed" });
  }
}
/** Lifecycle engine for adapters. It owns no DOM, capture stream, filesystem or
 * download destination and does not assert immutable module/resource inputs. */
export function createRenderJob(executor: RenderJobExecutor): RenderJob {
  type Observer = { listener: (event: RenderJobEvent) => void; active: boolean; revision: number };
  const controller = new AbortController(), listeners = new Set<Observer>();
  const notifications: Array<{ event: RenderJobEvent; recipients: Observer[] }> = [];
  const acquisitions = new Map<Promise<void>, () => void>(), cleanupFailures: unknown[] = [];
  let notifying = false;
  let state: RenderJobState = Object.freeze({ phase: "created", revision: 0 });
  let started = false, finishing = false, actionSerial = 0;
  let action: { id: string; perform(): void; cancel(): void } | undefined;
  let resolveDone!: (outcome: RenderOutcome) => void;
  const done = new Promise<RenderOutcome>(resolve => { resolveDone = resolve; });
  const emit = (event: RenderJobEvent, recipients = [...listeners]) => {
    notifications.push({ event, recipients });
    if (notifying) return;
    notifying = true;
    try {
      while (notifications.length) {
        const notification = notifications.shift()!;
        for (const observer of notification.recipients) {
          if (!observer.active) continue;
          if (notification.event.type === "state") {
            if (notification.event.state.revision <= observer.revision) continue;
            observer.revision = notification.event.state.revision;
          }
          try {
            // Async listeners are legal even with a void callback signature.
            // Do not await them or let their rejection escape the observer edge.
            void Promise.resolve(observer.listener(notification.event)).catch(() => {});
          } catch { /* Observers cannot change task ownership. */ }
        }
      }
    } finally { notifying = false; }
  };
  const publish = (next: Omit<RenderJobState, "revision">) => {
    state = Object.freeze({ ...next, revision: state.revision + 1,
      ...(next.progress ? { progress: Object.freeze({ ...next.progress }) } : {}),
      ...(next.action ? { action: Object.freeze({ ...next.action }) } : {}),
    });
    emit(Object.freeze({ type: "state", state }));
  };
  const finish = async (outcome: RenderOutcome) => {
    if (finishing || terminal(state.phase)) return;
    finishing = true;
    action?.cancel(); action = undefined;
    for (const cancel of acquisitions.values()) cancel();
    // An action may have opened a native permission prompt which cannot itself
    // be aborted. Keep the Scene/realm reservation until it settles and any
    // late result cleanup finishes, even though run already observed abort.
    while (acquisitions.size) await Promise.all([...acquisitions.keys()]);
    try { await executor.dispose(); } catch (error) { cleanupFailures.push(error); }
    const result: RenderOutcome = cleanupFailures.length ? { status: "failed", failure: failure(cleanupFailures.length === 1 ? cleanupFailures[0] : new AggregateError(cleanupFailures, "Render resource cleanup failed")) } : controller.signal.aborted ? { status: "cancelled" } : outcome;
    publish({ phase: result.status, ...(result.status === "failed" ? { failure: result.failure } : {}) });
    resolveDone(Object.freeze(result)); listeners.clear();
  };
  const context: RenderJobContext = {
    signal: controller.signal,
    update(phase, details = {}) {
      if (controller.signal.aborted || finishing || terminal(state.phase)) return;
      const { action: _action, failure: _failure, ...previous } = state;
      publish({ ...previous, phase, ...details });
    },
    status(message) {
      if (!controller.signal.aborted && !finishing && !terminal(state.phase)) publish({ ...state, message });
    },
    preview(blob, frame) {
      if (!controller.signal.aborted && !finishing && !terminal(state.phase)) emit(Object.freeze({ type: "preview", blob, frame }));
    },
    diagnostic(kind, data) {
      if (!controller.signal.aborted && !finishing && !terminal(state.phase)) emit(Object.freeze({ type: "diagnostic", kind, data }));
    },
    requestAction(description, perform, disposeLateResult) {
      if (controller.signal.aborted || finishing) return Promise.reject(aborted());
      if (action || acquisitions.size) return Promise.reject(new Error("A render job already has a pending user action"));
      const id = `action-${++actionSerial}`;
      return new Promise((resolve, reject) => {
        let settled = false;
        const cancel = () => {
          if (settled) return;
          settled = true; controller.signal.removeEventListener("abort", cancel);
          if (action?.id === id) action = undefined;
          reject(aborted());
        };
        controller.signal.addEventListener("abort", cancel, { once: true });
        action = { id, cancel, perform() {
          if (settled || controller.signal.aborted) return;
          let finishAcquisition!: () => void;
          const acquisition = new Promise<void>(resolve => { finishAcquisition = resolve; });
          acquisitions.set(acquisition, cancel);
          const acquired = () => { acquisitions.delete(acquisition); finishAcquisition(); };
          let pending: unknown;
          try {
            // Do not defer this call through .then/queueMicrotask: native capture
            // acquisition must begin on the performAction caller's click stack.
            pending = perform();
          } catch (error) {
            settled = true; controller.signal.removeEventListener("abort", cancel); reject(error); acquired(); return;
          }
          context.update("preparing", { message: description.description });
          void Promise.resolve(pending as ReturnType<typeof perform>).then(async value => {
            try {
              if (settled || controller.signal.aborted) await disposeLateResult?.(value);
              else { settled = true; controller.signal.removeEventListener("abort", cancel); resolve(value); }
            } catch (error) { cleanupFailures.push(error); }
            finally { acquired(); }
          }, error => {
            if (!settled) { settled = true; controller.signal.removeEventListener("abort", cancel); reject(error); }
            acquired();
          });
        } };
        publish({ phase: "awaiting-action", action: { ...description, id } });
      });
    },
  };
  const job: RenderJob = {
    done,
    read: () => state,
    subscribe(listener) {
      const observer: Observer = { listener, active: true, revision: -1 };
      if (!terminal(state.phase)) listeners.add(observer);
      emit(Object.freeze({ type: "state", state }), [observer]);
      return () => { observer.active = false; listeners.delete(observer); };
    },
    start() {
      if (started || finishing || controller.signal.aborted || terminal(state.phase)) return;
      started = true; publish({ phase: "preparing" });
      if (controller.signal.aborted) { void finish({ status: "cancelled" }); return; }
      // run may synchronously throw even though the adapter declares a Promise.
      let running: Promise<RenderArtifact>;
      try { running = executor.run(context); }
      catch (error) { void finish({ status: "failed", failure: failure(error) }); return; }
      void Promise.resolve(running).then(artifact => finish({ status: "completed", artifact: Object.freeze({ ...artifact }) }), error => finish(controller.signal.aborted || isAbortError(error) ? { status: "cancelled" } : { status: "failed", failure: failure(error) }));
    },
    performAction(id) {
      if (!action || action.id !== id || controller.signal.aborted || finishing || terminal(state.phase)) return false;
      const pending = action; action = undefined; pending.perform(); return true;
    },
    cancel() {
      if (controller.signal.aborted || terminal(state.phase)) return;
      controller.abort(); publish({ phase: "cancelling" });
      if (!started) void finish({ status: "cancelled" });
    },
  };
  return Object.freeze(job);
}
