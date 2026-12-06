import { createContext, useContext, type ReactNode, type RefObject } from 'react';
import { lazyFeature } from '../../studio/lazy-feature.js';
import type { StudioRequest } from '../../studio/transport.js';

type AgentHookHost = { request: StudioRequest; projectDirectory?: string };
const Host = createContext<AgentHookHost | null>(null);
const AgentHookControls = lazyFeature(async () => (await import('./AgentHookControls.js')).AgentHookControls);

export function AgentHookProvider({ request, projectDirectory, children }: Partial<AgentHookHost> & { children: ReactNode }) {
  return <Host.Provider value={request ? { request, projectDirectory } : null}>{children}</Host.Provider>;
}

/** A host without an Agent port doesn't load controls or start the sync controller. */
export function AgentHookStatus({ menuButton }: { menuButton: RefObject<HTMLButtonElement | null> }) {
  const host = useContext(Host);
  return host && <AgentHookControls {...host} menuButton={menuButton}/>;
}
