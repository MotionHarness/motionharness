import {createContext,useContext} from 'react';
import type {ViewInsets} from '../../studio/viewport.js';

/** Where the viewer's own controls float (the monitor's lower right). Pro's canvas
 * places its zoom controls here so both project types share one spot. */
export const StageControlsSlot=createContext<HTMLElement|null>(null);
export const useStageControlsSlot=()=>useContext(StageControlsSlot);

export const previewFullscreenKey = "F";
export const PreviewFullscreen = createContext<{ active: boolean; toggle(): void } | null>(null);
export const usePreviewFullscreen = () => useContext(PreviewFullscreen);

/** Read the clear area's resolved insets so CSS calc() values include the dock's
 * width. Observing this area's size also catches dock resizes while the full
 * monitor underneath stays the same size. */
export function readMonitorInsets(element:Element):ViewInsets{
 const style=getComputedStyle(element),read=(side:string)=>Math.max(0,parseFloat(style.getPropertyValue(side))||0);
 return {top:read('top'),right:read('right'),bottom:read('bottom'),left:read('left')};
}
