import type {TemplateRenderContext} from '@motionharness/project-format';
import type {CompositionSchema} from '@motionharness/sdk';
import {envelope, matchesIdentity, readIdentityParams, type WorkRuntimeIdentity, type WorkRuntimeRole} from '../work-runtime-sandbox.js';
import {connectParentPort, loadProManifest, manifestAssetUrl} from './wire.js';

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
  const manifest = await loadProManifest(schema, '../manifest.json', 'Component declarations changed between build and Studio');
  const {port, data} = await connectParentPort(identity as unknown as Record<string, unknown>, value => matchesIdentity(value, identity));
  const send = (message: Record<string, unknown>, transfer: Transferable[] = []) => port.postMessage(envelope(identity, message), transfer);
  return {
    identity,
    role,
    manifest,
    port,
    send,
    asset: manifestAssetUrl(manifest, '../'),
    locale: data.locale === 'en' ? 'en' : 'zh-CN',
    theme: data.theme === 'light' ? 'light' : 'dark',
  };
}
