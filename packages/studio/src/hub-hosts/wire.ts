import {TEMPLATE_PREVIEW_PROTOCOL, type TemplateIdentity, type TemplateTarget} from '@motionharness/core/template-preview';
import {readTemplateRenderContext, runtimeRecord} from '@motionharness/project-format';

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

export async function connectParent(identity: TemplateIdentity): Promise<{port: MessagePort; locale: 'zh-CN' | 'en'}> {
  return new Promise(resolve => {
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== parent || !matchesIdentity(event.data, identity) || event.data.type !== 'connect' || !event.ports[0]) return;
      removeEventListener('message', receive);
      const port = event.ports[0];
      port.start();
      resolve({port, locale: event.data.locale === 'en' ? 'en' : 'zh-CN'});
    };
    addEventListener('message', receive);
    parent.postMessage(envelope(identity, {type: 'ready'}), '*');
  });
}

export async function frameContext() {
  const response = await fetch(new URL('manifest.json', location.href), {credentials: 'omit'});
  if (!response.ok) throw new Error('Template manifest is unavailable');
  return readTemplateRenderContext(await response.json());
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
