import { createContext, type ReactNode } from 'react';

export interface PerformanceControls { menu: ReactNode; trigger: ReactNode }
/** The mounted diagnostics panel contributes its menu toggle and topbar entry. */
export const PerformanceMenuSlot = createContext<((controls: PerformanceControls | null) => void) | null>(null);
