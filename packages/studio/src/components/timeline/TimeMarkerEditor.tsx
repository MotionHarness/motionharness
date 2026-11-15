import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {AuthorComputed} from '../../studio/work-runtime.js';
import type {CompositionSchema} from '@motionharness/sdk';
import {compositionInstanceNames,type CompositionDocument} from '@motionharness/core/composition';
import type {ListedTimeMarker,CompositionMarkerData} from '@motionharness/core/composition-markers';
import {studioMarkerData} from '../../studio/marker-data.js';
import type {MarkerCreation} from '../../studio/marker-creation.js';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@motionharness/ui/dialog';
import {Popover,PopoverAnchor,PopoverContent} from '@motionharness/ui/popover';
import {Button} from '@motionharness/ui/button';
import {Badge} from '@motionharness/ui/badge';
import {Settings,X} from 'lucide-react';
import type {AssetInfo} from '../assets/types.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {containsProjectTime} from '../../studio/project-time-interval.js';
import {MARKER_COLORS,markerColor,MarkerFlag} from './TimeMarkerLane.js';
import {MarkerDetails,MarkerPolicyStatus,displayMarkerSeconds,type MarkerDetailsHandle} from './MarkerDetails.js';
import {TimeMarkerManager} from './TimeMarkerManager.js';
import {MarkerSettings} from './MarkerSettings.js';
import {MarkerAttachmentStrip,type MarkerAttachmentAccess} from './MarkerAttachments.js';
import {savedMarkerAttachments} from '../../studio/marker-attachments.js';
import type {MarkerTarget} from '@motionharness/sdk';
import {MarkerAiHint} from './MarkerAiHint.js';

/** Select the actual occurrence rather than jumping to an earlier source repeat. */
export function markerTimeAt(marker:ListedTimeMarker,time:number):number|undefined{
 if(marker.occurrences.some(hit=>containsProjectTime(hit,time)))return time;
 return marker.occurrences.filter(hit=>hit.start===hit.end&&Math.abs(hit.start-time)<=1e-7).sort((a,b)=>Math.abs(a.start-time)-Math.abs(b.start-time))[0]?.start;
}
export type MarkerEditorTarget={candidateTarget?:MarkerTarget;id?:string;view?:'settings'|'manager';anchor?:DOMRect;anchorElement?:HTMLElement;pinned?:boolean;focusNotes?:boolean};
export function markerEditorAnchor(anchor?:DOMRect,anchorElement?:HTMLElement){
 let lastVisible=anchor;
 return {current:{contextElement:anchorElement,getBoundingClientRect:()=>{
  const live=anchorElement?.isConnected?anchorElement.getBoundingClientRect():undefined;
  if(live&&(live.width>0||live.height>0))lastVisible=live;
  return lastVisible??new DOMRect(Math.max(16,window.innerWidth/2-160),window.innerHeight-100,14,18);
 }}};
}
type MarkerEditorModel={document:CompositionDocument;schema:CompositionSchema;composition:AuthorComputed|undefined;resources:Pick<CompositionResources,'prepare'|'audio'>;markerData?:never}|{document?:undefined;schema?:undefined;composition?:undefined;resources?:undefined;markerData:CompositionMarkerData&{revision:number}};
export type MarkerEditorProps=MarkerAttachmentAccess&MarkerEditorModel&{selectedMarkerIds?:readonly string[];onAddProjectMarker?(time:number):Promise<void>;creation?:MarkerCreation<Pick<CompositionDocument,'revision'|'timeMarkers'>>;creationColor?:string;onCreationColorChange?(color:string):void;target:MarkerEditorTarget;navigate?(target:MarkerEditorTarget):void;close():void;time:number;locked:boolean;select(id:string,time?:number):void;preview(hash:string,signal:AbortSignal):Promise<AssetInfo>;command(route:string,body:Record<string,unknown>):Promise<unknown>;onCreated?(id:string,time?:number):void;onPin?():void;onKeep?():void;onLeave?():void;registerSave?(save:()=>Promise<boolean>):()=>void};

export function TimeMarkerEditor(props:MarkerEditorProps){
 const {close,document,schema,locked,select,command,onPin,onKeep,onLeave}=props;
 const [localTarget,setLocalTarget]=useState<MarkerEditorTarget>();
 const target=localTarget??props.target;
 useEffect(()=>setLocalTarget(undefined),[props.target.id,props.target.view]);
 const {text,locale}=useStudioI18n();
 const data=props.markerData??(document&&schema?studioMarkerData(document,schema):undefined);
 if(!data)throw new Error('Marker editor requires annotation data');
 const revision=props.markerData?.revision??document!.revision;
 const {markers:savedMarkers,types}=data;
 const markers=useMemo(()=>props.creation&&!savedMarkers.some(marker=>marker.id===props.creation!.marker.id)?[...savedMarkers,props.creation.marker]:savedMarkers,[savedMarkers,props.creation?.marker]);
 const names=useMemo(()=>document&&schema?compositionInstanceNames(document,schema):new Map<string,string>(),[document,schema]);
 const colorCounts=useMemo(()=>{const counts:Record<string,number>={};for(const marker of markers){const color=markerColor(marker);counts[color]=(counts[color]??0)+1;}return counts;},[markers]);
 const managerElement=useRef<HTMLDivElement>(null);
 const details=useRef<MarkerDetailsHandle>(null),manager=useRef<MarkerDetailsHandle>(null),settings=useRef<MarkerDetailsHandle>(null);
 const currentHandle=()=>target.view==='settings'?settings.current:target.id?details.current:manager.current;
 useEffect(()=>props.registerSave?.(()=>currentHandle()?.save(false)??Promise.resolve(true)),[props.registerSave,target.id,target.view]);
 const marker=markers.find(marker=>marker.id===target.id);
 const pinned=target.pinned!==false;
 const [popoverElement,setPopoverElement]=useState<HTMLDivElement|null>(null);
 useLayoutEffect(()=>{
  if(!pinned||!popoverElement)return;
  const wrapper=popoverElement.closest<HTMLElement>('[data-radix-popper-content-wrapper]')??popoverElement;
  // A canvas anchor can leave little room on either side. Keep the editing
  // panel inside the viewport, allowing it to overlap the anchor when needed.
  const fit=()=>{
   const width=popoverElement.offsetWidth,height=popoverElement.offsetHeight;if(!width||!height)return;
   const {left:x,top:y}=wrapper.getBoundingClientRect(),left=Math.max(12,Math.min(x,window.innerWidth-width-12)),top=Math.max(12,Math.min(y,window.innerHeight-height-12));
   for(const [axis,offset] of [['x',left-x],['y',top-y]] as const){const key=`--studio-marker-offset-${axis}`,value=`${offset}px`;if(popoverElement.style.getPropertyValue(key)!==value)popoverElement.style.setProperty(key,value);}
  };
  fit();
  const size=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(fit);size?.observe(popoverElement);
  const position=new MutationObserver(fit);position.observe(wrapper,{attributes:true,attributeFilter:['style']});
  window.addEventListener('resize',fit);
  return()=>{size?.disconnect();position.disconnect();window.removeEventListener('resize',fit);popoverElement.style.removeProperty('--studio-marker-offset-x');popoverElement.style.removeProperty('--studio-marker-offset-y');};
 },[popoverElement,pinned]);
 // Settings follow the toolbar through responsive layout changes; point markers use saved coordinates.
 const anchor=useMemo(()=>markerEditorAnchor(target.anchor,target.anchorElement),[target.anchor,target.anchorElement]);
 useEffect(()=>{if(target.id&&!marker)close();},[target.id,marker]);
 const dismiss=()=>{const handle=currentHandle();if(handle)void handle.save(false).then(ok=>{if(ok)close();});else close();};
 const openManager=()=>{if(props.navigate)props.navigate({view:'manager'});else void(currentHandle()?.save(false)??Promise.resolve(true)).then(ok=>{if(ok)setLocalTarget({view:'manager'});});};
 const managementButton=<Button data-telemetry-id="markers.open-manager" size={target.view==='settings'?'sm':'icon-sm'} className={target.view==='settings'?'studio-marker-manage-link':undefined} variant="ghost" aria-label={text('AI 标记管理')} title={text('AI 标记管理')} onClick={openManager}><Settings size={14}/>{target.view==='settings'&&<span>{text('AI 标记管理')}</span>}</Button>;
 if(target.view==='settings')return <Popover open modal={false} onOpenChange={open=>{if(!open)dismiss();}}><PopoverAnchor virtualRef={anchor}/><PopoverContent side="top" align="start" className="studio-marker-popover studio-marker-settings" collisionPadding={12} aria-modal={false} aria-label={text('AI 标记设置')} onCloseAutoFocus={event=>event.preventDefault()}><header className="studio-marker-header"><div><span className="studio-marker-heading-icon"><MarkerFlag color={props.creationColor??MARKER_COLORS[0].value}/></span><b>{text('AI 标记设置')}</b></div><div className="studio-marker-header-actions">{managementButton}<Button data-telemetry-id="markers.close" size="icon-sm" variant="ghost" aria-label={text('关闭 AI 标记')} onClick={dismiss}><X size={14}/></Button></div></header><MarkerSettings ref={settings} color={props.creationColor??MARKER_COLORS[0].value} types={types} colorCounts={colorCounts} revision={revision} locked={locked} onColorChange={color=>props.onCreationColorChange?.(color)} close={close} command={command}/></PopoverContent></Popover>;
 if(!target.id)return <Dialog open onOpenChange={open=>{if(!open)dismiss();}}><DialogContent ref={managerElement} className="studio-marker-dialog" onOpenAutoFocus={event=>{event.preventDefault();managerElement.current?.querySelector<HTMLInputElement>('.studio-marker-search input')?.focus();}} onKeyDownCapture={event=>{
  // A closing tooltip must not consume Escape from the active manager.
  if(event.key==='Escape'&&!event.nativeEvent.isComposing&&(event.target as Element).closest('[role="dialog"]')===event.currentTarget){event.preventDefault();event.stopPropagation();dismiss();}
 }}><DialogHeader className="studio-marker-heading"><div className="studio-marker-heading-icon"><MarkerFlag color="var(--studio-primary)"/></div><div><div className="studio-marker-heading-title"><DialogTitle>{text('AI 标记管理')}</DialogTitle><small aria-hidden="true">AI MARKERS</small></div><DialogDescription>{text('AI 能读取备注和对应对象，用标记精确指定需要修改的内容。')}</DialogDescription></div></DialogHeader><TimeMarkerManager ref={manager} {...props} target={target} markers={markers} types={types} names={names}/></DialogContent></Dialog>;
 if(!marker)return null;
 const owner=marker.timeSpace==='source'?names.get(marker.source.instanceId):undefined;
 return <Popover open modal={false} onOpenChange={open=>{if(!open)dismiss();}}><PopoverAnchor virtualRef={anchor}/><PopoverContent ref={setPopoverElement} side="top" align="center" className="studio-marker-popover" data-pinned={pinned||undefined} collisionPadding={12} aria-modal={false} aria-label={text('AI 标记信息')}
   onKeyDown={event=>{
    if(event.defaultPrevented||event.repeat||event.nativeEvent.isComposing||event.altKey||event.metaKey||event.ctrlKey||!pinned||locked)return;
    if(event.key!=='Backspace'&&event.key!=='Delete')return;
    if((event.target as Element).closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="menu"],[role="listbox"]'))return;
    event.preventDefault();event.stopPropagation();void details.current?.remove?.();
   }}
   onOpenAutoFocus={event=>event.preventDefault()} onCloseAutoFocus={event=>event.preventDefault()}
   onPointerEnter={()=>onKeep?.()} onPointerLeave={()=>onLeave?.()} onPointerDownCapture={()=>{if(!pinned)onPin?.();}}
   onInteractOutside={event=>{const node=event.target as Element|null;if(node?.closest?.('[data-time-marker-id],[data-slot="select-content"],[data-slot="select-item"]'))event.preventDefault();}}
  ><header className="studio-marker-header"><div><span className="studio-marker-heading-icon"><MarkerFlag color={markerColor(marker)} compact={marker.origin==='agent'} completed={Boolean(marker.completion)} autoDelete={marker.onResolve==='delete'}/></span><b>{!pinned&&marker.number!==undefined&&<span>#{marker.number} · </span>}{marker.intent?.kind==='pro-edit'?(locale==='en'?'Mark for Pro editing':'Pro 拆分标记'):pinned?text('编辑 AI 标记'):marker.label||text('未命名 AI 标记')}</b>{pinned&&marker.intent?.kind!=='pro-edit'&&<MarkerPolicyStatus onResolve={marker.onResolve}/>}</div><div className="studio-marker-header-actions">{managementButton}{pinned?<Button data-telemetry-id="markers.close" size="icon-sm" variant="ghost" aria-label={text('关闭 AI 标记')} onClick={dismiss}><X size={14}/></Button>:<small>{marker.kind||text('AI 标记')}</small>}</div></header>
   {pinned?<MarkerDetails candidateTarget={target.candidateTarget} assetUrl={props.assetUrl} preview={props.preview} captureFrame={props.captureFrame} document={document} schema={schema} ref={details} key={marker.id} selectedMarkerIds={props.selectedMarkerIds} creation={props.creation?.marker.id===marker.id?props.creation:undefined} marker={marker} types={types} revision={revision} locked={locked} owner={owner} focusNotes={target.focusNotes} select={at=>select(marker.id,at)} close={close} command={command}/>:<div className="studio-marker-summary"><MarkerAiHint/>{marker.origin==='agent'&&<Badge variant="secondary" size="sm" className="studio-marker-agent-badge">{text('Agent 创建')}</Badge>}<div>{marker.start!==undefined&&<span>{displayMarkerSeconds(marker.start)}s</span>}{marker.end!==undefined&&<span>{text('时长 {0}s',[displayMarkerSeconds(marker.end-(marker.start??0))])}</span>}<span>{marker.anchor?text('画布坐标：X {0} · Y {1}',[Number(marker.anchor.x.toFixed(1)),Number(marker.anchor.y.toFixed(1))]):marker.targetInfo?.name??marker.context?.name??owner??text(marker.timeSpace==='none'?'无定位':marker.timeSpace==='object'?'对象 AI 标记':'工程时间线')}</span>{marker.completion&&<Badge variant="secondary" size="sm" tone="accent" className="studio-marker-resolved-badge">{text('Agent 已修改')}</Badge>}{marker.onResolve==='delete'&&<span title={text('AI 确认完成后，自动移除这条标记。')}>{text('自动解决')}</span>}</div>{marker.attachments?.length?<MarkerAttachmentStrip items={savedMarkerAttachments(marker.attachments)} assetUrl={props.assetUrl} preview={props.preview}/>:null}{marker.notes&&<p>{marker.notes}</p>}<small>{text('单击 AI 标记固定并编辑 · 长按拖动 · Shift 多选')}</small></div>}
  </PopoverContent></Popover>;
}
