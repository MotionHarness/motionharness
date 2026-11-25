import { useRef, useState, useSyncExternalStore } from 'react';
import { LayoutGrid } from 'lucide-react';
import { getLocale, subscribeLocale } from '@motionharness/core/i18n';
import { Button } from '@motionharness/ui/button';
import { ButtonGroup } from '@motionharness/ui/button-group';
import { CommunityDialog } from './community-invite/CommunityDialog.js';
import { hubEnabled, localHome } from './project-home-actions.js';
import { StudioHubAccount } from './studio-hub-account.js';
import { openTemplateCommunity } from './open-template-community.js';
import inviteStyle from './community-invite/community.css?inline';
import topbarStyle from './studio-project-topbar.css?inline';

declare const __MH_COMMUNITY_CONFIG_URL__: string | undefined;

/** Product actions, shared by the two CLI editors. The editor provides only the slot. */
export function StudioProjectTopbar({ busy, templates = true }: { busy: boolean; templates?: boolean }) {
  const en = useSyncExternalStore(subscribeLocale, getLocale, getLocale) === 'en';
  const home = templates && hubEnabled() ? localHome() : undefined;
  const community = home ? localHome('community') : undefined;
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
    {home && community && <ButtonGroup className="studio-template-group" size="default" aria-label={en ? 'Template community and account' : '模板社区与账号'}>
      <div className="studio-account-slot"><StudioHubAccount home={home}/></div>
      <Button data-telemetry-id="project.templates" className="studio-template-community" variant="ghost" disabled={busy}
        aria-label={en ? 'Template community' : '模板社区'} title={en ? 'Template community' : '模板社区'} onClick={() => openTemplateCommunity(community)}>
        <LayoutGrid/><span>{en ? 'Template community' : '模板社区'}</span>
      </Button>
    </ButtonGroup>}
  </div>;
}

// The publication iframe uses the viewer; this only configures the fallback
// local workspace shown by older or embedded preview sessions.
export const publicationPreviewFeatures = { export: false, checkpoints: false, assets: false, agent: false, projectFiles: false } as const;
