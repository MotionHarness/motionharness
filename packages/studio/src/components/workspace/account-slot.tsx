import {createContext, useContext, type ReactNode} from 'react';
import {createPortal} from 'react-dom';

export const StudioAccountTarget = createContext<HTMLElement | null>(null);

export function StudioAccountSlot({children}: {children: ReactNode}) {
  const target = useContext(StudioAccountTarget);
  return target ? createPortal(children, target) : null;
}
