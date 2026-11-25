import { useState, type RefObject } from 'react';
import { Button } from '@motionharness/ui/button';
import { ListRestart } from 'lucide-react';
import { useStudioI18n } from '../../lib/i18n.js';
import { agentHookState, useAgentSyncController } from '../../studio/agent-sync.js';
import { lazyFeature } from '../../studio/lazy-feature.js';
import type { StudioRequest } from '../../studio/transport.js';
import { useProjectMenuItem } from './project-menu.js';

const AgentHookManager = lazyFeature(async () => (await import('./AgentHookManager.js')).AgentHookManager);
type ManagerFocus = { opener: HTMLElement | null; fallback?: HTMLElement | null };

export function AgentHookControls({ request, projectDirectory, menuButton }: {
  request: StudioRequest; projectDirectory?: string; menuButton: RefObject<HTMLButtonElement | null>;
}) {
  const controller = useAgentSyncController(request), { text } = useStudioI18n();
  const [dialog, setDialog] = useState<ManagerFocus & { open: boolean }>();
  const sync = controller.sync;
  const label = text('标记自动同步');
  const reconnect = sync?.enabled && sync.agents.some(agent => agent.enabled !== false && agent.issue?.code === 'missingExecutable');
  useProjectMenuItem('menu.marker-sync', {
    label: (reconnect ? text('重新接入标记同步') : label) + '…', icon: ListRestart, dialog: true,
    select: opener => setDialog({ open: true, opener }),
  });
  return <>
    {sync?.agents.some(agent => agentHookState(sync, agent) === '已运行') && <Button type="button" className="studio-agent-hook-trigger" variant="ghost" size="icon"
      data-telemetry-id="topbar.agent-hooks" aria-label={label} title={label} aria-haspopup="dialog"
      onClick={event => setDialog({ open: true, opener: event.currentTarget, fallback: menuButton.current })}>
      <ListRestart size={15} aria-hidden="true"/>
    </Button>}
    {dialog && <AgentHookManager {...dialog} close={() => setDialog(current => current && { ...current, open: false })} controller={controller} projectDirectory={projectDirectory}/>}
  </>;
}
