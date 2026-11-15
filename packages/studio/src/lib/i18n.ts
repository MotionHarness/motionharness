import {createContext,createElement,useContext,useSyncExternalStore,type ReactNode} from 'react';
import {getLocale,setLocale,subscribeLocale,localizeMessage,type Locale} from '@motionharness/core/i18n';
const Context=createContext<{locale:Locale;setLocale(locale:Locale):void}|null>(null);
export function StudioI18nProvider({locale,onLocaleChange,children}:{locale:Locale;onLocaleChange?(locale:Locale):void;children:ReactNode}){
 return createElement(Context.Provider,{value:{locale,setLocale:value=>onLocaleChange?.(value)}},children);
}
/** Subscribe chrome only; authored names and content are never rewritten. */
export function useStudioI18n(){
 const context=useContext(Context),globalLocale=useSyncExternalStore(subscribeLocale,getLocale,getLocale),locale=context?.locale??globalLocale;
 return {locale,setLocale:context?.setLocale??setLocale,text:(source:string,values:readonly (string|number)[]=[])=>localizeMessage(source,locale).replace(/\{(\d+)\}/g,(token,index:string)=>values[Number(index)]===undefined?token:String(values[Number(index)]))};
}
