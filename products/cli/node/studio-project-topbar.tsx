import { useRef, useState, useSyncExternalStore } from 'react';
import { Cloud, LayoutGrid, Upload } from 'lucide-react';
import { getLocale, subscribeLocale } from '@motionharness/core/i18n';
import { Button } from '@motionharness/ui/button';
import { ButtonGroup } from '@motionharness/ui/button-group';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@motionharness/ui/dropdown-menu';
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
  const community = home ? localHome('community') : undefined;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openingCommunityTab = useRef(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const label = en ? 'Join beta community' : '加入内测群';
  const templateLabel = en ? 'Template community' : '模板社区';

  async function publish() {
    if (busy || publishing || !publishProject) return;
    setPublishing(true);
    setPublishError('');
    try {
      await publishProject();
    } catch (error) {
      setPublishError(error instanceof Error ? error.message : String(error));
    } finally {
      setPublishing(false);
    }
  }
  async function review() {
    if (busy || reviewing || !cloudReview) return;
    setReviewing(true);
    setReviewError('');
    try { await cloudReview(); }
    catch (error) { setReviewError(error instanceof Error ? error.message : String(error)); }
    finally { setReviewing(false); }
  }
  return <div className="studio-hub-actions">
    <style>{inviteStyle + topbarStyle}</style>
    <Button ref={trigger} data-telemetry-id="topbar.community" className="studio-community-pill" variant="outline"
      aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <i className="studio-sun-dot" aria-hidden="true"/><span>{label}</span>
    </Button>
    <CommunityDialog open={open} close={() => setOpen(false)} returnFocus={trigger}
      configUrl={typeof __MH_COMMUNITY_CONFIG_URL__ === 'string' ? __MH_COMMUNITY_CONFIG_URL__ : ''}/>
    {home && community && <ButtonGroup className="studio-template-group" size="default" aria-label={en ? 'Template community and account' : '模板社区与账号'}>
      <div className="studio-account-slot"><StudioHubAccount home={home} cloudReview={cloudReview ? review : undefined}/></div>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button data-telemetry-id="project.templates" className="studio-template-community" variant="ghost" disabled={busy || publishing}
            aria-label={templateLabel} title={templateLabel}>
            <LayoutGrid aria-hidden="true"/><span>{templateLabel}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="studio-template-menu" align="end" onCloseAutoFocus={event => {
          // Opening a tab transfers browser focus. A delayed menu close must
          // not restore focus over a menu the user has already reopened.
          if (openingCommunityTab.current) event.preventDefault();
          openingCommunityTab.current = false;
        }}>
          <DropdownMenuItem asChild data-telemetry-id="project.templates.browse" onSelect={() => { openingCommunityTab.current = true; }}>
            <a href={community} target="_blank" rel="noopener noreferrer">
              <LayoutGrid aria-hidden="true"/>{en ? 'Open template community' : '进入模板社区'}
            </a>
          </DropdownMenuItem>
          {cloudReview && <DropdownMenuItem data-telemetry-id="project.cloud-review" onSelect={() => void review()}>
            <Cloud aria-hidden="true"/>{en ? 'Cloud review' : '云端审阅'}
          </DropdownMenuItem>}
          {publishProject && <DropdownMenuItem data-telemetry-id="project.templates.publish" onSelect={() => void publish()}>
            <Upload aria-hidden="true"/>{en ? 'Submit template' : '投稿模板'}
          </DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>}
    {(publishError || reviewError) && <span className="studio-product-notice" role="alert">{publishError || reviewError}</span>}
  </div>;
}

// The publication iframe uses the viewer; this only configures the fallback
// local workspace shown by older or embedded preview sessions.
export const publicationPreviewFeatures = { export: false, checkpoints: false, assets: false, agent: false, projectFiles: false } as const;
