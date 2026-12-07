import {createContext,useContext} from 'react';
import type {ViewInsets} from '../../studio/viewport.js';

export const StageControlsSlot=createContext<HTMLElement|null>(null);
export const useStageControlsSlot=()=>useContext(StageControlsSlot);

export const PreviewFullscreen = createContext<{ active: boolean; toggle(): void } | null>(null);
export const usePreviewFullscreen = () => useContext(PreviewFullscreen);

export function readMonitorInsets(element:Element):ViewInsets{
 const style=getComputedStyle(element),read=(side:string)=>Math.max(0,parseFloat(style.getPropertyValue(side))||0);
 return {top:read('top'),right:read('right'),bottom:read('bottom'),left:read('left')};
}
