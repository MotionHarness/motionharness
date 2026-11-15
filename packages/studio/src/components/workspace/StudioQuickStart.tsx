import {useId,useLayoutEffect,useRef,type ReactNode,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {arrow,autoUpdate,computePosition,flip,offset,shift,type Placement} from '@floating-ui/dom';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {useUiPortalContainer} from '@motionharness/ui/provider';
import {useStudioI18n} from '../../lib/i18n.js';

const steps={
 play:{number:'01',title:'预览视频',description:'点击播放或者拖动时间线，在Studio中预览视频'},
 write:{number:'02',title:'写下修改',description:'看到不满意的地方，可点击该输入框，使用AI标记功能输入你的提示词，写完按回车保存。AI标记的提示词自带视频时间属性，可指示Agent精确修改。'},
 pick:{number:'03',title:'精确调整',description:'如果你想调整画面上的某些元素，可以使用「点选标记」。此时便可以对画面进行点选或拖选，并要求Agent只修改所选的点或区域。'},
 handoff:{number:'04',title:'交给 Agent',description:'保存后，可直接对负责当前工程的 Agent发送：「请读取工程中的 AI 标记，按评论逐项修改。」Agent会自主读取标记，并进行修改。我们还提供hook功能，支持的 Agent 会在你发送下一条消息时自动附上待处理标记。'},
 export:{number:'05',title:'收尾',description:'等待Agent修改完成，定稿时可点击右上角「导出」，也可指示Agent帮助你导出视频'},
} as const;
export type QuickStartStep=keyof typeof steps;
export type QuickStartNotesAnchor='copy'|'notes-tab'|'notes-handle';

type CalloutProps={
 root:RefObject<HTMLElement|null>;
 visible:boolean;
 focusOnOpen?:boolean;
 onNext():void;
 onSkip():void;
};
type Decoration={
 element:ReactNode;
 place(anchor:HTMLElement,step:string):void;
 clear():void;
};

/** These callouts leave the real editor controls in charge of pointer and keyboard input. */
export function StudioQuickStartCallout({root,stage,step,selector,placement,visible,focusOnOpen,limitToDock,kicker,progress,heading,description,extra,nextLabel,decoration,onNext,onSkip}:CalloutProps&{
 stage:'overview'|'workflow';step:string;selector:string;placement:Placement;limitToDock?:boolean;
 kicker:string;progress:string;heading:string;description:string;extra?:string;nextLabel:string;decoration?:Decoration;
}){
 const {text}=useStudioI18n();
 const portal=useUiPortalContainer();
 const panel=useRef<HTMLElement>(null),pointer=useRef<HTMLSpanElement>(null);
 const copyId=useId(),placeDecoration=decoration?.place,clearDecoration=decoration?.clear;
 useLayoutEffect(()=>{
  const content=panel.current,caret=pointer.current;
  const anchor=root.current?.querySelector<HTMLElement>(selector);
  if(!content||!caret||!anchor){
   if(content)content.style.visibility='hidden';
   clearDecoration?.();
   return;
  }
  const dock=limitToDock?anchor.closest<HTMLElement>('.studio-right-dock'):null;
  if(!placeDecoration)anchor.setAttribute('data-quick-start-highlight','');
  let active=true,focused=false;
  const place=()=>{
   // Keep the handoff inside Notes, away from the narrow drawer's close handle.
   content.style.maxWidth=dock?Math.max(0,dock.clientWidth-16)+'px':'';
   void computePosition(anchor,content,{strategy:'fixed',placement,middleware:[offset(12),flip({padding:12,crossAxis:false,fallbackAxisSideDirection:'start'}),shift({padding:12}),arrow({element:caret,padding:10})]}).then(position=>{
    if(!active)return;
    const {x,y}=position.middlewareData.arrow??{};
    content.style.left=position.x+'px';
    content.style.top=position.y+'px';
    content.style.visibility='visible';
    content.dataset.side=position.placement.split('-')[0];
    caret.style.left=x===undefined?'':x+'px';
    caret.style.top=y===undefined?'':y+'px';
    placeDecoration?.(anchor,step);
    if(focusOnOpen&&!focused){focused=true;content.focus({preventScroll:true});}
   });
  };
  const stop=autoUpdate(anchor,content,place);
  return()=>{active=false;stop();anchor.removeAttribute('data-quick-start-highlight');};
 },[selector,clearDecoration,focusOnOpen,limitToDock,placement,placeDecoration,portal,root,step,visible]);
 if(!portal||!visible)return null;
 return createPortal(<>{decoration?.element}<CornerFrame asChild active><section ref={panel} className="studio-quick-start" data-stage={stage} data-step={step} data-telemetry-region="quick-start"
   aria-label={text(kicker)} aria-describedby={copyId} tabIndex={-1}
   onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onSkip();}}}>
  <span ref={pointer} className="studio-quick-start-pointer" aria-hidden="true"/>
  <div id={copyId} className="studio-quick-start-copy" aria-live="polite">
   <div className="studio-quick-start-kicker"><span>{text(kicker)}</span><span>{progress}</span></div>
   <h2>{text(heading)}</h2>
   <p>{text(description)}{extra}</p>
  </div>
  <footer>
   <Button type="button" variant="ghost" size="sm" data-telemetry-id="studio.quick-start.skip" onClick={onSkip}>{text('跳过')}</Button>
   <Button type="button" size="sm" data-telemetry-id={nextLabel==='完成'?'studio.quick-start.finish':'studio.quick-start.next'} onClick={onNext}>{text(nextLabel)}</Button>
  </footer>
 </section></CornerFrame></>,portal);
}

export function StudioQuickStart({step,notesAnchor,managedTutorial,...props}:CalloutProps&{step:QuickStartStep;notesAnchor:QuickStartNotesAnchor;managedTutorial?:boolean}){
 const anchor=step==='handoff'?notesAnchor:step;
 const placement:Placement=anchor==='notes-tab'||anchor==='pick'?'bottom-start':anchor==='notes-handle'?'left':anchor==='export'?'bottom-end':'top-start';
 const {number,title,description}=steps[step];
 const {locale}=useStudioI18n();
 const practice = managedTutorial && step==='handoff' ? (locale==='en' ? ' For this practice project, you can continue without asking an Agent to make changes.' : ' 这是练习工程，不需要真的让 Agent 修改，直接继续即可。') : '';
 return <StudioQuickStartCallout {...props} stage="workflow" step={step} selector={'[data-quick-start-anchor="'+anchor+'"]'} placement={placement}
  limitToDock={anchor==='copy'} kicker="操作指引" progress={number+' / 05'} heading={title} description={description} extra={practice}
  nextLabel={step==='export'?'完成':'下一步'}/>;
}
