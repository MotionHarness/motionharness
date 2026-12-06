import { randomUuid } from '@motionharness/core/browser-crypto';
import {MarkerKeepSwitch} from '../markers/MarkerKeepSwitch.js';
import {forwardRef,useEffect,useLayoutEffect,useImperativeHandle,useMemo,useRef,useState,type CSSProperties} from 'react';
import {createAudioSourceClock} from '@motionharness/core/composition-audio';
import type {ListedTimeMarker,MarkerUpdate} from '@motionharness/core/composition-markers';
import {Button} from '@motionharness/ui/button';
import {Badge} from '@motionharness/ui/badge';
import {Input} from '@motionharness/ui/input';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from '@motionharness/ui/select';
import {Search,Plus,Trash2,Settings,X} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import {representativeTime} from '../../studio/project-time-interval.js';
import {MarkerDetails,MarkerPolicyStatus,displayMarkerSeconds,type MarkerDetailsHandle} from './MarkerDetails.js';
import {MARKER_COLORS,markerColor,MarkerFlag} from './TimeMarkerLane.js';
import type {MarkerEditorProps} from './TimeMarkerEditor.js';
import {markerTimeAt} from '../../studio/marker-occurrence.js';
import {CopyMarkerPrompt} from './CopyMarkerPrompt.js';
import {useAiMarkers} from '../../studio/ai-markers.js';

type Props=MarkerEditorProps&{markers:ListedTimeMarker[];types:Record<string,string>;names:Map<string,string>};
export const TimeMarkerManager=forwardRef<MarkerDetailsHandle,Props>(function TimeMarkerManager({markers,types,names,creationColor=MARKER_COLORS[0].value,onCreationColorChange,document,schema,composition,markerData,time,locked,resources,select,preview,assetUrl,command,close,onCreated,onAddProjectMarker},ref){
 const {text}=useStudioI18n(),aiMarkers=useAiMarkers();
 const revision=markerData?.revision??document!.revision;
 const [query,setQuery]=useState(''),[color,setColor]=useState('all'),[source,setSource]=useState('project');
 const [status,setStatus]=useState('all'),[origin,setOrigin]=useState('all'),[targetKind,setTargetKind]=useState('all');
 const [localSelection,setLocalSelection]=useState<Set<string>>(()=>new Set()),[active,setActive]=useState<string>(),[created,setCreated]=useState<{id:string;time:number}>();
 const selected=aiMarkers?.setSelected?new Set(aiMarkers.selected.map(ref=>ref.id)):localSelection;
 const setSelected=(next:Set<string>|((current:Set<string>)=>Set<string>))=>{
  const value=typeof next==='function'?next(selected):next;
  if(aiMarkers?.setSelected)aiMarkers.setSelected([...value].map(id=>aiMarkers.selected.find(ref=>ref.id===id)??{id}));else setLocalSelection(value);
 };
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const focusBeforeBusy=useRef<HTMLElement|null>(null);
 const beginWork=()=>{focusBeforeBusy.current=globalThis.document.activeElement instanceof HTMLElement?globalThis.document.activeElement:null;setBusy(true);};
 useLayoutEffect(()=>{if(!busy&&globalThis.document.activeElement===globalThis.document.body&&focusBeforeBusy.current?.isConnected&&!focusBeforeBusy.current.matches(':disabled'))focusBeforeBusy.current.focus({preventScroll:true});},[busy]);
 const details=useRef<MarkerDetailsHandle>(null),selectAll=useRef<HTMLInputElement>(null);
 const available=useMemo(()=>new Set(markers.map(marker=>marker.id)),[markers]);
 const selectedIds=[...selected].filter(id=>available.has(id));
 const selectedRequests=markers.filter(marker=>selectedIds.includes(marker.id));
 const selectedKeep=selectedRequests.some(marker=>marker.onResolve!=='delete');
 const selectedDeletion=markers.some(marker=>selected.has(marker.id)&&(marker.intent?.kind==='delete-instance'||marker.intent?.kind==='delete-standard-audio'));
 const filtered=useMemo(()=>markers.filter(marker=>(color==='all'||markerColor(marker)===color)&&(status==='all'||Boolean(marker.completion)===(status==='done'))&&(origin==='all'||(marker.origin==='agent')===(origin==='agent'))&&(targetKind==='all'||(marker.target?.kind??'time')===targetKind)&&[marker.label,marker.notes,marker.kind,marker.targetInfo?.name,marker.context?.name,marker.target?.kind==='parameter'?marker.target.parameter:undefined,marker.timeSpace==='source'?names.get(marker.source.instanceId):text('工程')].filter(Boolean).join(' ').toLowerCase().includes(query.toLowerCase())).sort((a,b)=>(a.occurrences[0]?.start??a.start??Infinity)-(b.occurrences[0]?.start??b.start??Infinity)||a.label.localeCompare(b.label)),[markers,color,query,names,text,status,origin,targetKind]);
 const all=filtered.length>0&&filtered.every(marker=>selected.has(marker.id));
 useEffect(()=>{if(selectAll.current)selectAll.current.indeterminate=!all&&filtered.some(marker=>selected.has(marker.id));},[selected,filtered,all]);
 useImperativeHandle(ref,()=>({async save(closeAfter=true){if(busy)return false;const ok=await details.current?.save(false)??true;if(ok&&closeAfter)close();return ok;}}));
 useEffect(()=>{if(!created)return;const marker=markers.find(marker=>marker.id===created.id);if(!marker)return;const at=markerTimeAt(marker,created.time);select(marker.id,at);if(onCreated)onCreated(marker.id,at);else setActive(marker.id);setCreated(undefined);},[created,markers]);
 const choose=async(marker:ListedTimeMarker)=>{if(active===marker.id)return;if(details.current&&!await details.current.save(false))return;setActive(marker.id);select(marker.id,marker.occurrences[0]?representativeTime(marker.occurrences[0]):undefined);};
 const toggle=(id:string)=>setSelected(current=>{const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);return next;});
 const remove=async()=>{if(locked||busy||!selectedIds.length)return;beginWork();setError('');try{await command('markers',{operation:'remove',ids:selectedIds,expectedRevision:revision});setSelected(new Set());if(active&&selectedIds.includes(active))setActive(undefined);}catch(cause){setError(String(cause));}finally{setBusy(false);}};
 const setPolicy=async(onResolve:'keep'|'delete')=>{
  if(locked||busy||!selectedIds.length||(onResolve==='keep'&&selectedDeletion))return;
  if(details.current&&!await details.current.save(false))return;
  beginWork();setError('');
  try{await command('markers',{operation:'upsert',markers:selectedIds.map(id=>({id,onResolve})),expectedRevision:details.current?.revision?.()??revision});}
  catch(cause){setError(String(cause));}finally{setBusy(false);}
 };
 const sounds=document&&schema?Object.entries(document.instances).filter(([,instance])=>schema.components[instance.componentId].audio):[];
 const add=async()=>{if(locked||busy)return;if(source==='project'&&onAddProjectMarker){await onAddProjectMarker(time);return;}if(details.current&&!await details.current.save(false))return;beginWork();setError('');try{
  const id=randomUuid();let update:MarkerUpdate={id,timeSpace:'project',start:time,label:text('AI 标记'),color:creationColor,origin:'user',onResolve:'delete'};
  if(source!=='project'){
   if(!document||!schema||!composition||!resources)throw new Error('Source-time markers require a Pro project');
   const clock=createAudioSourceClock(document,schema,source,composition),abort=new AbortController(),info=await preview(clock.reference.$asset,abort.signal);
   if(!clock.clock(time).active)throw new Error(text('先把播放头定位到这个声音片段，再创建素材标记。'));
   await resources.prepare([clock.reference]);const duration=clock.reference.kind==='video'?info.duration:(await resources.audio(clock.reference,clock.stream)).duration;
   if(!duration)throw new Error(text('素材时长暂不可用'));
   const start=clock.sourceTime(time,duration);if(start<0||start>duration)throw new Error(text('当前播放头位于素材范围外，请先定位到素材内容。'));
   update={...update,timeSpace:'source',start,source:{instanceId:source,asset:clock.reference as Extract<ListedTimeMarker,{timeSpace:'source'}>['source']['asset'],stream:clock.stream,duration}};
  }
  await command('markers',{operation:'upsert',markers:[update],expectedRevision:details.current?.revision?.()??revision});setCreated({id,time});setQuery('');setColor('all');
 }catch(cause){setError(String(cause));}finally{setBusy(false);}};
 const marker=markers.find(marker=>marker.id===active);
 const colorLabel=(value:string)=>types[value]||text(MARKER_COLORS.find(item=>item.value===value)?.label??value);
 return <div className="studio-marker-manager">
  <div className="studio-marker-manager-toolbar"><div className="studio-marker-search"><Search size={14}/><Input data-telemetry-id="markers.manager.search" aria-label={text('查找 AI 标记')} placeholder={text('查找名称、备注或类型')} value={query} onChange={event=>setQuery(event.target.value)}/></div>
   <Select value={color} onValueChange={setColor}><SelectTrigger data-telemetry-id="markers.filter.color" aria-label={text('按颜色筛选')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.filter.all-colors" value="all">{text('全部颜色')}</SelectItem>{[...new Set(markers.map(markerColor))].map(value=><SelectItem data-telemetry-id="markers.filter.color-option" key={value} value={value}><MarkerFlag color={value}/>{colorLabel(value)}</SelectItem>)}</SelectContent></Select>
   <Select value={status} onValueChange={setStatus}><SelectTrigger data-telemetry-id="markers.filter.status" aria-label={text('按完成状态筛选')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.filter.status.all" value="all">{text('全部状态')}</SelectItem><SelectItem data-telemetry-id="markers.filter.status.pending" value="pending">{text('待处理')}</SelectItem><SelectItem data-telemetry-id="markers.filter.status.done" value="done">{text('Agent 已修改')}</SelectItem></SelectContent></Select>
   <Select value={origin} onValueChange={setOrigin}><SelectTrigger data-telemetry-id="markers.filter.origin" aria-label={text('按创建来源筛选')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.filter.origin.all" value="all">{text('全部来源')}</SelectItem><SelectItem data-telemetry-id="markers.filter.origin.user" value="user">{text('人工标记')}</SelectItem><SelectItem data-telemetry-id="markers.filter.origin.agent" value="agent">{text('Agent 创建')}</SelectItem></SelectContent></Select>
   <Select value={targetKind} onValueChange={setTargetKind}><SelectTrigger data-telemetry-id="markers.filter.target" aria-label={text('按修改目标筛选')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.filter.target.all" value="all">{text('全部目标')}</SelectItem><SelectItem data-telemetry-id="markers.filter.target.time" value="time">{text('时刻 / 片段')}</SelectItem>{document&&<><SelectItem data-telemetry-id="markers.filter.target.instance" value="instance">{text('图层 / 对象')}</SelectItem><SelectItem data-telemetry-id="markers.filter.target.parameter" value="parameter">{text('参数')}</SelectItem><SelectItem data-telemetry-id="markers.filter.target.timing" value="timing">{text('时间与速度')}</SelectItem><SelectItem data-telemetry-id="markers.filter.target.component" value="component">{text('组件定义')}</SelectItem></>}</SelectContent></Select>
  </div>
  <div className="studio-marker-manager-content" data-detail={Boolean(marker)||undefined}>
   <div className="studio-marker-table-wrap"><table className="studio-marker-table" aria-label={text('AI 标记列表')}><thead><tr><th><input data-telemetry-id="markers.manager.select-all" ref={selectAll} type="checkbox" aria-label={text('全选显示的 AI 标记')} checked={all} disabled={!filtered.length} onChange={()=>setSelected(current=>{const next=new Set(current);for(const marker of filtered)if(all)next.delete(marker.id);else next.add(marker.id);return next;})}/></th><th>{text('时间 / 时长')}</th><th>{text('名称')}</th><th>{text('备注')}</th><th>{text('类型')}</th></tr></thead><tbody>{filtered.map(item=><tr key={item.id} data-selected={selected.has(item.id)||undefined} data-active={active===item.id||undefined}>
    <td><input data-telemetry-id="markers.manager.select-marker" type="checkbox" aria-label={text('选择 AI 标记：{0}',[item.label||text('未命名 AI 标记')])} checked={selected.has(item.id)} onChange={()=>toggle(item.id)}/></td>
    <td className="studio-marker-table-time">{item.start===undefined?<small>{text(item.timeSpace==='none'?'无定位':'对象 AI 标记')}</small>:<>{displayMarkerSeconds(item.occurrences[0]?.start??item.start)}<span>s</span>{item.end!==undefined&&<small>{text('时长 {0}s',[displayMarkerSeconds(item.end-(item.start??0))])}</small>}{item.occurrences.length>1&&<small>{text('{0} 处',[item.occurrences.length])}</small>}</>}{item.targetInfo?.name&&<small>{item.targetInfo.name}</small>}</td>
    <td><button type="button" data-telemetry-id="markers.manager.edit" className="studio-marker-row-name" aria-label={text('编辑 AI 标记：{0}',[item.label||text('未命名 AI 标记')])} onClick={()=>void choose(item)}><MarkerFlag color={markerColor(item)} compact={item.origin==='agent'} completed={Boolean(item.completion)} autoDelete={item.onResolve==='delete'}/><span><b>{item.label||text('未命名 AI 标记')}</b>{item.notes&&<small className="studio-marker-row-note">{item.notes}</small>}{item.timeSpace==='source'&&<small>{names.get(item.source.instanceId)}</small>}{item.stale&&<small>{text('素材已变化')}</small>}{item.targetStatus==='missing'&&<small>{text('目标已失效')}</small>}{item.target?.kind==='parameter'&&<small>{item.target.parameter}</small>}<span className="studio-marker-row-status">{item.origin==='agent'&&<Badge variant="secondary" size="sm">{text('Agent 创建')}</Badge>}{item.completion&&<Badge variant="secondary" size="sm" tone="accent" className="studio-marker-resolved-badge">{text('Agent 已修改')}</Badge>}{item.onResolve==='delete'&&<small title={text('AI 确认完成后，自动移除这条标记。')}>{text('自动解决')}</small>}</span></span></button></td>
    <td className="studio-marker-table-notes" title={item.notes}>{item.notes||<span className="studio-marker-no-notes">—</span>}</td><td><span className="studio-marker-type-chip" style={{'--marker-color':markerColor(item)} as CSSProperties}><i/>{item.kind||colorLabel(markerColor(item))}</span></td>
   </tr>)}</tbody></table>{!filtered.length&&<p className="studio-marker-empty">{text(query||color!=='all'||status!=='all'||origin!=='all'||targetKind!=='all'?'没有符合条件的 AI 标记':'还没有 AI 标记，在播放头添加第一个 AI 标记。')}</p>}</div>
   {marker&&<aside className="studio-marker-manager-detail" aria-label={text('编辑 AI 标记')}><header><div className="studio-marker-detail-heading"><b>{text('AI 标记详情')}</b><MarkerPolicyStatus onResolve={marker.onResolve}/></div><div className="studio-marker-header-actions"><Button size="icon-sm" variant="ghost" aria-label={text('AI 标记管理')} title={text('AI 标记管理')} onClick={()=>void details.current?.save()} data-telemetry-id="markers.open-manager"><Settings size={14}/></Button><Button size="icon-sm" variant="ghost" aria-label={text('关闭 AI 标记详情')} onClick={()=>void details.current?.save()} data-telemetry-id="markers.detail.close"><X size={14}/></Button></div></header><MarkerDetails assetUrl={assetUrl} preview={preview} document={document} schema={schema} ref={details} key={marker.id} marker={marker} types={types} revision={revision} locked={locked||busy} owner={marker.timeSpace==='source'?names.get(marker.source.instanceId):undefined} select={at=>select(marker.id,at)} close={()=>setActive(undefined)} command={command}/></aside>}
  </div>
  <footer className="studio-marker-manager-footer"><div className="studio-marker-bulk-actions" data-selected={selectedIds.length>0||undefined}>{selectedIds.length>0?<><span>{text('已选择 {0} 个',[selectedIds.length])}</span><Button className="studio-marker-delete" data-telemetry-id="markers.manager.delete-selected" size="sm" variant="ghost" disabled={locked||busy} onClick={()=>void remove()}><Trash2 size={14}/>{text('删除选中 AI 标记')}</Button><MarkerKeepSwitch multiple checked={selectedKeep} mixed={selectedKeep&&selectedRequests.some(marker=>marker.onResolve==='delete')} disabled={locked||busy||(!selectedKeep&&selectedDeletion)} telemetry="markers.manager.keep" onChange={keep=>void setPolicy(keep?'keep':'delete')}/><Button data-telemetry-id="markers.manager.clear-selection" size="icon-sm" variant="ghost" aria-label={text('取消选择')} title={text('取消选择')} onClick={()=>setSelected(new Set())}><X size={14}/></Button></>:<span>{text('{0} 个 AI 标记',[filtered.length])}<small>{text('勾选以批量管理')}</small></span>}</div>
   <div className="studio-marker-manager-add"><CopyMarkerPrompt/>{sounds.length>0&&<Select value={source} onValueChange={setSource} disabled={locked||busy}><SelectTrigger data-telemetry-id="markers.source" aria-label={text('新 AI 标记所属位置')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.source.project" value="project">{text('工程时间线')}</SelectItem>{sounds.map(([id])=><SelectItem data-telemetry-id="markers.source.audio" key={id} value={id}>{names.get(id)}</SelectItem>)}</SelectContent></Select>}
    {onCreationColorChange&&<Select value={creationColor} onValueChange={onCreationColorChange}><SelectTrigger data-telemetry-id="markers.creation-color" aria-label={text('新增 AI 标记颜色')}><SelectValue/></SelectTrigger><SelectContent>{[...new Set([...MARKER_COLORS.map(item=>item.value),creationColor])].map(value=><SelectItem data-telemetry-id="markers.creation-color.option" key={value} value={value}><MarkerFlag color={value}/>{colorLabel(value)}</SelectItem>)}</SelectContent></Select>}
    <Button data-telemetry-id="markers.add-point" size="sm" aria-label={text('在播放头添加 AI 标记')} title={text('在播放头 {0}s 添加 AI 标记',[displayMarkerSeconds(time)])} disabled={locked||busy} onClick={()=>void add()}><Plus size={14}/>{text('添加 AI 标记')}</Button>
   </div>
  </footer>{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
 </div>;
});
