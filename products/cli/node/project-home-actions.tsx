import { useRef, useState, useSyncExternalStore } from 'react';
import { ClipboardCopy, History } from 'lucide-react';
import { getLocale, subscribeLocale } from '@motionharness/core/i18n';
import type { StudioRequest } from '@motionharness/studio';
import { useProjectMenuItem } from '@motionharness/studio/local';

export function localHome(page?:'community'|'publish'|'tutorial') {
  const value=document.querySelector<HTMLMetaElement>('meta[name="mh-studio-home"]')?.content;
  if(!value)return undefined;
  const url = new URL(value,location.href);
  if(url.origin!==location.origin || !/^\/home\/[\w-]+\/$/.test(url.pathname))return undefined;
  if(page==='tutorial')url.searchParams.set('tutorial','1');
  else if(page)url.searchParams.set('tab',page);
  return url.href;
}
export function hubEnabled() {return document.querySelector<HTMLMetaElement>('meta[name="mh-hub"]')?.content==='enabled';}
export function isDemo() {return Boolean(document.querySelector('meta[name="mh-studio-tutorial"][content="demo"]'));}
export function createProjectPublisher(request: StudioRequest, navigate: (url: string) => void) {
  const home = localHome();
  if (!home || !hubEnabled() || isDemo()) return undefined;
  let pending = false;
  return async (prepare: () => Promise<void>) => {
    if (pending) return;
    pending = true;
    try {
      await prepare();
      const { homeUrl } = await request<{ homeUrl: string }>('studio/publish/create', {});
      const url = new URL(homeUrl, location.href);
      if (url.origin !== location.origin || url.username || url.password || url.pathname !== new URL(home).pathname)
        throw new Error(getLocale() === 'en' ? 'Invalid publishing workspace address.' : '投稿工作台地址无效。');
      navigate(url.href);
    } finally {
      pending = false;
    }
  };
}

export function createCloudReviewer(request: StudioRequest, navigate: (url: string) => void) {
  const home = localHome();
  if (!home || !hubEnabled() || isDemo()) return undefined;
  let pending = false;
  return async (prepare: () => Promise<void>) => {
    if (pending) return;
    pending = true;
    try {
      await prepare();
      const { homeUrl } = await request<{ homeUrl: string }>('studio/cloud/create', {});
      const url = new URL(homeUrl, location.href);
      if (url.origin !== location.origin || url.username || url.password || url.pathname !== new URL(home).pathname)
        throw new Error(getLocale() === 'en' ? 'Invalid cloud review workspace address.' : '云端审阅工作区地址无效。');
      navigate(url.href);
    } finally {
      pending = false;
    }
  };
}

export function ProjectHomeActions({prepare,navigate}:{
  prepare():Promise<void>;navigate(url:string):void;
}) {
  const en=useSyncExternalStore(subscribeLocale,getLocale,getLocale)==='en';
  const home=localHome();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const pending=useRef(false);
  const [created,setCreated]=useState(()=>{
    try {
      const raw=sessionStorage.getItem('mh-studio-template-created');
      const value=raw ? JSON.parse(raw) : null;
      if(value?.path===location.pathname && typeof value.instructions==='string')return value.instructions as string;
    } catch {/* Optional tab state. */}
    return '';
  });
  const run=async(work:()=>Promise<void> | void)=>{
    if(pending.current)return;
    pending.current=true;setBusy(true);setMessage('');
    try{await work();}catch(error){setMessage(error instanceof Error?error.message:String(error));}
    finally{pending.current=false;setBusy(false);}
  };
  const available=Boolean(home)&&!isDemo();
  useProjectMenuItem('project.studio-home',available&&home?{
    label:en?'Recent projects':'最近工程',badge:en?'Home':'产品首页',icon:History,section:'navigation',disabled:busy,
    select:()=>void run(async()=>{await prepare();navigate(home);}),
  }:undefined);
  useProjectMenuItem('project.copy-template-agent-instructions',available&&created?{
    label:en?'Copy for Agent':'复制给 Agent',icon:ClipboardCopy,section:'project',disabled:busy,
    select:()=>void run(async()=>{
      await navigator.clipboard.writeText(created);setMessage(en?'Copied the new project path and Agent instructions.':'已复制新工程路径和 Agent 指令。');
    }),
  }:undefined);
  return message ? <span className="studio-product-notice" role="status">{message}</span> : null;
}
