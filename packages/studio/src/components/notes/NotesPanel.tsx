import {MarkerNoteCard} from '@motionharness/ui/marker';
import { randomUuid } from '@motionharness/core/browser-crypto';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {ListedTimeMarker,MarkerHistoryDocument} from '@motionharness/core/composition-markers';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionSchema} from '@motionharness/sdk';
import {Button} from '@motionharness/ui/button';
import {FieldGroup} from '@motionharness/ui/field';
import {Popover,PopoverContent,PopoverTrigger} from '@motionharness/ui/popover';
import {Tooltip,TooltipContent,TooltipProvider,TooltipTrigger} from '@motionharness/ui/tooltip';
import {Settings2,Trash2,X,Paperclip,ArrowDownWideNarrow,Plus,Check,RotateCcw,Pencil} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import {representativeTime} from '../../studio/project-time-interval.js';
import type {MarkerSelection} from '../../studio/session.js';
import {MarkerDetails,type MarkerDetailsHandle} from '../timeline/MarkerDetails.js';
import {MarkerSettings} from '../timeline/MarkerSettings.js';
import {CopyMarkerPrompt} from '../timeline/CopyMarkerPrompt.js';
import {markerColor} from '../timeline/TimeMarkerLane.js';
import type {MarkerAttachmentAccess} from '../timeline/MarkerAttachments.js';
import {MarkerCard} from '../markers/MarkerCard.js';
import {markerNumberLabel} from '../markers/MarkerToken.js';
import {MarkerKeepSwitch} from '../markers/MarkerKeepSwitch.js';
import {MarkerAgentComment} from '../markers/MarkerAgentComment.js';
import {useAiMarkers} from '../../studio/ai-markers.js';
import {timecode as clock} from '../../lib/timecode.js';
import {EmptyPoster} from '../common/Constructs.js';
import {confirmInto} from '../moments/gather.js';
import type {MarkerCreation} from '../../studio/marker-creation.js';
import type {MarkerEditorTarget} from '../../studio/marker-occurrence.js';
import {useStudioFeatures} from '../../studio/studio-features.js';
import {CommentAuthor} from '../agent/AgentInput.js';
import {MarkerHistoryCard} from './MarkerHistoryCard.js';

type Filter='all'|'pending'|'done';
type Order='time'|'number';
const markerPromptHintPreference='mh.studio.notes.marker-prompt-hint.dismissed';
function noteWhere(marker:ListedTimeMarker,text:(source:string)=>string){
 if(marker.timeSpace==='none')return text('无定位');
 if(marker.timeSpace==='object')return text('对象');
 const start=marker.occurrences[0]?.start??marker.start,end=marker.end===undefined?undefined:(marker.occurrences[0]?.end??marker.end);
 const at=end!==undefined&&end>start?`${clock(start)}–${clock(end)}`:clock(start);
 return `${at} · ${text(marker.anchor?'画面':end!==undefined&&end>start?'区间':'时间点')}`;
}
const firstTime=(marker:ListedTimeMarker)=>marker.occurrences[0]?representativeTime(marker.occurrences[0]):marker.start;

export function NotesPanel({markers:allMarkers,retryTarget,types,selected,expanded,setExpanded,locked,revision,command,select,setSelected,creationColor,setCreationColor,registerSave,access,document,schema,creation,editorTarget,historyDocument,seekHistoryTime,revealHistoryLayer}:{
 markers:readonly ListedTimeMarker[];types:Record<string,string>;selected:readonly MarkerSelection[];
 retryTarget?:{id:string};
 expanded?:string;setExpanded(id?:string):void;
 locked:boolean;revision:number;
 command(route:string,body:Record<string,unknown>):Promise<unknown>;
 select(id:string,time?:number,toggle?:boolean):void;setSelected?(selection:MarkerSelection[]):void;
 creationColor:string;setCreationColor(color:string):void;
 registerSave?(save:()=>Promise<boolean>):()=>void;
 access?:MarkerAttachmentAccess;
 document?:CompositionDocument;schema?:CompositionSchema;
 creation?:MarkerCreation<Pick<CompositionDocument,'revision'|'timeMarkers'>>;
 editorTarget?:MarkerEditorTarget;
 historyDocument?:MarkerHistoryDocument&{settings:{duration:number}};
 seekHistoryTime?(time:number):void;
 revealHistoryLayer?(id:string):void;
}){
 const {text}=useStudioI18n();
 const comments=useStudioFeatures().comments;
 const service=useAiMarkers(),saves=service?.pendingSaves;
 const markers=useMemo(()=>allMarkers.filter(marker=>marker.intent?.kind!=='pro-edit'&&!saves?.has(marker.id)),[allMarkers,saves]);
 const unsaved=service?.markers.flatMap(marker=>{const save=saves?.get(marker.id);return save&&marker.intent?.kind!=='pro-edit'?[{marker,save}]:[];})??[];
 const [filter,setFilter]=useState<Filter>('pending'),[order,setOrder]=useState<Order>('time'),[query,setQuery]=useState('');
 const viewingHistory=!comments&&filter==='done';
 const history=useMemo(()=>Object.entries(historyDocument?.markerHistory??{}).reverse().sort(([,a],[,b])=>b.completedAt-a.completedAt),[historyDocument?.markerHistory]);
 const archivedVersions=useMemo(()=>new Set(history.map(([,entry])=>JSON.stringify([entry.markerId,entry.requestVersion]))),[history]);
 const legacyDone=useMemo(()=>markers.filter(marker=>marker.completion&&!archivedVersions.has(JSON.stringify([marker.id,marker.completion.requestVersion]))),[markers,archivedVersions]);
 const shownHistory=useMemo(()=>viewingHistory?history.filter(([,entry])=>!query||
  [entry.notes,entry.label,entry.kind,entry.targetName,entry.summary,`#${entry.number}`].filter(Boolean).join(' ').toLowerCase().includes(query.toLowerCase())):[],[viewingHistory,history,query]);
 useEffect(()=>{
  if(viewingHistory&&expanded&&markers.some(marker=>marker.id===expanded)&&!legacyDone.some(marker=>marker.id===expanded))setFilter('all');
 },[viewingHistory,expanded,markers,legacyDone]);
 const [draft,setDraft]=useState<ListedTimeMarker>();
 const adding=useRef(false);
 const [settingsOpen,setSettingsOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [editingCommentId,setEditingCommentId]=useState<string>(),[editingCommentText,setEditingCommentText]=useState('');
 const [promptHintDismissed,setPromptHintDismissed]=useState(()=>{
  try{return localStorage.getItem(markerPromptHintPreference)==='true';}catch{return false;}
 });
 const copyPromptButton=useRef<HTMLButtonElement>(null);
 const dismissPromptHint=()=>{
  setPromptHintDismissed(true);
  try{localStorage.setItem(markerPromptHintPreference,'true');}catch{}
  copyPromptButton.current?.focus({preventScroll:true});
 };
 const details=useRef<MarkerDetailsHandle>(null),settings=useRef<MarkerDetailsHandle>(null);
 const list=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  if(retryTarget&&!comments)setFilter(current=>current==='done'?'pending':current);
 },[retryTarget,comments]);
 useLayoutEffect(()=>{
  if(!retryTarget||viewingHistory)return;
  const row=Array.from(list.current?.querySelectorAll<HTMLElement>('[data-pending-note-id]')??[]).find(el=>el.dataset.pendingNoteId===retryTarget.id);
  row?.querySelector<HTMLButtonElement>('button')?.focus();
 },[retryTarget,viewingHistory]);
 useEffect(()=>details.current?registerSave?.(()=>details.current?.save(false)??Promise.resolve(true)):undefined,[registerSave,expanded,draft?.id]);
 const pending=useMemo(()=>new Set(markers.filter(marker=>!marker.completion).map(marker=>marker.id)),[markers]);
 const [previousPending,setPreviousPending]=useState(pending);
 useLayoutEffect(()=>{
  if(pending.size===previousPending.size&&[...pending].every(id=>previousPending.has(id)))return;
  setPreviousPending(pending);
  const root=list.current;if(!root||filter==='done')return;
  const bounds=root.getBoundingClientRect();
  for(const marker of markers){
   if(!marker.completion||!marker.anchor||!previousPending.has(marker.id))continue;
   const row=Array.from(root.querySelectorAll<HTMLElement>('[data-note-id]')).find(node=>node.dataset.noteId===marker.id);
   const chip=row?.querySelector<HTMLElement>('.studio-mark-body');
   const at=chip?.getBoundingClientRect();
   if(chip&&at&&at.top>=bounds.top&&at.bottom<=bounds.bottom)confirmInto(chip,marker.id);
  }
 },[markers,pending,previousPending,filter]);
 const counts={all:markers.length,pending:pending.size,done:legacyDone.length+history.length};
 const shown=useMemo(()=>(filter==='done'?legacyDone:markers).filter(marker=>(filter!=='pending'||!marker.completion||previousPending.has(marker.id))&&
  (!query||[marker.notes,marker.label,types[markerColor(marker)],marker.number===undefined?'':`#${marker.number}`].filter(Boolean).join(' ').toLowerCase().includes(query.toLowerCase())))
  .sort((a,b)=>order==='number'?(a.number??Infinity)-(b.number??Infinity)||(firstTime(a)??Infinity)-(firstTime(b)??Infinity)
   :(firstTime(a)??Infinity)-(firstTime(b)??Infinity)||(a.number??0)-(b.number??0)),[markers,legacyDone,previousPending,filter,order,query,types]);
 useEffect(()=>{if(!expanded)return;Array.from(list.current?.querySelectorAll<HTMLElement>('[data-note-id]')??[]).find(node=>node.dataset.noteId===expanded)?.scrollIntoView?.({block:'nearest',behavior:'smooth'});},[expanded]);
 const selectedIds=selected.map(ref=>ref.id).filter(id=>markers.some(marker=>marker.id===id));
 const selectedRequests=markers.filter(marker=>selectedIds.includes(marker.id));
 const deletable=comments?selectedIds.filter(id=>comments.canDelete(id)):selectedIds;
 const colorCounts=useMemo(()=>{const counts:Record<string,number>={};for(const marker of markers){const color=markerColor(marker);counts[color]=(counts[color]??0)+1;}return counts;},[markers]);
 const open=async(marker:ListedTimeMarker,toggle:boolean)=>{
  if(toggle){select(marker.id,firstTime(marker),true);return;}
  if(comments){select(marker.id,firstTime(marker));return;}
  if(expanded===marker.id){select(marker.id,firstTime(marker));return;}
  if(details.current&&!await details.current.save(false))return;
  setDraft(undefined);
  select(marker.id,firstTime(marker));setExpanded(marker.id);
 };
 const add=async()=>{
  if(locked||busy||adding.current)return;
  if(draft){list.current?.querySelector<HTMLTextAreaElement>('[data-note-draft] textarea')?.focus();return;}
  adding.current=true;
  try{
   if(details.current&&!await details.current.save(false))return;
   setExpanded(undefined);setFilter('pending');setQuery('');
   setDraft({id:randomUuid(),label:text('AI 标记'),timeSpace:'none',color:creationColor,origin:'user',onResolve:'delete',occurrences:[],stale:false});
  }finally{adding.current=false;}
 };
 const startEditComment=(marker:ListedTimeMarker)=>{
  if(!comments?.canEdit(marker.id)||locked||busy)return;
  select(marker.id,firstTime(marker));
  setEditingCommentId(marker.id);
  setEditingCommentText(marker.notes??'');
 };
 const saveEditComment=async(marker:ListedTimeMarker)=>{
  const next=editingCommentText.trim();
  if(!next||locked||busy)return;
  setBusy(true);setError('');
  try{
   await command('markers',{operation:'upsert',markers:[{id:marker.id,notes:next}],expectedRevision:details.current?.revision?.()??revision});
   setEditingCommentId(undefined);
  }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  finally{setBusy(false);}
 };
 const toggleResolveComment=async(marker:ListedTimeMarker,done:boolean)=>{
  if(!comments?.setResolved||locked||busy)return;
  setBusy(true);setError('');
  try{
   await comments.setResolved(marker.id,done);
   if(editingCommentId===marker.id)setEditingCommentId(undefined);
  }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  finally{setBusy(false);}
 };
 const batch=async(body:Record<string,unknown>,single=false)=>{
  if(locked||busy||!single&&!selectedIds.length)return;
  setBusy(true);setError('');
  try{await command('markers',{...body,expectedRevision:details.current?.revision?.()??revision});if(body.operation==='remove'){setSelected?.([]);setExpanded(undefined);}}
  catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{setBusy(false);}
 };
 const changeFilter=async(next:Filter)=>{
  if(next===filter)return;
  if(!comments&&next==='done'){
   if(details.current&&!await details.current.save(false))return;
   setDraft(undefined);setExpanded(undefined);
   setSelected?.([]);
  }
  setFilter(next);
 };
 const agentDecides=Boolean(service?.markerAgentDecides);
 return <section className="studio-notes" aria-label={text(comments?'评论':'修改单')}>
  <header className="studio-notes-head">
   <div className="studio-notes-filter" role="tablist" aria-label={text('按状态筛选')}>
    {([['pending','待处理'],['done',comments?'已关闭':'历史记录'],['all','全部']] as const).map(([id,label])=><button key={id} type="button" role="tab" aria-selected={filter===id} data-telemetry-id={`notes.filter.${id}`} onClick={()=>void changeFilter(id)}>{text(label)}<small>{counts[id]}</small></button>)}
   </div>
   {!viewingHistory&&<Button type="button" variant="ghost" size="sm" className="studio-notes-order" data-telemetry-id="notes.order" aria-label={text(order==='time'?'按时间排序，切换为按编号':'按编号排序，切换为按时间')}
    title={text(order==='time'?'按时间排序，切换为按编号':'按编号排序，切换为按时间')} onClick={()=>setOrder(value=>value==='time'?'number':'time')}><ArrowDownWideNarrow/><span>{text(order==='time'?'时间':'编号')}</span></Button>}
   {!comments&&<TooltipProvider delayDuration={350} disableHoverableContent><Tooltip><TooltipTrigger asChild>
    <Button type="button" variant="ghost" size="icon-sm" data-telemetry-id="notes.add" aria-label={text('添加标记')} disabled={locked||busy} onClick={()=>void add()}><Plus/></Button>
   </TooltipTrigger><TooltipContent side="top" align="end" sideOffset={6} collisionPadding={12} showArrow={false}>{text('添加一条无时间、无定位的标记')}</TooltipContent></Tooltip>
   <Popover open={settingsOpen} onOpenChange={open=>{if(open)setSettingsOpen(true);else void(settings.current?.save(false)??Promise.resolve(true)).then(ok=>{if(ok)setSettingsOpen(false);});}}>
    <Tooltip>
     <TooltipTrigger asChild><PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" data-telemetry-id="markers.settings" aria-label={text('AI 标记设置')}>
      <Settings2 aria-hidden="true"/>
     </Button></PopoverTrigger></TooltipTrigger>
     {!settingsOpen&&<TooltipContent side="top" align="end" sideOffset={6} collisionPadding={12} showArrow={false}>
      {text(agentDecides?'AI 标记设置 · 由 Agent 决定是否保留':'AI 标记设置')}
     </TooltipContent>}
    </Tooltip>
    <PopoverContent className="studio-notes-settings" side="bottom" align="end" collisionPadding={12}>
     <header><b>{text('AI 标记设置')}</b></header>
     <MarkerSettings ref={settings} showLocalPolicy recordHistory={historyDocument?historyDocument.recordMarkerHistory===true:undefined} color={creationColor} types={types} colorCounts={colorCounts} revision={revision} locked={locked} onColorChange={setCreationColor} close={()=>setSettingsOpen(false)} command={command}/>
    </PopoverContent>
   </Popover></TooltipProvider>}
  </header>
  {(query||(viewingHistory?counts.done:markers.length)>6)&&<div className="studio-notes-search"><input data-telemetry-id="markers.manager.search" aria-label={text('查找 AI 标记')} placeholder={text('查找备注、编号或类型')} value={query} onChange={event=>setQuery(event.target.value)}/></div>}
  {!viewingHistory&&selectedIds.length>1&&<div className="studio-notes-batch" role="toolbar" aria-label={text('批量操作')}>
   <span>{text('已选择 {0} 个',[selectedIds.length])}</span>
   {!comments&&<MarkerKeepSwitch multiple checked={selectedRequests.some(marker=>marker.onResolve!=='delete')} mixed={selectedRequests.some(marker=>marker.onResolve!=='delete')&&selectedRequests.some(marker=>marker.onResolve==='delete')} disabled={locked||busy||(!selectedRequests.some(marker=>marker.onResolve!=='delete')&&selectedRequests.some(marker=>marker.intent?.kind==='delete-instance'||marker.intent?.kind==='delete-standard-audio'))} telemetry="markers.manager.keep" onChange={keep=>void batch({operation:'upsert',markers:selectedIds.map(id=>({id,onResolve:keep?'keep':'delete'}))})}/>}
   <Button size="icon-xs" variant="ghost" className="studio-notes-batch-delete" data-telemetry-id="markers.manager.delete-selected" aria-label={text('删除选中 AI 标记')} title={text('删除选中 AI 标记')} disabled={locked||busy||!deletable.length} onClick={()=>void batch({operation:'remove',ids:deletable})}><Trash2/></Button>
   <Button size="icon-xs" variant="ghost" data-telemetry-id="markers.manager.clear-selection" aria-label={text('取消选择')} onClick={()=>setSelected?.([])}><X/></Button>
  </div>}
  {error&&<p role="alert" className="studio-field-error studio-notes-error">{text(error)}</p>}
  <div className="studio-notes-list" ref={list}>
   {draft&&<MarkerNoteCard active className="studio-note" data-note-draft="" data-expanded="">
    <div className="studio-note-draft-heading">{text('添加标记')}<small>{text('无定位')}</small></div>
    <FieldGroup className="studio-note-editor" variant="inset"><MarkerDetails ref={details} key={draft.id} marker={draft} types={types} revision={revision} locked={locked}
     newNote focusNotes assetUrl={access?.assetUrl} preview={access?.preview} select={()=>{}} close={()=>setDraft(undefined)} command={command}/></FieldGroup>
   </MarkerNoteCard>}
   {!viewingHistory&&unsaved.map(({marker,save})=>{
    return <MarkerNoteCard key={marker.id} className="studio-note studio-note-unsaved" data-pending-note-id={marker.id}>
     <small>#{markerNumberLabel(marker.number)} · {noteWhere(marker,text)} · {text(save.phase==='error'?'保存失败':'正在保存…')}</small>
     <p>{marker.notes||marker.label}</p>
     {save.phase==='error'&&<Button type="button" size="sm" variant="outline" data-telemetry-id="markers.notes.retry" disabled={locked} title={save.error&&text(save.error)} onClick={save.retry}>{text('重试保存')}</Button>}
    </MarkerNoteCard>;
   })}
   {shownHistory.map(([id,entry])=>{
    const time=entry.position&&representativeTime(entry.position);
    const instanceId=entry.instanceId;
    const locate=time!==undefined&&time>=0&&time<=(historyDocument?.settings.duration??0)&&seekHistoryTime?()=>seekHistoryTime(time):
     instanceId&&document?.instances[instanceId]&&revealHistoryLayer?()=>revealHistoryLayer(instanceId):undefined;
    return <MarkerHistoryCard key={id} entry={entry} access={access} locate={locate}/>;
   })}
   {shown.map(marker=>{
    const active=selectedIds.includes(marker.id),isOpen=!draft&&expanded===marker.id,agent=marker.origin==='agent',done=Boolean(marker.completion);
    const state=comments?text(done?'已关闭':'待处理'):done?text('Agent 已修改'):agent?text('Agent 创建'):text('待处理');
    return <MarkerNoteCard key={marker.id} active={active||isOpen} className="studio-note" data-note-id={marker.id} data-selected={active||undefined} data-expanded={isOpen||undefined} data-done={done||undefined} data-agent={agent||undefined}>
     <button type="button" className="studio-note-head" data-telemetry-id="markers.manager.edit" aria-expanded={isOpen} aria-label={comments?text('查看评论：{0}',[marker.notes||marker.label]):text('编辑 AI 标记：{0}',[marker.notes||marker.label||text('未命名 AI 标记')])}
      onClick={event=>void open(marker,event.shiftKey||event.metaKey||event.ctrlKey)}>
      <MarkerCard size="lane" number={marker.number} color={markerColor(marker)} agent={agent} done={done}/>
      <span className="studio-note-where">{noteWhere(marker,text)}</span>
      <span className="studio-note-state" data-tone={done?'done':agent?'agent':undefined}>{state}</span>
     </button>
     {comments&&<div className="studio-comment-byline">
      <CommentAuthor author={comments.author(marker.id)}/>
      <div className="studio-comment-actions">
       {comments.canResolve?.(marker.id)&&comments.setResolved&&<Button type="button" size="icon-xs" variant="ghost" data-telemetry-id={done?'comments.reopen':'comments.resolve'}
        aria-label={text(done?'重新打开评论':'标记为已完成')} title={text(done?'重新打开评论':'标记为已完成')} disabled={locked||busy}
        onClick={()=>void toggleResolveComment(marker,!done)}>{done?<RotateCcw/>:<Check/>}</Button>}
       {comments.canEdit(marker.id)&&<Button type="button" size="icon-xs" variant="ghost" data-telemetry-id="comments.edit"
        aria-label={text('编辑评论')} title={text('编辑评论')} disabled={locked||busy}
        onClick={()=>editingCommentId===marker.id?setEditingCommentId(undefined):startEditComment(marker)}><Pencil/></Button>}
       {comments.canDelete(marker.id)&&<Button type="button" size="icon-xs" variant="ghost" data-telemetry-id="comments.delete" aria-label={text('删除评论')} title={text('删除评论')} disabled={locked||busy} onClick={()=>void batch({operation:'remove',ids:[marker.id]},true)}><Trash2/></Button>}
      </div>
     </div>}
     {comments&&editingCommentId===marker.id?<div className="studio-comment-inline-editor">
      <textarea rows={3} autoFocus disabled={locked||busy} aria-label={text('编辑评论内容')} value={editingCommentText}
       onChange={event=>setEditingCommentText(event.target.value)}
       onKeyDown={event=>{
        if((event.metaKey||event.ctrlKey)&&event.key==='Enter'){event.preventDefault();void saveEditComment(marker);}
        else if(event.key==='Escape'){event.preventDefault();setEditingCommentId(undefined);}
       }}/>
      <div className="studio-comment-inline-actions">
       <Button data-telemetry-id="studio.notes.comment.edit-cancel" type="button" size="xs" variant="ghost" disabled={busy} onClick={()=>setEditingCommentId(undefined)}>{text('取消')}</Button>
       <Button data-telemetry-id="studio.notes.comment.edit-save" type="button" size="xs" variant="default" disabled={locked||busy||!editingCommentText.trim()} onClick={()=>void saveEditComment(marker)}>{text('保存')}</Button>
      </div>
     </div>:isOpen&&!comments?<FieldGroup className="studio-note-editor" variant="inset">
      <MarkerDetails ref={details} key={marker.id} marker={marker} types={types} revision={revision} locked={locked}
       creation={creation?.marker.id===marker.id?creation:undefined} candidateTarget={editorTarget?.candidateTarget} focusNotes={editorTarget?.focusNotes}
       document={document} schema={schema} assetUrl={access?.assetUrl} preview={access?.preview} captureFrame={access?.captureFrame} selectedMarkerIds={selectedIds}
       select={at=>select(marker.id,at)} close={()=>setExpanded(undefined)} command={command}/>
     </FieldGroup>:<button type="button" data-telemetry-id="notes.card.body" className="studio-note-body" tabIndex={-1} aria-hidden="true" onClick={event=>{
      if(comments&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey&&comments.canEdit(marker.id)){startEditComment(marker);return;}
      void open(marker,event.shiftKey||event.metaKey||event.ctrlKey);
     }}>
      <p>{marker.notes||<span className="studio-note-empty">{text('没有备注')}</span>}</p>
      <span className="studio-note-meta">
       {comments&&marker.completion?.summary?<span className="studio-comment-result">{text('处理说明：{0}',[marker.completion.summary])}</span>:<MarkerAgentComment marker={marker}/>}
       {!comments&&marker.attachments?.length?<span><Paperclip size={11}/>{marker.attachments.length}</span>:null}
       {!comments&&!agent&&marker.onResolve!=='delete'&&<span className="studio-note-keep">{text('依然保留')}</span>}
      </span>
     </button>}
    </MarkerNoteCard>;
   })}
   {viewingHistory&&!shown.length&&!shownHistory.length?<div className="studio-notes-empty"><p>{text(query?'没有符合条件的 AI 标记':historyDocument?.recordMarkerHistory?'Agent 完成的标记会显示在这里。':'在 AI 标记设置中开启「记录标记历史」，即可回看之后完成的标记。')}</p></div>:
   !viewingHistory&&!draft&&!shown.length&&!unsaved.length&&<div className="studio-notes-empty">
    {markers.length?<p>{text(comments?'没有符合条件的评论':'没有符合条件的 AI 标记')}</p>:<EmptyPoster en={comments?'COMMENTS · 00':'NOTES · 00'} zh={comments?'评论 · 00':'修改单 · 00'} title={text(comments?'还没有评论':'还没有修改要求')} hideSun>
     <p>{text(comments?'按「点选标记」在画面上评论，或在下方写下当前时间的评论。':'点「＋」添加无需定位的修改要求，也可在下方点选画面或写下当前时间的备注。')}</p>
    </EmptyPoster>}
   </div>}
  </div>
  {!comments&&!viewingHistory&&<footer className="studio-notes-foot">
   {!promptHintDismissed&&<div className="studio-notes-prompt-hint">
    <p>{text('保存标记后，复制下方提示词并发给当前工程的 Agent，让它按标记里的要求修改。')}</p>
    <Button type="button" size="icon-xs" variant="ghost" data-telemetry-id="notes.marker-prompt-hint.dismiss"
     aria-label={text('不再显示标记提示')} title={text('不再显示标记提示')} onClick={dismissPromptHint}><X aria-hidden="true"/></Button>
   </div>}
   <CopyMarkerPrompt buttonRef={copyPromptButton}/>
  </footer>}
 </section>;
}
