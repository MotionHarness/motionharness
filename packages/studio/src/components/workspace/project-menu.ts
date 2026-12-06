import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import type { LucideIcon } from 'lucide-react';

export type ProjectMenuSection = 'navigation' | 'project' | 'settings';

export interface ProjectMenuItem {
  label: string;
  badge?: string;
  icon: LucideIcon;
  section?: ProjectMenuSection;
  disabled?: boolean;
  dialog?: boolean;
  select(opener: HTMLButtonElement | null): void;
}

export const ProjectMenu = createContext<((id: string, item?: ProjectMenuItem) => void) | null>(null);

/** Host controls stay mounted while the menu opens and closes. */
export function useProjectMenuItem(id: string, item?: ProjectMenuItem): boolean {
  const setItem = useContext(ProjectMenu);
  const select = useRef(item?.select);
  useLayoutEffect(() => { select.current = item?.select; });
  const { label, badge, icon, section, disabled, dialog } = item ?? {};
  useLayoutEffect(() => {
    if (!setItem || !label || !icon) return;
    setItem(id, { label, badge, icon, section, disabled, dialog, select: opener => select.current?.(opener) });
    return () => setItem(id);
  }, [setItem, id, label, badge, icon, section, disabled, dialog]);
  return setItem !== null;
}
