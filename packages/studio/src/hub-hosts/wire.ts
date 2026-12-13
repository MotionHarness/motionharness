import {TEMPLATE_PREVIEW_PROTOCOL, type TemplateIdentity, type TemplateTarget} from '@motionharness/core/template-preview';
import {readTemplateRenderContext, runtimeRecord, type TemplateRenderContext} from '@motionharness/project-format';
import type {CompositionSchema} from '@motionharness/sdk';

export function frameIdentity(buildId: string): TemplateIdentity {
  const params = new URL(location.href).searchParams;
  const get = (name: string) => {
    const value = params.get(name);
    if (!value || value.length > 256) throw new Error('Missing preview identity');
    return value;
  };
  const identity: TemplateIdentity = {
    protocol: TEMPLATE_PREVIEW_PROTOCOL,
    session: get('session'),
    versionId: get('versionId'),
    manifestSha256: get('manifestSha256'),
    buildId: get('buildId'),
  };
  if (params.get('protocol') !== TEMPLATE_PREVIEW_PROTOCOL || identity.buildId !== buildId) {
    throw new Error('Preview source identity differs');
  }
  return identity;
}

export function matchesIdentity(value: unknown, identity: TemplateIdentity): value is TemplateIdentity & Record<string, unknown> {
  return !!value && typeof value === 'object' && Object.entries(identity).every(([key, expected]) => (value as Record<string, unknown>)[key] === expected);
}

export function envelope(identity: TemplateIdentity, data: Record<string, unknown>) {
  return {...identity, ...data};
}

export function connectParentPort(
  identity: Record<string, unknown>,
  matches: (value: unknown) => boolean,
): Promise<{port: MessagePort; data: Record<string, unknown>}> {
  return new Promise(resolve => {
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== parent || !matches(event.data) || (event.data as Record<string, unknown>).type !== 'connect' || !event.ports[0]) return;
      removeEventListener('message', receive);
      const port = event.ports[0];
      port.start();
      resolve({port, data: event.data as Record<string, unknown>});
    };
    addEventListener('message', receive);
    parent.postMessage({...identity, type: 'ready'}, '*');
  });
}

export async function connectParent(identity: TemplateIdentity): Promise<{port: MessagePort; locale: 'zh-CN' | 'en'}> {
  const {port, data} = await connectParentPort(identity as unknown as Record<string, unknown>, value => matchesIdentity(value, identity));
  return {port, locale: data.locale === 'en' ? 'en' : 'zh-CN'};
}

export async function frameContext(manifestPath = 'manifest.json') {
  const response = await fetch(new URL(manifestPath, location.href), {credentials: 'omit'});
  if (!response.ok) throw new Error('Template manifest is unavailable');
  return readTemplateRenderContext(await response.json());
}

export async function loadProManifest(
  schema: CompositionSchema,
  manifestPath = 'manifest.json',
  mismatchError = 'Component declarations changed between build and preview',
): Promise<Extract<TemplateRenderContext, {projectType: 'pro'}>> {
  const manifest = await frameContext(manifestPath);
  if (manifest.projectType !== 'pro' || canonical(manifest.schema) !== canonical(schema)) {
    throw new Error(mismatchError);
  }
  return manifest;
}

export function manifestAssetUrl(manifest: TemplateRenderContext, prefix = '') {
  return (reference: {readonly $asset: string}) => {
    const item = manifest.assets.find(entry => entry.reference.$asset === reference.$asset);
    if (!item) throw new Error('The document references an undeclared original');
    return new URL(prefix + item.file, location.href).href;
  };
}

export function createPendingRpc(closeError: string) {
  const pending = new Map<number, {resolve(): void; reject(error: Error): void}>();
  let serial = 0;
  return {
    send(dispatch: (id: number) => void) {
      const id = ++serial;
      return new Promise<void>((resolve, reject) => {
        pending.set(id, {resolve, reject});
        dispatch(id);
      });
    },
    settle(id: number, error?: unknown) {
      const waiting = pending.get(id);
      if (!waiting) return;
      pending.delete(id);
      typeof error === 'string' ? waiting.reject(new Error(error)) : waiting.resolve();
    },
    rejectAll() {
      for (const waiting of pending.values()) waiting.reject(new Error(closeError));
      pending.clear();
    },
  };
}

export function createPageDisposer(cleanup: () => void | Promise<void>) {
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    return cleanup();
  };
  addEventListener('pagehide', () => { void dispose(); }, {once: true});
  return {dispose, isDisposed: () => disposed};
}

export function targetStatus(
  type: 'presented' | 'error',
  target: Pick<TemplateTarget, 'epoch' | 'requestId' | 'time' | 'revision'>,
  message?: string,
) {
  return {type, epoch: target.epoch, requestId: target.requestId, time: target.time, revision: target.revision, ...(message !== undefined ? {message} : {})};
}

export function readTarget(value: unknown): TemplateTarget {
  const data = runtimeRecord(value, 'preview target');
  for (const key of ['epoch', 'requestId', 'revision']) {
    if (typeof data[key] !== 'number' || !Number.isSafeInteger(data[key]) || Number(data[key]) < 0) {
      throw new Error('Invalid preview target identity');
    }
  }
  if (typeof data.time !== 'number' || !Number.isFinite(data.time) || data.time < 0 || typeof data.playing !== 'boolean') {
    throw new Error('Invalid preview target clock');
  }
  return data as unknown as TemplateTarget;
}

export function canonical(value: unknown): string {
  function sort(input: unknown): unknown {
    if (Array.isArray(input)) return input.map(sort);
    if (input && typeof input === 'object') {
      return Object.fromEntries(Object.keys(input).sort().map(key => [key, sort((input as Record<string, unknown>)[key])]));
    }
    return input;
  }
  return JSON.stringify(sort(JSON.parse(JSON.stringify(value))));
}

export function installLayout(port: MessagePort, identity: TemplateIdentity): () => void {
  const publish = () => port.postMessage(envelope(identity, {type: 'layout', height: Math.max(document.body.scrollHeight, 100)}));
  const observer = new ResizeObserver(publish);
  observer.observe(document.body);
  publish();
  return () => observer.disconnect();
}
