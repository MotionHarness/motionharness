import { timelineOverlayOpen } from "./useTimelineNavigation.js";
import {useEffect,useRef} from "react";
import {useStudioScope,inStudioScope} from './scope.js';
import {isNativeHistory, matchingShortcut, studioShortcutAction, studioShortcutKey, timelineStepShortcut, timelineZoomShortcut, useStudioShortcutBindings} from './shortcut-bindings.js';
export interface StudioShortcuts {locked:boolean;copy?():void;cut?():void;paste?():void;addMarker?():void;undo?():void;redo?():void;draftUndo?():void;draftRedo?():void;hasMarkerDraft?():boolean;remove?():void;toggle():void;step(direction:-1|1):void;zoom?(direction:'in'|'out'|'fit'):void}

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
const contentEditable='[contenteditable]:not([contenteditable="false"])';
const textInput=`input,textarea,${contentEditable}`;
const fieldControl=`${textInput},select,[role="textbox"],[role="combobox"]`;
const localPlaybackControl=`input:not([type="range"]),textarea,select,${contentEditable},[role="textbox"],[role="searchbox"],[role="combobox"]:not(button),[role="spinbutton"],[role="checkbox"],[role="radio"],[role="switch"],a,summary`;
const nonTimelineSlider=(target:Element|null)=>target?.closest('[role="slider"]')&&!target.closest('[data-timeline-position]');

/** Local editors and overlays get first refusal. Never hijack text undo or IME. */
export function useStudioShortcuts(commands:StudioShortcuts){
 const scope=useStudioScope();
 const bindings=useStudioShortcutBindings();
 const current=useRef({commands,bindings});current.current={commands,bindings};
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
  const keyContext=(event:KeyboardEvent)=>{
   const {commands:handlers,bindings}=current.current;
   if(event.defaultPrevented||handlers.locked||!inStudioScope(scope,event))return;
   const chord=studioShortcutKey(event);
   if(!chord)return;
   return {chord,handlers,bindings,target:event.target instanceof Element?event.target:null,root:scope?.root.current??document};
  };
  const playbackKey=(event:KeyboardEvent,{chord,handlers,target,root}:NonNullable<ReturnType<typeof keyContext>>,capture=false)=>{
   const space=chord==='Space'||chord==='Shift+Space',mouseSpace=chord==='Space'&&pointerPlayback;
   if(capture&&!mouseSpace)return;
   const trigger=target?.closest(popupTrigger);
   const expanded=trigger?.getAttribute('aria-expanded');
   // Closed triggers handle Space themselves on keydown. Claim it before that
   // handler only after a mouse operation. Other controls get first refusal.
   if(capture!==(mouseSpace&&expanded==='false')||expanded==='true')return;
   if(target?.closest(`dialog,${keyboardOverlay},[aria-modal="true"],${localPlaybackControl}`)||root.querySelector(openKeyboardOverlay))return;
   if(target?.closest(popover)&&!(mouseSpace&&target.closest(slider)))return;
   const neutral=!target||target===target.ownerDocument.body;
   if(target?.closest('[data-studio-value-draft="editing"]')||neutral&&scope?.root.current?.querySelector('[data-studio-value-draft="editing"]'))return;
   if(root.querySelector('[data-studio-sketch-active]'))return;
   const playbackSurface=target?.closest('[data-timeline-position],[data-timeline-playback]');
   if(space&&!mouseSpace&&!playbackSurface&&target?.closest(spaceControl))return;
   event.preventDefault();if(!event.repeat)handlers.toggle();
  };
  const captureKey=(event:KeyboardEvent)=>{
   if(event.key==='Tab'){pendingPointer=null;pointerPlayback=false;}
   const context=keyContext(event);
   if(!context)return;
   const {chord,handlers,bindings,target,root}=context;
   if(chord==='Space'&&matchingShortcut(chord,'playback',bindings)){playbackKey(event,context,true);return;}
   if(!handlers.zoom)return;
   const zoom=timelineZoomShortcut(chord,bindings);
   if(!zoom||!target?.closest('.studio-timeline-panel:not([data-compact-playback])'))return;
   if(target.closest(`${fieldControl},${keyboardOverlay},.studio-bezier-editor`)||nonTimelineSlider(target)||timelineOverlayOpen(root))return;
   event.preventDefault();handlers.zoom(zoom);
  };
  const key=(event:KeyboardEvent)=>{
   const context=keyContext(event);
   if(!context)return;
   const {chord,handlers,bindings,target,root}=context;
   const action=studioShortcutAction(chord,bindings), nativeHistory=isNativeHistory(chord);
   if(action==='playback'){playbackKey(event,context);return;}
   if(!action&&!nativeHistory)return;
   if(target?.closest(keyboardOverlay)||timelineOverlayOpen(root))return;
   const history=action==='undo'||action==='redo', clipboard=action==='copyKeys'||action==='cutKeys'||action==='pasteKeys';
   if((history||nativeHistory||clipboard||action==='pointMarker'||action==='removeSelection')&&root.querySelector('[data-pro-workflow]')&&!target?.closest(textInput)){
    if(history||nativeHistory){
     event.preventDefault();
     if(history&&(handlers.hasMarkerDraft?.()||root.querySelector('[data-studio-sketch-active],[data-marker-note-area]'))){
      if(action==='undo')handlers.draftUndo?.();else handlers.draftRedo?.();
     }
    }
    return;
   }
   const field=target?.closest('[data-studio-value-draft]'),neutral=!target||target===target.ownerDocument.body;
   const draft=field?.getAttribute('data-studio-value-draft')==='editing'||neutral&&scope?.root.current?.querySelector('[data-studio-value-draft="editing"]');
   // Losing focus during a draft/save must not turn typing or gesture keys into
   // playback, marker creation or project history commands.
   if(neutral&&draft){if(nativeHistory)event.preventDefault();return;}
   // History belongs to the project once a value is committed.
   // Tier 1: Active text entry keeps browser native text undo/redo.
   // Tier 2: Active marker / sketch drafting owns local undo/redo and never leaks to project history.
   // Tier 3: Otherwise route to global project undo/redo.
   if(nativeHistory||history){
    const textEntry=target?.closest(`${textInput},[role="textbox"]`);
    const nativeText=textEntry&&(!(textEntry instanceof HTMLInputElement)||!['button','checkbox','color','file','hidden','image','radio','range','reset','submit'].includes(textEntry.type));
    if(draft){if(nativeHistory&&!nativeText)event.preventDefault();return;}
    if(nativeText&&(!field||!nativeHistory))return;
    const markerDraftActive=Boolean(handlers.hasMarkerDraft?.()||root.querySelector('[data-studio-sketch-active],[data-marker-note-area],[data-studio-draft="true"],.studio-agent-pair[data-state="open"],.studio-agent-pair[data-pointing]'));
    if(markerDraftActive){
     event.preventDefault();
     if(history){if(action==='undo')handlers.draftUndo?.();else handlers.draftRedo?.();}
     return;
    }
    // Suppress browser undo even when project history is empty, so a previous
    // committed input cannot come back as a new draft on the next blur.
    event.preventDefault();
    if(history)handlers[action]?.();
    return;
   }
   if(target?.closest(fieldControl)||nonTimelineSlider(target))return;
   const invoke=action==='pointMarker'?handlers.addMarker:action==='removeSelection'?handlers.remove
    :clipboard&&target?.closest('.studio-timeline-panel,[data-keyframe-interaction]')
      ?action==='copyKeys'?handlers.copy:action==='cutKeys'?handlers.cut:handlers.paste:undefined;
   if(invoke){event.preventDefault();if(!event.repeat)invoke();return;}
   const direction=timelineStepShortcut(chord,bindings);
   if(direction&&target?.closest('.studio-timeline-panel')){event.preventDefault();handlers.step(direction);}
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
