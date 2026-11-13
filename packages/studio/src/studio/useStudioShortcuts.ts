import { timelineOverlayOpen } from "./useTimelineNavigation.js";
import {useEffect,useRef} from "react";
import {useStudioScope,inStudioScope} from './scope.js';
export interface StudioShortcuts {locked:boolean;copy?():void;cut?():void;paste?():void;addMarker?():void;undo?():void;redo?():void;remove?():void;toggle():void;step(direction:-1|1):void;zoom?(direction:'in'|'out'|'fit'):void}

const popover='[data-slot="popover-content"]';
const keyboardOverlay=`[role="menu"],[role="listbox"],[role="alertdialog"],[role="dialog"]:not(${popover})`;
const openKeyboardOverlay=[
 '[role="menu"][data-state="open"]','[role="listbox"][data-state="open"]',
 `[role="dialog"][data-state="open"]:not([aria-modal="false"]):not(${popover})`,
 '[role="alertdialog"][data-state="open"]:not([aria-modal="false"])','dialog[open]','[aria-modal="true"]:not([data-state="closed"])',
].join(',');
const slider='[role="slider"],input[type="range"]';
const spaceControl=`button,[role="button"],[role="tab"],${slider}`;
const popupTrigger='[aria-haspopup]:not([aria-haspopup="false"]),button[role="combobox"][aria-expanded]';
const localSpaceControl='input:not([type="range"]),textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[role="combobox"]:not(button),[role="spinbutton"],[role="checkbox"],[role="radio"],[role="switch"],a,summary';

/** Local editors and overlays get first refusal. Never hijack text undo or IME. */
export function useStudioShortcuts(commands:StudioShortcuts){
 const scope=useStudioScope();
 const current=useRef(commands);current.current=commands;
 useEffect(()=>{
  // Use the completed pointer interaction, not the focus at release: sliders
  // capture the pointer and menus can restore focus after they have closed.
  let pendingPointer:number|null=null, pointerPlayback=false;
  const pointerDown=(event:PointerEvent)=>{
   pointerPlayback=false;
   pendingPointer=event.isPrimary&&event.button===0&&inStudioScope(scope,event)?event.pointerId:null;
  };
  const pointerEnd=(event:PointerEvent)=>{
   if(event.pointerId!==pendingPointer)return;
   pendingPointer=null;
   pointerPlayback=event.type==='pointerup'&&inStudioScope(scope,event);
  };
  const playbackKey=(event:KeyboardEvent,capture=false)=>{
   const mouseSpace=pointerPlayback&&!event.shiftKey,handlers=current.current;
   if((capture&&!mouseSpace)||event.defaultPrevented||event.isComposing||handlers.locked||event.altKey||event.ctrlKey||event.metaKey||!inStudioScope(scope,event))return;
   const target=event.target instanceof Element?event.target:null,root=scope?.root.current??document;
   const trigger=target?.closest(popupTrigger);
   const expanded=trigger?.getAttribute('aria-expanded');
   // Closed triggers handle Space themselves on keydown. Claim it before that
   // handler only after a mouse operation. Other controls get first refusal.
   if(capture!==(mouseSpace&&expanded==='false')||expanded==='true')return;
   if(target?.closest(`dialog,${keyboardOverlay},[aria-modal="true"],${localSpaceControl}`)||root.querySelector(openKeyboardOverlay))return;
   if(target?.closest(popover)&&!(mouseSpace&&target.closest(slider)))return;
   const neutral=!target||target===target.ownerDocument.body;
   if(target?.closest('[data-studio-value-draft="editing"]')||neutral&&scope?.root.current?.querySelector('[data-studio-value-draft="editing"]'))return;
   const playbackSurface=target?.closest('[data-timeline-position],[data-timeline-playback]');
   if(!mouseSpace&&!playbackSurface&&target?.closest(spaceControl))return;
   event.preventDefault();if(!event.repeat)handlers.toggle();
  };
  const captureKey=(event:KeyboardEvent)=>{
   if(event.key==='Tab'){pendingPointer=null;pointerPlayback=false;}
   if(event.code==='Space'){playbackKey(event,true);return;}
   if(!inStudioScope(scope,event))return;
   const handlers=current.current,target=event.target instanceof Element?event.target:null;
   if(event.defaultPrevented||event.isComposing||handlers.locked||!handlers.zoom||event.altKey||!target?.closest('.studio-timeline-panel:not([data-compact-playback])'))return;
   if(target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="combobox"],[role="menu"],[role="listbox"],[role="dialog"],.studio-bezier-editor'))return;
   if(timelineOverlayOpen(scope?.root.current??document))return;
   if(target.closest('[role="slider"]')&&!target.closest('[data-timeline-position]'))return;
   const key=event.key.toLowerCase(),command=event.ctrlKey||event.metaKey;
   const action=key==='+'||key==='='?'in':key==='-'?'out':!command&&(key==='\\'||event.shiftKey&&key==='z')?'fit':null;
   if(action){event.preventDefault();handlers.zoom(action);}
  };
  const key=(event:KeyboardEvent)=>{
   if(event.code==='Space'){playbackKey(event);return;}
   if(!inStudioScope(scope,event))return;
   const handlers=current.current;
   if(event.defaultPrevented||event.isComposing||handlers.locked||event.altKey)return;
   const target=event.target instanceof Element?event.target:null;
   if(target?.closest('[role="menu"],[role="listbox"],[role="dialog"]')||timelineOverlayOpen(scope?.root.current??document))return;
   const command=event.metaKey||event.ctrlKey,name=event.key.toLowerCase();
   if((scope?.root.current??document).querySelector('[data-pro-workflow]')&&!target?.closest('input,textarea,[contenteditable]:not([contenteditable="false"])')&&(command||name==='m'||event.key==='Delete'||event.key==='Backspace')){if(command&&(name==='z'||name==='y'))event.preventDefault();return;}
   const field=target?.closest('[data-studio-value-draft]'),neutral=!target||target===target.ownerDocument.body;
   const draft=field?.getAttribute('data-studio-value-draft')==='editing'||neutral&&scope?.root.current?.querySelector('[data-studio-value-draft="editing"]');
   // Losing focus during a draft/save must not turn typing or gesture keys into
   // playback, marker creation or project history commands.
   if(neutral&&draft){if(command&&(name==='z'||name==='y'))event.preventDefault();return;}
   // History belongs to the project once a value is committed. Text drafts keep
   // native undo; sliders/selects must not share the blanket input exclusion.
   if(command&&(name==='z'||name==='y')){
    const textEntry=target?.closest('input,textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"]');
    const nativeText=textEntry&&(!(textEntry instanceof HTMLInputElement)||!['button','checkbox','color','file','hidden','image','radio','range','reset','submit'].includes(textEntry.type));
    if(draft){if(!nativeText)event.preventDefault();return;}
    if(nativeText&&!field)return;
    // Suppress browser undo even when project history is empty, so a previous
    // committed input cannot come back as a new draft on the next blur.
    event.preventDefault();
    const action=name==='z'?(event.shiftKey?handlers.redo:handlers.undo):handlers.redo;
    action?.();return;
   }
   if(target?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="menu"],[role="listbox"],[role="dialog"]'))return;
   if(target?.closest('[role="slider"]')&&!target.closest('[data-timeline-position]'))return;
   if(command){
    if(!event.shiftKey&&target?.closest('.studio-timeline-panel,[data-keyframe-interaction]')){const clipboard=name==='c'?handlers.copy:name==='x'?handlers.cut:name==='v'?handlers.paste:undefined;if(clipboard){event.preventDefault();if(!event.repeat)clipboard();return;}}
    return;
   }
   if(event.key.toLowerCase()==='m'&&!event.shiftKey&&handlers.addMarker){event.preventDefault();if(!event.repeat)handlers.addMarker();return;}
   if((event.key==='Delete'||event.key==='Backspace')&&!event.repeat&&handlers.remove){event.preventDefault();handlers.remove();return;}
   if((event.key==='ArrowLeft'||event.key==='ArrowRight')&&target?.closest('.studio-timeline-panel')){event.preventDefault();handlers.step(event.key==='ArrowLeft'?-1:1);}
  };
  window.addEventListener('pointerdown',pointerDown,true);
  window.addEventListener('pointerup',pointerEnd,true);
  window.addEventListener('pointercancel',pointerEnd,true);
  window.addEventListener('keydown',captureKey,true);
  window.addEventListener('keydown',key);
  return()=>{
   window.removeEventListener('pointerdown',pointerDown,true);
   window.removeEventListener('pointerup',pointerEnd,true);
   window.removeEventListener('pointercancel',pointerEnd,true);
   window.removeEventListener('keydown',captureKey,true);
   window.removeEventListener('keydown',key);
  };
 },[]);
}
