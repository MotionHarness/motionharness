import{useEffect,useRef,useState,useSyncExternalStore,type RefObject}from'react';
import {getLocale,localizeMessage,subscribeLocale} from '@motionharness/core/i18n';
import {communityMessages} from './messages.js';
import {CommunityCard} from './CommunityCard.js';
import {copyCommunityQr} from './community-clipboard.js';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@motionharness/ui/dialog';
import {Button} from '@motionharness/ui/button';
import{isCommunityQrExpired,nextCommunityExpiry,communityImageUrl}from'./community-config.js';
import type{CommunityConfig,CommunityQr}from'./community-config.js';
import{readCommunityCache,writeCommunityCache,fetchCommunityConfig}from'./community-remote.js';

type GroupKind='wechat'|'qq'|'discord';
type CopyableQr='wechat'|'qq';
type QrView={url:string;qr:CommunityQr}|null;
const TIMER_CAP=2**31-2;
function QrBlock({kind,view,contact,isWechatContact,now,failed,loaded,onLoad,onError,text}:{kind:GroupKind;view:QrView;contact:string;isWechatContact:boolean;now:number;failed:boolean;loaded:boolean;onLoad():void;onError():void;text(source:string,values?:readonly (string|number)[]):string}){
 if(kind==='discord'&&(view===null||isCommunityQrExpired(view.qr,now)||failed))return <p className="studio-community-qr-note">{text('也可以直接点击下方按钮加入 Discord')}</p>;
 if(view===null)return<p className="studio-community-qr-note">{text(kind==='wechat'?'群二维码暂未开放，请添加微信 {0} 邀请入群。':'群二维码暂未开放，请通过群号 {0} 入群。',[contact])}</p>;
 if(isCommunityQrExpired(view.qr,now))return<p className="studio-community-qr-note">{text(isWechatContact?'微信小助手二维码已过期，请添加微信 {0} 邀请入群。':kind==='wechat'?'微信群二维码已过期，请添加微信 {0} 邀请入群。':'QQ 群二维码已过期，请通过群号 {0} 入群。',[contact])}</p>;
 return<>
  {failed
   ?<p className="studio-community-qr-note">{text(kind==='wechat'?'二维码图片加载失败，请添加微信 {0} 邀请入群。':'二维码图片加载失败，请通过群号 {0} 入群。',[contact])}</p>
   :<>
    {!loaded&&<p className="studio-community-qr-note" role="status">{text('二维码加载中…')}</p>}
    <a href={view.url} target="_blank" rel="noreferrer" aria-label={text(isWechatContact?'查看微信小助手二维码原图':kind==='wechat'?'查看微信群二维码原图':kind==='discord'?'查看 Discord 二维码原图':'查看 QQ 群二维码原图')} style={loaded?undefined:{display:'none'}}><img src={view.url} alt={text(isWechatContact?'MotionHarness 微信小助手二维码':kind==='wechat'?'MotionHarness 微信内测群二维码':kind==='discord'?'MotionHarness Discord 社群二维码':'MotionHarness QQ 内测群二维码')} onLoad={onLoad} onError={onError}/></a>
   </>}
 </>;
}
export function CommunityDialog({open,close,configUrl='',websiteUrl='',returnFocus,showWebsiteLink=true}:{
 open:boolean;close():void;configUrl?:string;websiteUrl?:string;returnFocus?:RefObject<HTMLButtonElement|null>;showWebsiteLink?:boolean;
}){
 const locale=useSyncExternalStore(subscribeLocale,getLocale,getLocale);
 const text=(message:string,values:readonly (string|number)[]=[])=>{
  const translation=locale==='en'&&Object.hasOwn(communityMessages,message)?communityMessages[message as keyof typeof communityMessages]:localizeMessage(message,locale);
  return translation.replace(/\{(\d+)\}/g,(token,index:string)=>values[Number(index)]===undefined?token:String(values[Number(index)]));
 };
 const [status,setStatus]=useState('');
 const [config,setConfig]=useState<CommunityConfig|null>(null);
 const [stale,setStale]=useState(false);
 const [attempt,setAttempt]=useState(0);
 const [now,setNow]=useState(()=>Date.now());
 const [imageState,setImageState]=useState<Record<string,'ready'|'error'>>({});
 const [activity,setActivity]=useState<Record<string,number>>({});
 const [copyingQr,setCopyingQr]=useState<CopyableQr|null>(null);
 const copyingImage=copyingQr!==null;
 const copyRequest=useRef(0);
 const confirm=(kind:GroupKind)=>setActivity(previous=>({...previous,[kind]:(previous[kind]??0)+1}));
 const serviceUrl=configUrl;
 useEffect(()=>{setActivity({});setStatus('');setCopyingQr(null);copyRequest.current++;},[open]);
 useEffect(()=>{
  if(!open)return;
  setNow(Date.now());
  setStale(false);
  setImageState(previous=>Object.fromEntries(Object.entries(previous).filter(([,state])=>state==='ready')));
  const cached=serviceUrl?readCommunityCache(serviceUrl):null;
  setConfig(cached);
  if(!serviceUrl)return;
  let cancelled=false;
  const controller=new AbortController();
  void fetchCommunityConfig(serviceUrl,{signal:controller.signal}).then(result=>{
   if(cancelled)return;
   if(result.ok){setNow(Date.now());setConfig(result.config);writeCommunityCache(serviceUrl,result.config);setStale(false);}
   else setStale(true);
  });
  return()=>{cancelled=true;controller.abort();};
 },[open,serviceUrl,attempt]);
 useEffect(()=>{
  if(!open||config===null)return;
  // Schedule from the time used to render the current QR; it may have expired since render.
  const next=nextCommunityExpiry(config,now);
  if(next===null)return;
  const timer=setTimeout(()=>setNow(Date.now()),Math.min(Math.max(next-Date.now(),0),TIMER_CAP));
  return()=>clearTimeout(timer);
 },[open,config,now]);
 useEffect(()=>{
  if(!open)return;
  const onVisible=()=>{if(document.visibilityState==='visible')setNow(Date.now());};
  document.addEventListener('visibilitychange',onVisible);
  return()=>document.removeEventListener('visibilitychange',onVisible);
 },[open]);
 const copy=async(value:string,kind:GroupKind,message='已复制')=>{
  const request=copyRequest.current;
  try{await navigator.clipboard.writeText(value);if(request===copyRequest.current){setStatus(message);confirm(kind);}}
  catch{if(request===copyRequest.current)setStatus('复制失败，请选择上方文字复制');}
 };
 const contactId=config?.wechat.contactId??'';
 const alternateContactId=config?.wechat.alternateContactId;
 const groupNumber=config?.qq.groupNumber??'';
 const wechatIsContact=config?.wechat.qr?.kind==='contact';
 const qqPrimary=config?.primaryGroup==='qq';
 const view=(kind:GroupKind):QrView=>{
  const qr=config?.[kind]?.qr;
  return qr?{url:communityImageUrl(serviceUrl,qr),qr}:null;
 };
 const group=(kind:GroupKind)=>{
  const current=view(kind);
  const state=current?imageState[current.url]:undefined;
  return<QrBlock kind={kind} view={current} contact={kind==='wechat'?contactId:groupNumber} isWechatContact={kind==='wechat'&&wechatIsContact} now={now} failed={state==='error'} loaded={state==='ready'} text={text}
   onLoad={()=>{if(current)setImageState(previous=>({...previous,[current.url]:'ready'}));}}
   onError={()=>{if(current)setImageState(previous=>({...previous,[current.url]:'error'}));}}/>;
 };
 const expiry=(kind:GroupKind)=>{
  const current=view(kind);
  if(!current?.qr.expiresAt)return null;
  const expired=isCommunityQrExpired(current.qr,now);
  const date=new Intl.DateTimeFormat(locale,{dateStyle:'short',timeStyle:'short'}).format(new Date(current.qr.expiresAt));
  return <p className="studio-community-expiry">{expired?text('二维码已过期'):<time dateTime={current.qr.expiresAt}>{text('有效期至 {0}',[date])}</time>}</p>;
 };
 const qrReady=(current:QrView)=>current!==null&&!isCommunityQrExpired(current.qr,now)&&imageState[current.url]==='ready';
 const wechatView=view('wechat');
 const wechatReady=qrReady(wechatView);
 const qqView=view('qq');
 const qqReady=qrReady(qqView);
 const copyQrImage=async(kind:CopyableQr)=>{
  const current=view(kind);
  if(!current||isCommunityQrExpired(current.qr,Date.now())||copyingImage)return;
  const request=copyRequest.current;setCopyingQr(kind);setStatus('正在复制二维码图片');
  try{await copyCommunityQr(current.url);if(request===copyRequest.current){setStatus(kind==='wechat'&&!wechatIsContact?'群聊二维码图片已复制':'二维码图片已复制');confirm(kind);}}
  catch{if(request===copyRequest.current)setStatus('复制图片失败 请点击二维码打开原图后保存');}
  finally{if(request===copyRequest.current)setCopyingQr(null);}
 };
 const discord=config?.discord;
 const loadingConfig=Boolean(serviceUrl)&&!stale&&config===null;
 const showWechat=!qqPrimary||Boolean(config?.wechat.qr);
 const showQq=qqPrimary||Boolean(config?.qq.qr)||!discord;
 const wechatCard=showWechat&&<CommunityCard key="wechat" kind="wechat" platform="WeChat" title={text(wechatIsContact?'微信小助手':'微信内测群')} sequence={activity.wechat??0} actions={<>
  <Button data-telemetry-id="community.wechat.qr.copy" disabled={!wechatReady||copyingImage} onClick={()=>void copyQrImage('wechat')}>{text(copyingQr==='wechat'?'正在复制图片':wechatIsContact?'复制二维码图片':'复制群聊二维码图片')}</Button>
  <Button data-telemetry-id="community.wechat.contact.copy" variant="outline" disabled={copyingImage} onClick={()=>void copy(contactId,'wechat','运营微信已复制')}>{text('复制运营微信')}</Button>
 </>}><div className="studio-community-qr-frame">{group('wechat')}</div>{wechatReady&&!wechatView?.qr.expiresAt
  ?<p className="studio-community-expiry">{text(wechatIsContact?'扫码添加小助手，获取入群邀请':'微信扫一扫加入群聊')}</p>
  :expiry('wechat')}</CommunityCard>;
 const qqCard=showQq&&<CommunityCard key="qq" kind="qq" platform="QQ" title={text('QQ 内测群')} sequence={activity.qq??0} actions={<>
  <Button data-telemetry-id="community.qq.number.copy" disabled={copyingImage} onClick={()=>void copy(groupNumber,'qq')}>{text('复制群号')}</Button>
  {qqView&&<Button data-telemetry-id="community.qq.qr.copy" variant="outline" disabled={!qqReady||copyingImage} onClick={()=>void copyQrImage('qq')}>{text(copyingQr==='qq'?'正在复制图片':'复制二维码图片')}</Button>}
  {!showWechat&&<Button data-telemetry-id="community.wechat.contact.copy" variant="outline" disabled={copyingImage} onClick={()=>void copy(contactId,'qq','运营微信已复制')}>{text('复制运营微信')}</Button>}
 </>}><div className="studio-community-qr-frame">{group('qq')}</div>{qqView?.qr.expiresAt
  ?expiry('qq')
  :qqReady&&<p className="studio-community-expiry">{text('扫码加入 QQ 群')}</p>}</CommunityCard>;
 const resolvedWebsiteUrl=showWebsiteLink&&websiteUrl?websiteUrl:'';
 return <Dialog open={open} onOpenChange={value=>{if(!value)close();}}><DialogContent className="studio-community-dialog"
  onCloseAutoFocus={event=>{if(returnFocus?.current){event.preventDefault();returnFocus.current.focus();}}}>
 <div className="studio-community-intro"><DialogTitle>{text('加入 MotionHarness 内测群')}</DialogTitle><DialogDescription>{text('交流使用问题、反馈 Bug，也欢迎分享你的作品和建议。')}</DialogDescription></div>
 {stale&&config!==null&&<p className="studio-community-qr-note" role="status">{text('未能获取最新入群信息，以下内容可能不是最新。')}</p>}
 {config===null?<div className="studio-community-recovery">
  <p className="studio-community-qr-note" role="status">{text(loadingConfig?'正在加载入群信息…':'暂时无法获取入群信息。')}</p>
  {!loadingConfig&&(resolvedWebsiteUrl||serviceUrl)&&<div className="studio-community-recovery-actions">
   {resolvedWebsiteUrl&&<Button asChild data-telemetry-id="community.support.open"><a data-telemetry-id="community.support.open" href={resolvedWebsiteUrl} target="_blank" rel="noopener noreferrer">{text('前往官网查看入群方式')}</a></Button>}
   {serviceUrl&&<Button data-telemetry-id="community.config.retry" variant={resolvedWebsiteUrl?'outline':'solid'} onClick={()=>setAttempt(value=>value+1)}>{text('重试')}</Button>}
  </div>}
 </div>:<><div className="studio-community-codes">
 {qqPrimary?[qqCard,wechatCard]:[wechatCard,qqCard]}
 {discord&&<CommunityCard kind="discord" platform="Discord" title={text('Discord 社群')} sequence={activity.discord??0} actions={<>
  <Button asChild data-telemetry-id="community.discord.join"><a data-telemetry-id="community.discord.join" href={discord.inviteUrl} target="_blank" rel="noopener noreferrer" onClick={()=>confirm('discord')}>{text('加入 Discord')} <span aria-hidden="true">↗</span></a></Button>
  <Button data-telemetry-id="community.discord.invite.copy" variant="outline" disabled={copyingImage} onClick={()=>void copy(discord.inviteUrl,'discord','邀请链接已复制')}>{text('复制邀请链接')}</Button>
 </>}><div className="studio-community-qr-frame">{group('discord')}</div><p className="studio-community-expiry">{text('扫码或点击下方按钮加入')}</p></CommunityCard>
 }
 </div>
 <div className="studio-community-fallback"><p>{alternateContactId?text('如果想加微信内测群，请添加微信号 {0} 或 {1}。',[contactId,alternateContactId]):text('如果想加微信内测群，请添加微信号 {0}。',[contactId])}</p><div><span>{text('运营微信')} <strong>{contactId}</strong></span><Button data-telemetry-id="components.workspace.community-dialog.button.001" variant="outline" size="sm" disabled={copyingImage} onClick={()=>void copy(contactId,showWechat?'wechat':'qq','运营微信已复制')}>{text('复制微信号')}</Button></div><div><span>{text('QQ 群')} <strong>{groupNumber}</strong></span><Button data-telemetry-id="components.workspace.community-dialog.button.002" variant="outline" size="sm" disabled={copyingImage} onClick={()=>void copy(groupNumber,'qq')}>{text('复制QQ群号')}</Button></div></div></>}
 <p className="studio-community-copy-status" role="status" aria-live="polite" aria-atomic="true">{text(status)}</p></DialogContent></Dialog>;
}
