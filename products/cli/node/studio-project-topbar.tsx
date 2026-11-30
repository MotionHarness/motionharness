import { useRef, useState, useSyncExternalStore } from 'react';
import { getLocale, subscribeLocale } from '@motionharness/core/i18n';
import { Button } from '@motionharness/ui/button';
import { CommunityDialog } from './community-invite/CommunityDialog.js';
import { hubEnabled, localHome } from './project-home-actions.js';
import { StudioHubAccount } from './studio-hub-account.js';
import inviteStyle from './community-invite/community.css?inline';
import topbarStyle from './studio-project-topbar.css?inline';

declare const __MH_COMMUNITY_CONFIG_URL__: string | undefined;

/** Product actions, shared by the two CLI editors. The editor provides only the slot. */
export function StudioProjectTopbar({ busy, templates = true, publishProject, cloudReview }: {
  busy: boolean;
  templates?: boolean;
  publishProject?(): Promise<void>;
  cloudReview?(): Promise<void>;
}) {
  const en = useSyncExternalStore(subscribeLocale, getLocale, getLocale) === 'en';
  const home = templates && hubEnabled() ? localHome() : undefined;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = en ? 'Join beta community' : '加入内测群';

  return <div className="studio-hub-actions">
    <style>{inviteStyle + topbarStyle}</style>
    <Button ref={trigger} data-telemetry-id="topbar.community" className="studio-community-pill" variant="outline"
      aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <i className="studio-sun-dot" aria-hidden="true"/><span>{label}</span>
    </Button>
    <CommunityDialog open={open} close={() => setOpen(false)} returnFocus={trigger}
      configUrl={typeof __MH_COMMUNITY_CONFIG_URL__ === 'string' ? __MH_COMMUNITY_CONFIG_URL__ : ''}/>
    {home && <StudioHubAccount home={home} variant="topbar" busy={busy} publishProject={publishProject} cloudReview={cloudReview}/>}
  </div>;
}

// The publication iframe uses the viewer; this only configures the fallback
// local workspace shown by older or embedded preview sessions.
export const publicationPreviewFeatures = { export: false, checkpoints: false, assets: false, agent: false, projectFiles: false } as const;
