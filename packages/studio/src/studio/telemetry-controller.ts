export type TelemetryEpoch = string & { readonly __brand: 'TelemetryEpoch' };
export interface TelemetrySettings {
  enabled: boolean;
  configured: boolean;
  choicePending: boolean;
  epoch: TelemetryEpoch;
  notice: { state: 'pending' | 'presented'; version: number };
}

export type TelemetrySnapshot =
  | { kind: 'loading' }
  | { kind: 'ready'; settings: TelemetrySettings }
  | { kind: 'updating'; enabled: boolean; settings: TelemetrySettings | null }
  | { kind: 'unavailable'; settings: TelemetrySettings | null }
  | { kind: 'disposed' };

export interface StudioTelemetryController {
  readonly api: string;
  getSnapshot(): TelemetrySnapshot;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  setEnabled(enabled: boolean): Promise<void>;
  chooseInitialPreference(enabled: boolean): Promise<void>;
  markNoticePresented(version: number): Promise<void>;
  acceptPolicy(value: unknown): void;
  dispose(): void;
}

export function isTelemetryPreview(): boolean {
  return new URLSearchParams(location.search).get('telemetry') === 'preview';
}

function isEpoch(value: unknown): value is TelemetryEpoch {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= 18446744073709551615n;
}

export function parseTelemetrySettings(value: unknown): TelemetrySettings {
  if (typeof value !== 'object' || value === null || !('enabled' in value) || typeof value.enabled !== 'boolean'
    || !('configured' in value) || typeof value.configured !== 'boolean' || !('epoch' in value) || !isEpoch(value.epoch)
    || !('choicePending' in value) || typeof value.choicePending !== 'boolean'
    || !('notice' in value) || typeof value.notice !== 'object' || value.notice === null
    || !('state' in value.notice) || (value.notice.state !== 'pending' && value.notice.state !== 'presented')
    || !('version' in value.notice) || typeof value.notice.version !== 'number' || !Number.isSafeInteger(value.notice.version) || value.notice.version < 0) {
    throw new Error('Invalid telemetry settings');
  }
  return { enabled: value.enabled, configured: value.configured, choicePending: value.choicePending, epoch: value.epoch, notice: { state: value.notice.state, version: value.notice.version } };
}

export function createStudioTelemetryController(api: string): StudioTelemetryController {
  if (isTelemetryPreview()) {
    const inactive: TelemetrySnapshot = { kind: 'disposed' };
    return { api, getSnapshot: () => inactive, subscribe: () => () => {}, refresh: async () => {},
      setEnabled: async () => {}, chooseInitialPreference: async () => {}, markNoticePresented: async () => {}, acceptPolicy: () => {}, dispose: () => {} };
  }
  let snapshot: TelemetrySnapshot = { kind: 'loading' };
  let settings: TelemetrySettings | null = null;
  let generation = 0, disposed = false, suspended = false;
  let changing: Promise<void> | undefined;
  let reading: { generation: number; promise: Promise<void> } | undefined;
  const listeners = new Set<() => void>(), requests = new Set<AbortController>();
  const publish = (next: TelemetrySnapshot) => { snapshot = next; for (const listener of listeners) listener(); };
  const accept = (next: TelemetrySettings) => {
    const prior = settings;
    if (prior) {
      const notice = next.notice.version < prior.notice.version || (next.notice.version === prior.notice.version && prior.notice.state === 'presented') ? prior.notice : next.notice;
      if (BigInt(next.epoch) < BigInt(prior.epoch)) next = { ...prior, notice };
      else {
        if (next.epoch === prior.epoch && next.enabled !== prior.enabled) throw new Error('Inconsistent telemetry settings');
        next = { ...next, notice };
      }
    }
    settings = next;
    publish(suspended ? { kind: 'loading' } : { kind: 'ready', settings: next });
  };
  const request = async (path: string, body?: { enabled: boolean; initialChoice?: true } | { version: number }) => {
    const cancellation = new AbortController(); requests.add(cancellation);
    const timeout = setTimeout(() => cancellation.abort(), 15000);
    try {
      const response = await fetch(`${api}/telemetry/${path}`, { signal: cancellation.signal, cache: 'no-store',
        ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
      if (!response.ok) throw new Error('Telemetry settings request failed');
      const value: unknown = await response.json();
      return parseTelemetrySettings(value);
    } finally { clearTimeout(timeout); requests.delete(cancellation); }
  };
  const refresh = (): Promise<void> => {
    if (disposed || suspended || changing) return Promise.resolve();
    const version = generation;
    if (reading?.generation === version) return reading.promise;
    const promise = (async () => {
      try { const next = await request('settings'); if (!disposed && version === generation) accept(next); }
      catch { if (!disposed && version === generation) publish({ kind: 'unavailable', settings }); }
      finally { if (reading?.generation === version) reading = undefined; }
    })();
    reading = { generation: version, promise };
    return promise;
  };
  const pause = () => { generation++; publish({ kind: 'loading' }); };
  const wake = () => {
    if (disposed) return;
    suspended = document.hidden;
    if (changing) return;
    pause();
    if (!suspended) void refresh();
  };
  const hide = () => { if (!disposed) { suspended = true; if (!changing) pause(); } };
  const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
  const change = (enabled: boolean, initialChoice?: true) => {
    if (disposed) return Promise.reject(new Error('Telemetry controller disposed'));
    if (changing) return changing;
    const version = ++generation;
    publish({ kind: 'updating', enabled, settings });
    changing = (async () => {
      try {
        const next = await request('settings', { enabled, initialChoice });
        if (!disposed && version === generation) accept(next);
      } catch (error) {
        if (!disposed && version === generation) publish({ kind: 'unavailable', settings });
        throw error;
      } finally { changing = undefined; }
    })();
    return changing;
  };
  const controller: StudioTelemetryController = {
    api,
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh,
    setEnabled: enabled => change(enabled),
    chooseInitialPreference: enabled => change(enabled, true),
    markNoticePresented: async version => {
      if (disposed) return;
      const started = generation;
      const next = await request('notice', { version });
      if (!disposed && started === generation && snapshot.kind === 'ready') accept(next);
    },
    acceptPolicy: value => {
      if (disposed || snapshot.kind !== 'ready') return;
      try { accept(parseTelemetrySettings(value)); }
      catch { publish({ kind: 'unavailable', settings }); }
    },
    dispose: () => {
      if (disposed) return;
      disposed = true; generation++; clearInterval(timer);
      for (const cancellation of requests) cancellation.abort();
      requests.clear(); publish({ kind: 'disposed' }); listeners.clear();
      window.removeEventListener('focus', wake); window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake); window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', wake);
    },
  };
  window.addEventListener('focus', wake); window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake); window.addEventListener('pagehide', hide);
  document.addEventListener('visibilitychange', wake);
  void refresh();
  return controller;
}
