// @vitest-environment jsdom
import { act,cleanup,fireEvent,render,screen,waitFor } from "@testing-library/react";
import { afterEach,expect,it,vi } from "vitest";
import { StudioThemeProvider } from '@motionharness/studio/local';
import { CommunityDialog } from '../node/community-invite/CommunityDialog.js';
const DEFAULT_COMMUNITY_CONFIG_URL = 'https://community.example.com/community/config.json';
const DEFAULT_COMMUNITY_WEBSITE_URL = 'https://community.example.com/home/';
const WEBSITE_LINK_NAME = '前往官网查看入群方式';
const HASH_A="a".repeat(64),HASH_B="b".repeat(64),HASH_C="c".repeat(64);
const config=(wechatQr:unknown,qqQr:unknown)=>({schemaVersion:1,wechat:{contactId:"RemoteWechat",qr:wechatQr},qq:{groupNumber:"555000111",qr:qqQr}});
const qr=(hash:string,expiresAt:string|null=null)=>({imagePath:`images/${hash}.png`,expiresAt});
const ok=(body:unknown)=>({ok:true,json:async()=>body});
afterEach(()=>{cleanup();localStorage.clear();vi.unstubAllGlobals();});
const open=(close=vi.fn())=>render(<CommunityDialog open={true} close={close} configUrl={DEFAULT_COMMUNITY_CONFIG_URL} websiteUrl={DEFAULT_COMMUNITY_WEBSITE_URL}/>,{wrapper:StudioThemeProvider});
it('does not contact a service, expose contacts, or link to a hardcoded website without configured endpoints',()=>{
 const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 render(<CommunityDialog open={true} close={vi.fn()}/>,{wrapper:StudioThemeProvider});
 expect(fetcher).not.toHaveBeenCalled();
 expect(screen.getByText('暂时无法获取入群信息。')).toBeTruthy();
 expect(screen.queryByRole('link',{name:WEBSITE_LINK_NAME})).toBeNull();
 expect(screen.queryByRole('button',{name:'重试'})).toBeNull();
 expect(screen.queryByRole('button',{name:'复制微信号'})).toBeNull();
});
it("shows the remote config with resolved image URLs after a successful fetch",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>ok(config(qr(HASH_A),qr(HASH_B)))));
 open();
 const wechat=await screen.findByAltText("MotionHarness 微信内测群二维码")as HTMLImageElement;
 expect(wechat.src).toBe(`https://community.example.com/community/images/${HASH_A}.png`);
 expect((screen.getByAltText("MotionHarness QQ 内测群二维码")as HTMLImageElement).src).toBe(`https://community.example.com/community/images/${HASH_B}.png`);
 expect(screen.getByText("RemoteWechat")).toBeTruthy();expect(screen.getByText("555000111")).toBeTruthy();
 expect(localStorage.getItem(`mh.studio.community.v1:${DEFAULT_COMMUNITY_CONFIG_URL}`)).not.toBe(null);
});
it("offers to add the WeChat assistant when the remote QR is a contact",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>ok(config({...qr(HASH_A),kind:'contact'},null))));
 open();
 const image=await screen.findByAltText('MotionHarness 微信小助手二维码');
 fireEvent.load(image);
 expect(screen.getByRole('heading',{name:'微信小助手'})).toBeTruthy();
 expect(screen.getByText('扫码添加小助手，获取入群邀请')).toBeTruthy();
 expect(screen.getByRole('link',{name:'查看微信小助手二维码原图'}).getAttribute('href')).toBe(image.getAttribute('src'));
 expect(screen.getByRole('button',{name:'复制二维码图片'}).hasAttribute('disabled')).toBe(false);
 expect(screen.queryByText(/有效期至/)).toBeNull();
});
it('offers the official site and recovers on retry when fetching fails without cache',async()=>{
 const fetcher=vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(ok(config(qr(HASH_A),qr(HASH_B))));
 vi.stubGlobal('fetch',fetcher);
 open();
 expect(screen.getByText('正在加载入群信息…')).toBeTruthy();
 expect(screen.queryByRole('link',{name:WEBSITE_LINK_NAME})).toBeNull();
 expect(await screen.findByText('暂时无法获取入群信息。')).toBeTruthy();
 expect(screen.getByRole('link',{name:WEBSITE_LINK_NAME}).getAttribute('href')).toBe(DEFAULT_COMMUNITY_WEBSITE_URL);
 expect(screen.queryByRole('img')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'重试'}));
 expect(await screen.findByAltText('MotionHarness 微信内测群二维码')).toBeTruthy();
 expect(fetcher).toHaveBeenCalledTimes(2);
});
it('offers retry on the website without linking back to the same site',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new TypeError('offline')));
 render(<CommunityDialog open={true} close={vi.fn()} configUrl={DEFAULT_COMMUNITY_CONFIG_URL} websiteUrl={DEFAULT_COMMUNITY_WEBSITE_URL} showWebsiteLink={false}/>,{wrapper:StudioThemeProvider});
 expect(await screen.findByRole('button',{name:'重试'})).toBeTruthy();
 expect(screen.queryByRole('link',{name:WEBSITE_LINK_NAME})).toBeNull();
});
it("keeps the last valid cached config when fetching fails",async()=>{
 localStorage.setItem(`mh.studio.community.v1:${DEFAULT_COMMUNITY_CONFIG_URL}`,JSON.stringify(config(qr(HASH_A),null)));
 vi.stubGlobal("fetch",vi.fn(async()=>({ok:false,status:500,json:async()=>({})})));
 open();
 expect(await screen.findByText("未能获取最新入群信息，以下内容可能不是最新。")).toBeTruthy();
 expect((screen.getByAltText("MotionHarness 微信内测群二维码")as HTMLImageElement).src).toBe(`https://community.example.com/community/images/${HASH_A}.png`);
 expect(screen.getByText("RemoteWechat")).toBeTruthy();
});
it("ignores structurally invalid configs and invalid caches",async()=>{
 localStorage.setItem(`mh.studio.community.v1:${DEFAULT_COMMUNITY_CONFIG_URL}`,"{not json");
 vi.stubGlobal("fetch",vi.fn(async()=>ok({schemaVersion:2,wechat:{},qq:{}})));
 open();
 expect(await screen.findByText('暂时无法获取入群信息。')).toBeTruthy();
 expect(screen.getByRole('link',{name:WEBSITE_LINK_NAME})).toBeTruthy();expect(screen.queryByRole("img")).toBe(null);
});
it("hides removed and expired codes but keeps contacts",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>ok(config(null,qr(HASH_B,"2020-01-01T00:00:00+08:00")))));
 open();
 expect(await screen.findByText("群二维码暂未开放，请添加微信 RemoteWechat 邀请入群。")).toBeTruthy();
 expect(screen.getByText("QQ 群二维码已过期，请通过群号 555000111 入群。")).toBeTruthy();
 expect(screen.queryByRole("img")).toBe(null);expect(screen.getByText("555000111")).toBeTruthy();
});
it("discards a superseded response from an earlier open",async()=>{
 let first!:(value:unknown)=>void;const second=config(qr(HASH_C),null);
 const fetcher=vi.fn()
  .mockImplementationOnce(()=>new Promise(resolve=>{first=resolve;}))
  .mockImplementationOnce(async()=>ok(second));
 vi.stubGlobal("fetch",fetcher);
 const close=vi.fn();const view=open(close);
 view.rerender(<CommunityDialog open={false} close={close} configUrl={DEFAULT_COMMUNITY_CONFIG_URL}/>);
 view.rerender(<CommunityDialog open={true} close={close} configUrl={DEFAULT_COMMUNITY_CONFIG_URL}/>);
 await screen.findByAltText("MotionHarness 微信内测群二维码");
 await act(async()=>first(ok(config(qr(HASH_A),null))));
 expect((screen.getByAltText("MotionHarness 微信内测群二维码")as HTMLImageElement).src).toBe(`https://community.example.com/community/images/${HASH_C}.png`);
});
it("marks a failed image without affecting the other group and never falls back to an old code",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>ok(config(qr(HASH_A),qr(HASH_B)))));
 open();
 const wechat=await screen.findByAltText("MotionHarness 微信内测群二维码");
 fireEvent.error(wechat);
 expect(await screen.findByText("二维码图片加载失败，请添加微信 RemoteWechat 邀请入群。")).toBeTruthy();
 expect(screen.getByAltText("MotionHarness QQ 内测群二维码")).toBeTruthy();
});
it("hides the code even when React handles an early timer after the expiry moment",async()=>{
 const expiresAt=Date.UTC(2026,0,1);
 vi.useFakeTimers({now:expiresAt-400});
 const schedule=globalThis.setTimeout;
 const earlyTimer=vi.spyOn(globalThis,"setTimeout").mockImplementation((handler,delay,...args)=>
  schedule(handler,delay===400?399:delay,...args));
 try{
  vi.stubGlobal("fetch",vi.fn(async()=>ok(config(qr(HASH_A,new Date(expiresAt).toISOString()),null))));
  await act(async()=>{open();});
  expect(screen.getByAltText("MotionHarness 微信内测群二维码")).toBeTruthy();
  await act(async()=>{
   vi.advanceTimersByTime(399);
   vi.setSystemTime(expiresAt);
  });
  await act(async()=>{vi.advanceTimersByTime(1);});
  expect(screen.getByText(/微信群二维码已过期/)).toBeTruthy();
  expect(screen.queryByRole("img")).toBe(null);expect(screen.getByText("RemoteWechat")).toBeTruthy();
 }finally{
  earlyTimer.mockRestore();
  vi.useRealTimers();
 }
});

it("retries failed images on reopening the dialog",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>ok(config(qr(HASH_A),null))));
 const close=vi.fn();const view=open(close);
 fireEvent.error(await screen.findByAltText("MotionHarness 微信内测群二维码"));
 expect(screen.getByText(/二维码图片加载失败/)).toBeTruthy();
 view.rerender(<CommunityDialog open={false} close={close} configUrl={DEFAULT_COMMUNITY_CONFIG_URL}/>);
 view.rerender(<CommunityDialog open={true} close={close} configUrl={DEFAULT_COMMUNITY_CONFIG_URL}/>);
 const image=await screen.findByAltText("MotionHarness 微信内测群二维码");
 fireEvent.load(image);
 expect(screen.queryByText(/二维码图片加载失败/)).toBe(null);
});
it("hides a code that expires while its config request is pending",async()=>{
 let resolveFetch!:(value:unknown)=>void;
 const expiresAt=new Date(Date.now()+40).toISOString();
 vi.stubGlobal("fetch",vi.fn(()=>new Promise(resolve=>{resolveFetch=resolve;})));
 open();
 await new Promise(resolve=>setTimeout(resolve,70));
 await act(async()=>resolveFetch(ok(config(qr(HASH_A,expiresAt),null))));
 expect(screen.getByText(/微信群二维码已过期/)).toBeTruthy();
 expect(screen.queryByAltText("MotionHarness 微信内测群二维码")).toBe(null);
});
it('shows three QR codes with no expiry label and offers the QQ number and Discord invite',async()=>{
 const remote={...config(qr(HASH_A),qr(HASH_B)),discord:{inviteUrl:'https://discord.gg/example',qr:qr(HASH_C)}};
 vi.stubGlobal('fetch',vi.fn(async()=>ok(remote)));
 const writeText=vi.fn().mockResolvedValue(undefined);vi.stubGlobal('navigator',{clipboard:{writeText}});
 open();
 const discord=await screen.findByAltText('MotionHarness Discord 社群二维码');
 expect(discord.getAttribute('src')).toContain(HASH_C);
 expect(screen.getByAltText('MotionHarness 微信内测群二维码').getAttribute('src')).toContain(HASH_A);
 expect(screen.getByAltText('MotionHarness QQ 内测群二维码').getAttribute('src')).toContain(HASH_B);
 expect(screen.queryByText(/有效期至|过期/)).toBeNull();
 expect(screen.getByText('555000111')).toBeTruthy();
 expect(screen.getByRole('link',{name:/加入 Discord/}).getAttribute('href')).toBe('https://discord.gg/example');
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'复制群号'})));
 expect(writeText).toHaveBeenLastCalledWith('555000111');
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'复制邀请链接'})));
 expect(writeText).toHaveBeenLastCalledWith('https://discord.gg/example');
});

it('replaces the WeChat ticket with QQ, keeps Discord and lets users copy the group number',async()=>{
 const remote={...config(null,qr(HASH_B)),primaryGroup:'qq',wechat:{contactId:'PrimaryContact',alternateContactId:'SecondContact',qr:null},
  discord:{inviteUrl:'https://discord.gg/example',qr:qr(HASH_C)}};
 vi.stubGlobal('fetch',vi.fn(async()=>ok(remote)));
 const writeText=vi.fn().mockResolvedValue(undefined);
 vi.stubGlobal('navigator',{clipboard:{writeText}});
 open();
 const qq=await screen.findByAltText('MotionHarness QQ 内测群二维码');
 expect(qq.getAttribute('src')).toContain(HASH_B);
 expect(qq.closest('[data-community]')?.getAttribute('data-community')).toBe('qq');
 expect(screen.queryByRole('heading',{name:'微信内测群'})).toBeNull();
 expect(screen.getByRole('heading',{name:'Discord 社群'})).toBeTruthy();
 expect(screen.getByText('如果想加微信内测群，请添加微信号 PrimaryContact 或 SecondContact。')).toBeTruthy();
 // The group number stays copyable even before the image finishes loading.
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'复制群号'})));
 expect(writeText).toHaveBeenLastCalledWith('555000111');
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'复制运营微信'})));
 expect(writeText).toHaveBeenLastCalledWith('PrimaryContact');
});

it('writes PNG bytes and only confirms the card after the clipboard write succeeds',async()=>{
 const image=new Blob(['png fixture'],{type:'image/png'});
 let resolveWrite!:()=>void;
 let writtenImage:Promise<Blob>|undefined;
 vi.stubGlobal('ClipboardItem',class {constructor(public data:Record<string,Promise<Blob>>) {}});
 const write=vi.fn((items:{data:Record<string,Promise<Blob>>}[])=>{writtenImage=items[0].data['image/png'];return new Promise<void>(resolve=>{resolveWrite=resolve;});});
 vi.stubGlobal('navigator',{clipboard:{write}});
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.endsWith('config.json')?ok(config(qr(HASH_A),null)):{ok:true,blob:async()=>image}));
 const {container}=open();
 fireEvent.load(await screen.findByAltText('MotionHarness 微信内测群二维码'));
 const button=screen.getByRole('button',{name:'复制群聊二维码图片'});
 await act(async()=>fireEvent.click(button));
 expect(write).toHaveBeenCalledTimes(1);
 expect(await writtenImage).toBe(image);
 expect(container.ownerDocument.querySelector('[data-community=wechat]')?.getAttribute('data-used')).toBe('false');
 expect(screen.queryByText('群聊二维码图片已复制')).toBeNull();
 await act(async()=>resolveWrite());
 expect(screen.getByText('群聊二维码图片已复制')).toBeTruthy();
 expect(container.ownerDocument.querySelector('[data-community=wechat]')?.getAttribute('data-used')).toBe('true');
});

it('keeps the card unconfirmed when image copying is denied and leaves contact copying available',async()=>{
 vi.stubGlobal('ClipboardItem',class {constructor(public data:Record<string,Promise<Blob>>) {}});
 const writeText=vi.fn().mockResolvedValue(undefined);
 vi.stubGlobal('navigator',{clipboard:{write:vi.fn().mockRejectedValue(new Error('denied')),writeText}});
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.endsWith('config.json')?ok(config(qr(HASH_A),null)):{ok:true,blob:async()=>new Blob(['image'],{type:'image/png'})}));
 open();fireEvent.load(await screen.findByAltText('MotionHarness 微信内测群二维码'));
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'复制群聊二维码图片'})));
 expect(screen.getByText('复制图片失败 请点击二维码打开原图后保存')).toBeTruthy();
 expect(document.querySelector('[data-community=wechat]')?.getAttribute('data-used')).toBe('false');
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'复制运营微信'})));
 expect(writeText).toHaveBeenCalledWith('RemoteWechat');
 expect(screen.getByText('运营微信已复制')).toBeTruthy();
 expect(document.querySelector('[data-community=wechat]')?.getAttribute('data-used')).toBe('true');
});
