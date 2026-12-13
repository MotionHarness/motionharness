import { useRef, useState, useSyncExternalStore } from 'react';
import { ClipboardCopy, History } from 'lucide-react';
import { getLocale, localizeMessage, subscribeLocale } from '@motionharness/core/i18n';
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
export function hubTemplatesUrl() {
  const raw = document.querySelector<HTMLMetaElement>('meta[name="mh-hub-site"]')?.content?.trim();
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    const loopback = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    if ((parsed.protocol !== 'https:' && !loopback) || parsed.username || parsed.password) return undefined;
    return new URL('/templates/', parsed.origin).href;
  } catch {
    return undefined;
  }
}
export function isDemo() {return Boolean(document.querySelector('meta[name="mh-studio-tutorial"][content="demo"]'));}
const placeholderStyle = `
:root{color-scheme:light dark;--bg:light-dark(#f3f3f2,#121315);--card:light-dark(#fff,#1d1e21);--ink:light-dark(#24262a,#e8e8e6);
 --muted:light-dark(#555a61,#a5a6aa);--line:light-dark(rgb(30 34 40 / .13),rgba(255,255,255,.075));--orange:light-dark(#e8621d,#ff6a1a)}
:root[data-theme="dark"]{color-scheme:dark}:root[data-theme="light"]{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;color:var(--ink);
 background:radial-gradient(ellipse 68% 46% at 50% 0%,light-dark(rgba(237,90,26,.07),rgba(255,106,26,.09)),transparent 72%) var(--bg);
 font:13px/1.6 "PingFang SC",-apple-system,BlinkMacSystemFont,"Helvetica Neue","Segoe UI","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
main{display:grid;gap:18px;width:min(360px,100%);padding:26px 28px 24px;border:1px solid var(--line);border-radius:12px;background:var(--card);
 box-shadow:light-dark(0 18px 48px rgba(20,20,25,.1),0 28px 80px rgba(0,0,0,.46));animation:in .4s cubic-bezier(.2,.8,.2,1) both}
header{display:flex;align-items:center;gap:10px;font-weight:600;font-size:14px;letter-spacing:-.01em}
svg{width:34px;height:21px;flex:none}
p{margin:0;color:var(--muted)}
.sweep{position:relative;height:2px;border-radius:1px;overflow:hidden;background:var(--line)}
.sweep::after{content:"";position:absolute;inset:0 auto 0 0;width:38%;border-radius:1px;
 background:linear-gradient(90deg,transparent,var(--orange),transparent);animation:sweep 1.4s cubic-bezier(.45,0,.55,1) infinite}
@keyframes sweep{from{transform:translateX(-100%)}to{transform:translateX(265%)}}
@keyframes in{from{opacity:0;transform:translateY(6px)}}
@media (prefers-reduced-motion:reduce){main{animation:none}.sweep::after{animation:none;width:100%;opacity:.6}}`;
const placeholderMark = '<svg viewBox="0 0 292 180" aria-hidden="true"><g transform="translate(-125 -166)" fill="currentColor">'
  + '<path d="M189.2 305.8 226.3 213.2C230.6 202.6 225.4 190.6 214.9 186.4 204.3 182.1 192.3 187.3 188.1 197.8L151 290.4C146.7 301 151.9 313 162.4 317.2 173 321.5 185 316.3 189.2 305.8Z"/>'
  + '<path opacity=".62" d="M244.1 306.4 273.2 224.6C276.8 214.5 271.5 203.3 261.3 199.7 251.2 196.1 240 201.4 236.4 211.6L207.3 293.4C203.7 303.5 209 314.7 219.2 318.3 229.3 321.9 240.5 316.6 244.1 306.4Z"/>'
  + '<path opacity=".32" d="M294.8 306 327.7 233.4C332.2 223.5 327.8 211.8 317.9 207.4 308 202.9 296.3 207.3 291.9 217.2L259 289.8C254.5 299.7 258.9 311.4 268.8 315.8 278.7 320.3 290.4 315.9 294.8 306Z"/>'
  + '<circle cx="365.8" cy="214.5" r="27.5" fill="#ff6a1a"/></g></svg>';
function paintWorkspacePlaceholder(target: Document, label: string) {
  const theme = document.querySelector('[data-studio-theme]')?.getAttribute('data-studio-theme');
  target.title = label;
  target.documentElement.lang = getLocale() === 'en' ? 'en' : 'zh-CN';
  if (theme === 'dark' || theme === 'light') target.documentElement.dataset.theme = theme;
  const style = target.createElement('style');
  style.textContent = placeholderStyle;
  target.head.append(style);
  const main = target.createElement('main'), header = target.createElement('header'), text = target.createElement('p'), sweep = target.createElement('div');
  main.setAttribute('aria-busy', 'true');
  header.innerHTML = placeholderMark;
  header.append('MotionHarness');
  text.textContent = label; text.setAttribute('role', 'status');
  sweep.className = 'sweep'; sweep.setAttribute('aria-hidden', 'true');
  main.append(header, text, sweep);
  target.body.replaceChildren(main);
}

function reserveWorkspaceTab(label: string) {
  try {
    const popup = window.open('about:blank', '_blank');
    if (popup && !popup.closed) {
      try { paintWorkspacePlaceholder(popup.document, label); } catch {}
      return popup;
    }
  } catch {}
  return null;
}

function createHomeWorkspaceLauncher(
  request: StudioRequest,
  navigate: (url: string) => void,
  endpoint: 'studio/publish/create' | 'studio/cloud/create',
  invalidMessage: [string, string],
  loadingLabel: [string, string],
) {
  const home = localHome();
  if (!home || !hubEnabled() || isDemo()) return undefined;
  let pending = false;
  return async (prepare: () => Promise<void>) => {
    if (pending) return;
    pending = true;
    const en = getLocale() === 'en';
    const popup = reserveWorkspaceTab(en ? loadingLabel[1] : loadingLabel[0]);
    try {
      await prepare();
      const { homeUrl } = await request<{ homeUrl: string }>(endpoint, {});
      const url = new URL(homeUrl, location.href);
      if (url.origin !== location.origin || url.username || url.password || url.pathname !== new URL(home).pathname)
        throw new Error(en ? invalidMessage[1] : invalidMessage[0]);
      if (popup && !popup.closed) {
        try { popup.opener = null; } catch {}
        popup.location.replace(url.href);
        popup.focus();
      } else {
        navigate(url.href);
      }
    } catch (error) {
      if (popup && !popup.closed) popup.close();
      throw error;
    } finally {
      pending = false;
    }
  };
}

export function createProjectPublisher(request: StudioRequest, navigate: (url: string) => void) {
  return createHomeWorkspaceLauncher(
    request,
    navigate,
    'studio/publish/create',
    ['投稿工作台地址无效。', 'Invalid publishing workspace address.'],
    ['正在打开投稿页面…', 'Opening submission workspace…'],
  );
}

export function createCloudReviewer(request: StudioRequest, navigate: (url: string) => void) {
  return createHomeWorkspaceLauncher(
    request,
    navigate,
    'studio/cloud/create',
    ['云端审阅工作区地址无效。', 'Invalid cloud review workspace address.'],
    ['正在打开云端审阅…', 'Opening cloud review…'],
  );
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
    } catch {}
    return '';
  });
  const run=async(work:()=>Promise<void> | void)=>{
    if(pending.current)return;
    pending.current=true;setBusy(true);setMessage('');
    try{await work();}catch(error){setMessage(localizeMessage(error instanceof Error?error.message:String(error)));}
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
