import {readTemplateRenderContext, type TemplateRenderContext} from '@motionharness/project-format';
import type {CompositionSchema} from '@motionharness/sdk';
import {envelope, matchesIdentity, readIdentityParams, type WorkRuntimeIdentity, type WorkRuntimeRole} from '../work-runtime-sandbox.js';
import {canonical} from './wire.js';

export interface StudioPage {
  identity: WorkRuntimeIdentity;
  role: WorkRuntimeRole;
  manifest: TemplateRenderContext;
  port: MessagePort;
  send(message: Record<string, unknown>, transfer?: Transferable[]): void;
  asset(reference: {readonly $asset: string}): string;
  locale: 'zh-CN' | 'en';
  theme: 'dark' | 'light';
}

export async function connectStudioPage(buildId: string, schema: CompositionSchema): Promise<StudioPage> {
  const {role, ...identity} = readIdentityParams(new URL(location.href).searchParams, buildId);
  const response = await fetch(new URL('../manifest.json', location.href), {credentials: 'omit'});
  if (!response.ok) throw new Error('Template manifest is unavailable');
  const manifest = readTemplateRenderContext(await response.json());
  if (manifest.projectType !== 'pro' || canonical(manifest.schema) !== canonical(schema)) {
    throw new Error('Component declarations changed between build and Studio');
  }
  const connection = await new Promise<{port: MessagePort; data: Record<string, unknown>}>(resolve => {
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== parent || !matchesIdentity(event.data, identity) || (event.data as Record<string, unknown>).type !== 'connect' || !event.ports[0]) return;
      removeEventListener('message', receive);
      const port = event.ports[0];
      port.start();
      resolve({port, data: event.data as Record<string, unknown>});
    };
    addEventListener('message', receive);
    parent.postMessage(envelope(identity, {type: 'ready'}), '*');
  });
  const {port, data} = connection;
  const send = (message: Record<string, unknown>, transfer: Transferable[] = []) => port.postMessage(envelope(identity, message), transfer);
  const asset = (reference: {readonly $asset: string}) => {
    const item = manifest.assets.find(entry => entry.reference.$asset === reference.$asset);
    if (!item) throw new Error('The document references an undeclared original');
    return new URL('../' + item.file, location.href).href;
  };
  return {
    identity,
    role,
    manifest,
    port,
    send,
    asset,
    locale: data.locale === 'en' ? 'en' : 'zh-CN',
    theme: data.theme === 'light' ? 'light' : 'dark',
  };
}
