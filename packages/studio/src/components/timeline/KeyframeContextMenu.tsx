import {projectKeyframeRemoveOperations} from '../../studio/value-graph.js';
import {TimelineMenuTime} from './TimelineMenuTime.js';
import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {sameKeyframe} from '../../studio/keyframe-index.js';
import {keyframeClipboard,resolveClipboardKeys} from '../../studio/keyframe-clipboard.js';
import {DropdownMenuItem,DropdownMenuLabel,DropdownMenuSeparator,DropdownMenuShortcut,DropdownMenuSub,DropdownMenuSubContent,DropdownMenuSubTrigger} from '@motionharness/ui/dropdown-menu';
import type { CompositionDocument } from '@motionharness/core/composition';
import {listCompositionKeyframes,type KeyframeReference} from '@motionharness/core/composition-keyframes';
import type { CompositionSchema,ParameterEasing } from '@motionharness/sdk';
import type { CompositionOperation } from '@motionharness/core/composition-commands';
import { PointerMenu } from '../common/PointerMenu.js';
import { useStudioI18n } from '../../lib/i18n.js';
import {easingLabels} from './easing-presets.js';
export type KeyframeMenuTarget={x:number;y:number;keys:readonly KeyframeReference[]};
const commonEasings=['ease-in','ease-out','ease-in-out'] as const;
export function KeyframeContextMenu({target,close,document,schema,time,locked,commit,edit,curves}:{target?:KeyframeMenuTarget;close():void;document:CompositionDocument;schema:CompositionSchema;time:number;locked:boolean;commit(operations:CompositionOperation[]):void|Promise<void>;edit?():void;curves?():void}){
 const {text}=useStudioI18n(),busy=useRef(false);
 const [pending,setPending]=useState(false),[error,setError]=useState('');
 useSyncExternalStore(keyframeClipboard.subscribe,keyframeClipboard.read,keyframeClipboard.read);
 useEffect(()=>{setError('');},[target,document.revision]);
 const selection=useMemo(()=>{
  if(!target)return {references:[],keys:[]};
  try{
   const references=resolveClipboardKeys(document,schema,target.keys),all=listCompositionKeyframes(document,schema);
   return {references,keys:all.filter(key=>references.some(reference=>sameKeyframe(key,reference)))};
  }catch{return {references:[],keys:[]};}
 },[target,document,schema]);
 const {references,keys}=selection,disabled=locked||pending;
 const menuTimes=(target?.keys??[]).map(ref=>{const key=keys.find(key=>sameKeyframe(key,ref));return ref.occurrenceTime??key?.time;}).filter((at):at is number=>typeof at==='number'&&Number.isFinite(at));
 const run=async(action:()=>void|Promise<void>)=>{
  if(locked||busy.current||!target)return;
  busy.current=true;setPending(true);setError('');
  try{await action();close();}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  finally{busy.current=false;setPending(false);}
 };
 const select=(action:()=>void|Promise<void>)=>(event:Event)=>{event.preventDefault();void run(action);};
 const launch=(action:()=>void)=>(event:Event)=>{event.preventDefault();if(locked||busy.current||!target)return;close();action();};
 const operation=(operation:'remove'|'easing',easing?:ParameterEasing)=>commit(operation==='remove'?projectKeyframeRemoveOperations(document,schema,references,time):[{type:'keyframes/selection',operation,keys:references,...(easing?{easing}:{})}]);
 const copy=()=>keyframeClipboard.copy(document,schema,references);
 return <PointerMenu keyframes point={target} close={close}><DropdownMenuLabel>{text('已选 {0} 个关键帧',[keys.length])}</DropdownMenuLabel>{menuTimes.length>0&&<TimelineMenuTime time={Math.min(...menuTimes)} end={Math.max(...menuTimes)} fps={document.settings.fps}/>}
 <DropdownMenuItem data-telemetry-id="timeline.keyframe.copy" disabled={disabled||!keys.length} onSelect={select(copy)}>{text('复制关键帧')}<DropdownMenuShortcut aria-hidden="true">⌘/Ctrl+C</DropdownMenuShortcut></DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="timeline.keyframe.cut" disabled={disabled||!keys.length} onSelect={select(()=>{copy();return operation('remove');})}>{text('剪切')}<DropdownMenuShortcut aria-hidden="true">⌘/Ctrl+X</DropdownMenuShortcut></DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="timeline.keyframe.paste" disabled={disabled||!keyframeClipboard.canPaste(document,schema)} onSelect={select(()=>commit(keyframeClipboard.pasteOperations(document,schema,time,undefined,references)))}>{text('粘贴')}<DropdownMenuShortcut aria-hidden="true">⌘/Ctrl+V</DropdownMenuShortcut></DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="timeline.keyframe.paste-easing" disabled={disabled||!keys.length||!keyframeClipboard.canPaste(document,schema)} onSelect={select(()=>commit(keyframeClipboard.pasteEasing(document,schema,references)))}>{text('仅粘贴缓动')}<DropdownMenuShortcut aria-hidden="true">⌘/Ctrl+Shift+V</DropdownMenuShortcut></DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="timeline.keyframe.reverse" disabled={disabled||references.length<2} onSelect={select(()=>commit([{type:'keyframes/selection',operation:'reverse',timeSpace:'local',keys:references}]))}>{text('反转所选关键帧')}</DropdownMenuItem>
 <DropdownMenuSeparator/>
 {edit&&<DropdownMenuItem data-telemetry-id="components.timeline.keyframe-context-menu.dropdownmenuitem.001" disabled={disabled||!keys.length} onSelect={launch(edit)}>{text('编辑时间与数值')}</DropdownMenuItem>}
 {curves&&<DropdownMenuItem data-telemetry-id="components.timeline.keyframe-context-menu.dropdownmenuitem.002" disabled={disabled||!keys.length} onSelect={launch(curves)}>{text('显示运动曲线')}</DropdownMenuItem>}
 <DropdownMenuItem data-telemetry-id="timeline.keyframe.easing.linear" disabled={disabled||!keys.length} onSelect={select(()=>operation('easing','linear'))}>{text('线性')}</DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="timeline.keyframe.easing.hold" disabled={disabled||!keys.length} onSelect={select(()=>operation('easing','step-end'))}>{text('冻结帧')}</DropdownMenuItem>
 <DropdownMenuSub><DropdownMenuSubTrigger data-telemetry-id="timeline.keyframe.easing" disabled={disabled||!keys.length}>{text('缓动')}</DropdownMenuSubTrigger><DropdownMenuSubContent data-keyframe-interaction="" className="studio-context-menu">{commonEasings.map(easing=><DropdownMenuItem data-telemetry-id={`timeline.keyframe.easing.${easing}`} key={easing} disabled={disabled||!keys.length} onSelect={select(()=>operation('easing',easing))}>{text(easingLabels[easing])}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>
 <DropdownMenuSeparator/><DropdownMenuItem data-telemetry-id="components.timeline.keyframe-context-menu.dropdownmenuitem.005" disabled={disabled||!keys.length} onSelect={select(()=>operation('remove'))}>{text('删除选中关键帧')}</DropdownMenuItem>
 {error&&<DropdownMenuLabel role="alert">{text(error)}</DropdownMenuLabel>}</PointerMenu>;
}
