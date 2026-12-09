import { useRef, useState, useSyncExternalStore } from 'react';
import { getLocale, subscribeLocale } from '@motionharness/core/i18n';
import { Button } from '@motionharness/ui/button';
import { CommunityDialog } from './community-invite/CommunityDialog.js';
import { hubEnabled, localHome } from './project-home-actions.js';
import { StudioHubAccount } from './studio-hub-account.js';
import inviteStyle from './community-invite/community.css?inline';
import topbarStyle from './studio-project-topbar.css?inline';

declare const __MH_COMMUNITY_CONFIG_URL__: string | undefined;

function communityWebsiteUrl(configUrl: string): string {
  try {
    const parsed = new URL(configUrl);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.startsWith('api.') && parsed.hostname.slice(4).includes('.')
      ? parsed.hostname.slice(4)
      : parsed.hostname;
    return `https://${host}/home/`;
  } catch {
    return '';
  }
}

function readCommunityConfigUrl(): string {
  const fromMeta = typeof document !== 'undefined'
    ? document.querySelector<HTMLMetaElement>('meta[name="mh-community-config-url"]')?.content
    : undefined;
  if (typeof fromMeta === 'string' && fromMeta.trim()) return fromMeta.trim();
  return typeof __MH_COMMUNITY_CONFIG_URL__ === 'string' ? __MH_COMMUNITY_CONFIG_URL__.trim() : '';
}

export function StudioProjectTopbar({ busy, templates = true, publishProject, cloudReview }: {
  busy: boolean;
  templates?: boolean;
  publishProject?(): Promise<void>;
  cloudReview?(): Promise<void>;
}) {
  const en = useSyncExternalStore(subscribeLocale, getLocale, getLocale) === 'en';
  const home = templates && hubEnabled() ? localHome() : undefined;
  const communityConfigUrl = readCommunityConfigUrl();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = en ? 'Join beta community' : '加入内测群';
  if (!communityConfigUrl && !home) return null;

  return <div className="studio-hub-actions">
    <style>{inviteStyle + topbarStyle}</style>
    {communityConfigUrl && <>
      <Button ref={trigger} data-telemetry-id="topbar.community" className="studio-community-pill" variant="outline"
        aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <i className="studio-sun-dot" aria-hidden="true"/><span>{label}</span>
      </Button>
      <CommunityDialog open={open} close={() => setOpen(false)} returnFocus={trigger}
        configUrl={communityConfigUrl} websiteUrl={communityWebsiteUrl(communityConfigUrl)}/>
    </>}
    {home && <StudioHubAccount home={home} variant="topbar" busy={busy} publishProject={publishProject} cloudReview={cloudReview}/>}
  </div>;
}

export const publicationPreviewFeatures = { export: false, checkpoints: false, assets: false, agent: false, projectFiles: false } as const;
