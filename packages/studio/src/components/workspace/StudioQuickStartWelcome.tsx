import {useId,useLayoutEffect,useRef,useState} from 'react';
import {ArrowRight} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {Dialog,DialogContent,DialogDescription,DialogTitle} from '@motionharness/ui/dialog';
import {useStudioI18n} from '../../lib/i18n.js';
import {telemetryDisclosure,telemetryPrivacy,telemetryPurpose} from '../../studio/TelemetryControls.js';
import type {StudioTelemetryController} from '../../studio/telemetry-controller.js';
import {StudioLogo,StudioWordmarkDrawing} from './StudioLogo.js';
import {WELCOME_DURATION,welcomeMarkFrame,welcomeWordmarkFrame,strokeRevealPath} from './studio-welcome-motion.js';

function WelcomeBrand(){
 const brand=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const node=brand.current,view=node?.ownerDocument.defaultView;
  if(!node||!view)return;
  const dot=node.querySelector('[id$="symbol-mh-orange-dot"]');
  const trails=node.querySelector('[id$="symbol-mh-motion-trails"]');
  const strokes=node.querySelectorAll('[data-brand-stroke]');
  const pens=node.querySelectorAll('[data-brand-pen]');
  const chinese=node.querySelector('[data-brand-chinese]');
  const slogan=node.querySelector<HTMLElement>('.studio-welcome-slogan');
  const styles=view.getComputedStyle(node);
  for(const image of node.querySelectorAll<SVGFEImageElement>('[data-brand-texture]')){
   const texture=styles.getPropertyValue('--studio-tex-'+image.dataset.brandTexture);
   const uri=texture.trim().match(/^url\(["']?(data:image\/[^"')]+)["']?\)$/)?.[1];
   if(uri)image.setAttribute('href',uri);
  }
  const paint=(time:number)=>{
   const {x,y,offsetX,radius,deformation,strokeReveal,trails:trailOpacity}=welcomeMarkFrame(time);
   const {scaleX,scaleY}=deformation;
   dot?.setAttribute('transform',`translate(${x+offsetX+125} ${y+radius*(1-scaleY)+166}) scale(${radius/27.5*scaleX} ${radius/27.5*scaleY}) translate(-365.8 -214.5)`);
   dot?.setAttribute('opacity','1');
   trails?.setAttribute('opacity',String(trailOpacity));
   strokes.forEach((stroke,i)=>{
    stroke.setAttribute('d',strokeRevealPath(i,strokeReveal[i]));
    stroke.setAttribute('opacity',String(Math.min(1,strokeReveal[i]*12)));
   });
   const lettering=welcomeWordmarkFrame(time);
   pens.forEach((pen,i)=>{
    const ink=lettering.ink(i);
    pen.setAttribute('stroke-dashoffset',String(1-ink));
    pen.setAttribute('opacity',String(Math.min(1,ink*22)));
   });
   chinese?.setAttribute('opacity',String(lettering.chinese));
   node.style.setProperty('--studio-wordmark-y',16*(1-lettering.lift)+'%');
   if(slogan){
    slogan.style.visibility=lettering.slogan>0?'visible':'hidden';
    slogan.style.opacity=String(lettering.slogan);
    slogan.style.translate=`0 ${6*(1-lettering.slogan)}px`;
    slogan.toggleAttribute('data-revealed',time>=WELCOME_DURATION);
   }
  };
  const motion=view.matchMedia('(prefers-reduced-motion: reduce)');
  if(motion.matches){paint(WELCOME_DURATION);return;}
  let request=0;
  const started=view.performance.now();
  const draw=(now:number)=>{
   const time=motion.matches?WELCOME_DURATION:Math.min(WELCOME_DURATION,(now-started)/1000);
   paint(time);
   if(time<WELCOME_DURATION)request=view.requestAnimationFrame(draw);
  };
  paint(0);
  request=view.requestAnimationFrame(draw);
  return()=>view.cancelAnimationFrame(request);
 },[]);
 const {text}=useStudioI18n();
 return <div ref={brand} className="studio-welcome-brand">
  <StudioLogo drawing viewBox="0 -26 292 206" className="studio-welcome-mark" focusable="false"/>
  <div className="studio-welcome-type">
   <StudioWordmarkDrawing className="studio-welcome-wordmark"/>
   <DialogDescription className="studio-welcome-slogan">
    <span>{text('万千动态')}</span>{' '}<strong>{text('由你导演')}</strong>
   </DialogDescription>
  </div>
 </div>;
}

function WelcomeCollage(){
 return <div className="studio-welcome-collage" aria-hidden="true">
  <i className="studio-welcome-rock" data-rock="top-left"/>
  <i className="studio-welcome-rock" data-rock="top-right"/>
  <i className="studio-welcome-rock" data-rock="bottom-left"/>
  <i className="studio-welcome-rock" data-rock="bottom-right"/>
  <i className="studio-welcome-stone" data-stone="top"/>
  <i className="studio-welcome-stone" data-stone="bottom"/>
  <i className="studio-welcome-dots" data-dots="top"/>
  <i className="studio-welcome-dots" data-dots="bottom"/>
  <svg className="studio-welcome-register" viewBox="0 0 680 408" preserveAspectRatio="none" focusable="false">
   <path d="M28 24H652V384H28Z M28 110H234M467 110H652M28 299H242M447 299H652M272 345H570M442 24V62M124 345V384"/>
   <path d="M21 24H36M28 16V33 M644 24H659M652 16V33 M21 384H36M28 376V392 M644 384H659M652 376V392 M226 105V115M230 107V113M234 107V113M238 105V115 M567 341V349M571 343V347M575 343V347M579 341V349"/>
   <path d="M436 24H453 M616 106V139 M35 311V343 M569 345H574"/>
  </svg>
 </div>;
}

export function StudioQuickStartWelcome({onNext,onSkip,error,telemetry}:{onNext():void;onSkip():void;error?:string;telemetry?:StudioTelemetryController}){
 const {text}=useStudioI18n();
 const heading=useRef<HTMLHeadingElement>(null),card=useRef<HTMLDivElement>(null);
 const exit=useRef<Animation[]>([]);
 const [leaving,setLeaving]=useState(false);
 useLayoutEffect(()=>()=>{for(const animation of exit.current)animation.cancel();},[]);
 const [showTelemetry,setShowTelemetry]=useState(false);
 const [allowTelemetry,setAllowTelemetry]=useState(true);
 const telemetryChoice=useId();
 const [busy,setBusy]=useState(false);
 const [saveError,setSaveError]=useState(false);
 useLayoutEffect(()=>{if(showTelemetry)heading.current?.focus({preventScroll:true});},[showTelemetry]);
 const leave=()=>{
  if(exit.current.length)return;
  const panel=card.current,view=panel?.ownerDocument.defaultView;
  const veil=panel?.previousElementSibling;
  if(!panel||!view||!veil?.matches('[data-slot="dialog-overlay"]')||!panel.animate||view.matchMedia('(prefers-reduced-motion: reduce)').matches){
   onNext();
   return;
  }
  const from=view.getComputedStyle(panel),background=view.getComputedStyle(veil);
  const timing={duration:340,easing:'cubic-bezier(.32,0,.35,1)',fill:'forwards'} as const;
  const shade={opacity:background.opacity,backgroundColor:background.backgroundColor,backdropFilter:background.backdropFilter};
  exit.current=[
   panel.animate([{opacity:from.opacity,transform:from.transform},{opacity:0,transform:'translateY(-14px) scale(.96)'}],{...timing,duration:260}),
   veil.animate([shade,{...shade,offset:.42},
    {opacity:1,backgroundColor:'var(--studio-quick-start-bridge)',backdropFilter:'blur(0px)'}],timing),
  ];
  setLeaving(true);
  void Promise.all(exit.current.map(animation=>animation.finished)).then(onNext,()=>{});
 };
 const begin=async()=>{
  if(!telemetry){leave();return;}
  setBusy(true);
  const current=telemetry.getSnapshot();
  if(current.kind==='loading')await telemetry.refresh();
  const state=telemetry.getSnapshot();
  setBusy(false);
  if(state.kind==='ready'&&state.settings.configured&&state.settings.choicePending){
   setShowTelemetry(true);
   return;
  }
  leave();
 };
 const confirmTelemetry=async()=>{
  if(!telemetry)return;
  setBusy(true);setSaveError(false);
  try{
   await telemetry.chooseInitialPreference(allowTelemetry);
   leave();
  }catch{
   setSaveError(true);
  }finally{setBusy(false);}
 };
 const disabled=busy||leaving;
 return <Dialog open>
  <CornerFrame asChild active>
   <DialogContent ref={card} className="studio-quick-start-welcome" showCloseButton={false} data-telemetry-choice={showTelemetry||undefined} data-studio-chrome="" data-studio-theme="dark" data-mh-ui="" data-mh-ui-theme="dark"
    data-telemetry-region="quick-start" onOpenAutoFocus={event=>{event.preventDefault();heading.current?.focus({preventScroll:true});}}
    onCloseAutoFocus={event=>event.preventDefault()} onInteractOutside={event=>event.preventDefault()}
    onEscapeKeyDown={event=>{event.preventDefault();if(!disabled)onSkip();}}>
    <div className="studio-welcome-cover">
     {!showTelemetry&&<WelcomeCollage/>}
     <DialogTitle ref={heading} tabIndex={-1}>{text(showTelemetry?'使用统计与诊断':'欢迎使用 MotionHarness')}</DialogTitle>
     {showTelemetry?<div className="studio-welcome-telemetry">
      <DialogDescription>{text(telemetryPurpose)}</DialogDescription>
      <p className="studio-welcome-telemetry-privacy"><strong>{text(telemetryPrivacy)}</strong></p>
      <p>{text(telemetryDisclosure)}</p>
      <p className="studio-welcome-telemetry-scope">{text('您可以随时在 Studio 设置里更改选择。本机 CLI 共用此设置。')}</p>
      <fieldset className="studio-welcome-telemetry-options" disabled={disabled}>
       <legend className="sr-only">{text('使用统计偏好')}</legend>
       <label><input type="radio" name={telemetryChoice} data-telemetry-id="studio.quick-start.telemetry-option" checked={!allowTelemetry} onChange={()=>setAllowTelemetry(false)}/>{text('关闭统计')}</label>
       <label><input type="radio" name={telemetryChoice} data-telemetry-id="studio.quick-start.telemetry-option" checked={allowTelemetry} onChange={()=>setAllowTelemetry(true)}/>{text('允许统计')}</label>
      </fieldset>
      {saveError&&<p role="alert">{text('无法保存使用统计设置，请重试。')}</p>}
     </div>:<WelcomeBrand/>}
    </div>
    {error&&<p role="alert">{text(error)}</p>}
    <footer>
     {showTelemetry?<Button type="button" data-telemetry-id="studio.quick-start.telemetry-continue" disabled={disabled} onClick={()=>void confirmTelemetry()}>{text('继续教程')}</Button>:<>
      <Button type="button" variant="ghost" data-telemetry-id="studio.quick-start.skip" disabled={disabled} onClick={onSkip}>{text('跳过')}</Button>
      <Button type="button" data-telemetry-id="studio.quick-start.begin" disabled={disabled} onClick={()=>void begin()}>{text('进入新手教程')}<ArrowRight aria-hidden="true"/></Button>
     </>}
    </footer>
   </DialogContent>
  </CornerFrame>
 </Dialog>;
}
