import {createContext,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useState,type HTMLAttributes,type ReactNode} from 'react';
import {UiProvider} from '@motionharness/ui/provider';
import {useStudioI18n} from './i18n.js';
import {useStudioScope} from '../studio/scope.js';

export type StudioTheme='dark'|'light';
export const studioThemeKey='mh.studio.theme';
export const defaultStudioTheme:StudioTheme='dark';
type ChangeTheme=(theme:StudioTheme)=>void|Promise<void>;
const ThemeContext=createContext<{theme:StudioTheme;setTheme:ChangeTheme}>({theme:defaultStudioTheme,setTheme:()=>{}});
export function useStudioTheme(){return useContext(ThemeContext);}
function chromeAttributes(theme:StudioTheme){
 return {'data-studio-chrome':'','data-studio-theme':theme,'data-mh-ui':'','data-mh-ui-theme':theme} as const;
}
export function StudioThemeProvider({children,initialTheme,theme:controlled,onThemeChange,persist=true}:{
 children:ReactNode;initialTheme?:StudioTheme;theme?:StudioTheme;onThemeChange?:ChangeTheme;persist?:boolean;
}){
 const {text}=useStudioI18n();
 const root=useStudioScope()?.root;
 const [local,setLocal]=useState<StudioTheme>(()=>{
  if(initialTheme)return initialTheme;
  if(controlled===undefined&&persist)try{return localStorage.getItem(studioThemeKey)==='light'?'light':defaultStudioTheme;}catch{/* Storage is optional. */}
  return defaultStudioTheme;
 });
 const theme=controlled??local;
 const setTheme=useCallback<ChangeTheme>(next=>{
  if(controlled===undefined){
   setLocal(next);
   if(persist)try{localStorage.setItem(studioThemeKey,next);}catch{/* The in-memory choice still applies. */}
  }
  return onThemeChange?.(next);
 },[controlled,persist,onThemeChange]);
 const value=useMemo(()=>({theme,setTheme}),[theme,setTheme]);
 const [portal,setPortal]=useState<HTMLDivElement|null>(null);
 useEffect(()=>{
  const parent=root?.current??document.body;
  const node=parent.ownerDocument.createElement('div');node.dataset.studioPortal='';
  parent.append(node);setPortal(node);return()=>node.remove();
 },[root]);
 // Recolour the existing portal so open dialogs retain their focus and contents.
 useLayoutEffect(()=>{
  if(portal)for(const [key,value] of Object.entries(chromeAttributes(theme)))portal.setAttribute(key,value);
 },[portal,theme]);
 return <ThemeContext.Provider value={value}><UiProvider theme={theme} labels={{close:text('关闭')}} portalContainer={portal}>{children}</UiProvider></ThemeContext.Provider>;
}
/** Attach chrome only to UI surfaces, never around the authored composition. */
export function StudioChrome({children,...props}:HTMLAttributes<HTMLDivElement>){
 return <div {...props} {...chromeAttributes(useStudioTheme().theme)}>{children}</div>;
}
export function useStudioChromeAttributes(){return chromeAttributes(useStudioTheme().theme);}
