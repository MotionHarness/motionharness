import {cloneElement,useEffect,useRef,useState,type HTMLAttributes,type ReactElement} from 'react';
import {Popover,PopoverAnchor,PopoverContent} from '@motionharness/ui/popover';
import {Help} from '@motionharness/ui/help';
import {useStudioI18n} from '../../lib/i18n.js';

/** A portal keeps the explanation reachable above a clipped/virtualized row. */
export function PendingDeletionHint({pending,children}:{pending:boolean;children:ReactElement<HTMLAttributes<HTMLElement>>}){
 const {text}=useStudioI18n(),[open,setOpen]=useState(false),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const clear=()=>{clearTimeout(timer.current);timer.current=undefined;};
 const enter=()=>{clear();setOpen(true);};
 const leave=()=>{clear();timer.current=setTimeout(()=>setOpen(false),180);};
 useEffect(()=>()=>clear(),[]);
 useEffect(()=>{if(!pending){clear();setOpen(false);}},[pending]);
 if(!pending)return children;
 return <Popover open={open} onOpenChange={setOpen}><PopoverAnchor asChild>{cloneElement(children,{
  onPointerEnter:event=>{children.props.onPointerEnter?.(event);enter();},
  onPointerLeave:event=>{children.props.onPointerLeave?.(event);leave();},
  onFocusCapture:event=>{children.props.onFocusCapture?.(event);enter();},
  onBlurCapture:event=>{children.props.onBlurCapture?.(event);if(!event.currentTarget.contains(event.relatedTarget as Node|null))leave();},
 })}</PopoverAnchor><PopoverContent className="studio-pending-deletion-hint" data-telemetry-id="layers.deletion.hint" side="top" align="start" sideOffset={5} collisionPadding={10}
  onOpenAutoFocus={event=>event.preventDefault()} onCloseAutoFocus={event=>event.preventDefault()}
  onPointerEnter={clear} onPointerLeave={leave} onFocusCapture={clear} onBlurCapture={leave}
  onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()}>
  <span>{text('Agent 将在下轮删除')}</span><Help label={text('为什么需要下一轮删除？')}
   description={[text('此图层的结构由组件代码定义，已先从画面和声音中隐藏。Agent 需要调整代码并验证工程，才能完成删除。'),text('开启 AI 标记自动同步后，删除请求会在下一轮交给 Agent。也可以让 Agent 读取工程中的 AI 标记。')]}
   contentClassName="studio-marker-help" telemetryId="layers.deletion.help"/>
 </PopoverContent></Popover>;
}
