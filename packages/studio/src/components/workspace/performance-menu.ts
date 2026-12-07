import { createContext, type ReactNode } from 'react';

export interface PerformanceControls { menu: ReactNode; trigger: ReactNode }
export const PerformanceMenuSlot = createContext<((controls: PerformanceControls | null) => void) | null>(null);
