import { useRef, useState, useSyncExternalStore } from 'react';
import { ClipboardCopy, House, Upload } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { getLocale, subscribeLocale } from '@motionharness/core/i18n';
import type { createStudioTransport } from '@motionharness/studio';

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
export function ProjectHomeActions({request,prepare,preparePublish,navigate}:{
  request:ReturnType<typeof createStudioTransport>['request'];prepare():Promise<void>;preparePublish():Promise<void>;navigate(url:string):void;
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
  if(!home||isDemo())return null;
  const go = (url:string) => run(async()=>{await prepare();navigate(url);});
  return <>
    <Button data-telemetry-id="project.studio-home" variant="ghost" size="sm" disabled={busy} onClick={()=>void go(home)}><House size={15}/>{en?'Studio home':'Studio 首页'}</Button>
    {hubEnabled()&&<Button data-telemetry-id="project.publish-template" variant="ghost" size="sm" disabled={busy} onClick={()=>void run(async()=>{
      await preparePublish();
      const {homeUrl}=await request<{homeUrl:string}>('studio/publish/create',{});
      const url=new URL(homeUrl,location.href);
      if(url.origin!==location.origin||url.pathname!==new URL(home).pathname)throw new Error(en?'Invalid publishing workspace address.':'投稿工作台地址无效。');
      navigate(url.href);
    })}><Upload size={15}/>{en?'Publish template…':'投稿模板…'}</Button>}
    {created&&<Button data-telemetry-id="project.copy-template-agent-instructions" variant="outline" size="sm" disabled={busy} onClick={()=>void run(async()=>{
      await navigator.clipboard.writeText(created);setMessage(en?'Copied the new project path and Agent instructions.':'已复制新工程路径和 Agent 指令。');
    })}><ClipboardCopy size={15}/>{en?'Copy for Agent':'复制给 Agent'}</Button>}
    {message&&<span className="studio-product-notice" role="status">{message}</span>}
  </>;
}
