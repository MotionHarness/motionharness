import{validateCommunityConfig}from'./community-config.js';
import type{CommunityConfig}from'./community-config.js';

/**
 * Remote community config loading for the Studio community dialog. The service
 * URL is a host runtime setting injected at build time (see
 * packages/builder/src/composition.ts); it is never stored in project data.
 * See docs/COMMUNITY_REMOTE_CONFIG_PLAN.md §5.
 */
declare const __MH_COMMUNITY_CONFIG_URL__:string|undefined;
export const DEFAULT_COMMUNITY_CONFIG_URL='https://api.motionharness.top/community/config.json';
export const COMMUNITY_FETCH_TIMEOUT_MS=5000;

export function communityConfigUrl():string{
 return typeof __MH_COMMUNITY_CONFIG_URL__!=='undefined'&&__MH_COMMUNITY_CONFIG_URL__?__MH_COMMUNITY_CONFIG_URL__:DEFAULT_COMMUNITY_CONFIG_URL;
}
/** Cache is keyed by service origin+path and schema so a changed endpoint never reads stale entries. */
function cacheKey(url:string):string{
 return `mh.studio.community.v1:${url}`;
}
export function readCommunityCache(url:string):CommunityConfig|null{
 try{
  const raw=localStorage.getItem(cacheKey(url));
  if(raw===null)return null;
  const result=validateCommunityConfig(JSON.parse(raw));
  return result.ok?result.config:null;
 }catch{
  return null;
 }
}
export function writeCommunityCache(url:string,config:CommunityConfig):void{
 try{localStorage.setItem(cacheKey(url),JSON.stringify(config));}catch{/* storage unavailable: keep serving from memory */}
}
export type CommunityFetchResult={ok:true;config:CommunityConfig}|{ok:false;error:'network'|'invalid'|'timeout'};
/** Fetch and validate the remote config. Only a complete valid config succeeds. */
export async function fetchCommunityConfig(url:string,options?:{timeoutMs?:number;signal?:AbortSignal;fetchImpl?:typeof fetch}):Promise<CommunityFetchResult>{
 const fetcher=options?.fetchImpl??fetch;
 const timeoutMs=options?.timeoutMs??COMMUNITY_FETCH_TIMEOUT_MS;
 const controller=new AbortController();
 const outer=options?.signal;
 const onOuterAbort=()=>controller.abort();
 if(outer){if(outer.aborted)controller.abort();else outer.addEventListener('abort',onOuterAbort,{once:true});}
 const timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const response=await fetcher(url,{signal:controller.signal,cache:'no-cache',credentials:'omit'});
  if(!response.ok)return{ok:false,error:'network'};
  let body:unknown;
  try{body=await response.json();}catch{return{ok:false,error:'invalid'};}
  const result=validateCommunityConfig(body);
  return result.ok?{ok:true,config:result.config}:{ok:false,error:'invalid'};
 }catch{
  return{ok:false,error:controller.signal.aborted&&!outer?.aborted?'timeout':'network'};
 }finally{
  clearTimeout(timer);
  if(outer)outer.removeEventListener('abort',onOuterAbort);
 }
}
