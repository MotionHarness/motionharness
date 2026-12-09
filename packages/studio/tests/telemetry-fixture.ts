import { vi } from 'vitest';
import type { TelemetrySettings } from '../src/studio/telemetry-controller.js';

export type WireSettings = Omit<TelemetrySettings, 'epoch'> & { epoch: string };
export const enabledPolicy = (): WireSettings => ({ enabled: true, configured: true, choicePending: false, epoch: '0', notice: { state: 'presented', version: 1 } });
export const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
export function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export function telemetryHost(policy = enabledPolicy()) {
  const events: { value: Record<string, unknown>; signal: AbortSignal | null | undefined }[] = [];
  const notices: unknown[] = [];
  const host = {
    policy, events, notices,
    read: async (): Promise<Response> => json(host.policy),
    write: async (enabled: boolean, initialChoice = false): Promise<Response> => {
      if (initialChoice && (!host.policy.choicePending || !host.policy.configured)) return json(host.policy);
      if (host.policy.choicePending || enabled !== host.policy.enabled) host.policy = { ...host.policy, enabled, choicePending: false, epoch: String(BigInt(host.policy.epoch) + 1n) };
      return json(host.policy);
    },
    deliver: async (): Promise<Response> => json({ ok: true, policy: host.policy }),
    fetch: vi.fn(async (url: string, options?: RequestInit): Promise<Response> => {
      if (url.endsWith('/telemetry/settings')) {
        if (options?.method === 'POST') {
          const value: unknown = JSON.parse(String(options.body));
          if (typeof value !== 'object' || value === null || !('enabled' in value) || typeof value.enabled !== 'boolean') throw Error('Expected enabled');
          return host.write(value.enabled, 'initialChoice' in value && value.initialChoice === true);
        }
        return host.read();
      }
      if (url.endsWith('/telemetry/notice')) {
        notices.push(JSON.parse(String(options?.body)));
        host.policy = { ...host.policy, notice: { ...host.policy.notice, state: 'presented' } };
        return json(host.policy);
      }
      if (!url.endsWith('/telemetry')) throw Error(`Unexpected request ${url}`);
      events.push({ value: JSON.parse(String(options?.body)), signal: options?.signal });
      return host.deliver();
    }),
  };
  vi.stubGlobal('fetch', host.fetch);
  return host;
}
export const settle = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
