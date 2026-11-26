import {MarkerNoteNumber,MarkerNoteSurface} from '@motionharness/ui/marker';
import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode,type Ref} from 'react';
import {Button} from '@motionharness/ui/button';
import {CornerDownLeft,Trash2} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import type {MarkerAttachmentDraft} from '../../studio/marker-attachments.js';
import {useMarkerAttachments} from '../../studio/useMarkerAttachments.js';
import {MarkerAttachmentFeedback} from '../markers/MarkerAttachmentFeedback.js';
import {MarkerAttachmentPicker,MarkerAttachmentStrip,type MarkerAttachmentAccess} from '../timeline/MarkerAttachments.js';
import {MarkerCard} from '../markers/MarkerCard.js';
import {MarkerTypePicker} from '../markers/MarkerTypePicker.js';
import {MarkerKeepSwitch} from '../markers/MarkerKeepSwitch.js';
import {collapseUndoSelection} from '../markers/text-undo.js';
import {MarkerOption} from '../markers/MarkerOption.js';
import {useTimelineLink,draftMark} from './useTimelineLink.js';
import {MarkerNote,type MarkerNoteHandle} from '../markers/MarkerNote.js';
import {useMarkerRangeEditor,type MarkerRangeEditor} from '../../studio/marker-range.js';
import {Input} from '@motionharness/ui/input';
import {shortcutAria,shortcutKeyLabel,shortcutKeys,useStudioShortcutBindings} from '../../studio/shortcut-bindings.js';
import {useStudioFeatures,type StudioCommentAuthor} from '../../studio/studio-features.js';

/** Review comments: who wrote one, shown where the comment is read or edited. */
export function CommentAuthor({author}:{author?:StudioCommentAuthor}){
 if(!author)return null;
 return <span className="studio-comment-author">{author.avatar?<img src={author.avatar} alt="" referrerPolicy="no-referrer"/>:<i aria-hidden="true">{Array.from(author.name.trim())[0]??'?'}</i>}<b>{author.name}</b></span>;
}

export type AgentNote={notes:string;attachments:MarkerAttachmentDraft[];start?:number;duration?:number;onResolve?:'keep'|'delete'};
/** A note being written: its moment, its number-to-be and colour, and, for a
 * point on the picture, where it points. It is shown as a marker but saved only
 * when the note is sent. */
export type PendingAnchor={time:number;number:number;color:string;x?:number;y?:number;width?:number;height?:number;timelineAnchor?:{x:number;y:number}};

type ComposerProps={
 locked:boolean;
 /** The note this composer is writing, if any. */
 pending?:PendingAnchor;
 onCancelPending():void;
 submit(note:AgentNote):Promise<void>;
 access?:MarkerAttachmentAccess;
};

/** Text, attachments and sending, shared by the row and the card on the picture. */
export function useComposer({locked,submit,initial,editing=false,range:rangeOptions}:Pick<ComposerProps,'locked'|'submit'>&{initial?:AgentNote;editing?:boolean;range?:{id?:string;start:number;maximum?:number}}){
 const {text}=useStudioI18n();
 const [value,setValue]=useState(initial?.notes??'');
 const range=useMarkerRangeEditor(rangeOptions?{...rangeOptions,duration:initial?.duration}:undefined);
 const [keep,setKeep]=useState(initial?.onResolve==='keep');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const attachmentState=useMarkerAttachments({initial:initial?.attachments,disabled:locked||busy});
 const {attachments,setAttachments,drafts,preparing}=attachmentState;
 const field=useRef<HTMLTextAreaElement>(null),sending=useRef(false);
 // One to four lines of the user's text; an empty field stays one line.
 useLayoutEffect(()=>{const node=field.current;if(!node)return;if(!value){node.style.height='';return;}node.style.height='0px';node.style.height=`${Math.min(node.scrollHeight,4*20+12)}px`;},[value]);
 const add=(files:File[])=>{setError('');return attachmentState.add(files);};
 const send=async()=>{
  const notes=editing?value:value.trim();
  if(locked||sending.current||!attachmentState.ready()||!editing&&!notes&&!drafts.current.length||!range.validate())return;
  sending.current=true;
  setBusy(true);setError('');
  try{await submit({notes,attachments:drafts.current,...(range.changedStart?{start:range.at}:{}),duration:range.duration,onResolve:keep?'keep':'delete'});if(!editing){setValue('');attachmentState.reset();range.reset();setKeep(false);}}
  catch(cause){setError(text(cause instanceof Error?cause.message:String(cause)));}
  finally{sending.current=false;setBusy(false);}
 };
 const discard=()=>{setValue('');attachmentState.reset();range.reset();setKeep(false);setError('');field.current?.blur();};
 const remove=async(operation:()=>void|Promise<void>)=>{
  if(locked||sending.current||preparing)return;
  sending.current=true;setBusy(true);setError('');
  try{await operation();}catch(cause){setError(text(cause instanceof Error?cause.message:String(cause)));}
  finally{sending.current=false;setBusy(false);}
 };
 return {text,value,setValue,range:rangeOptions?range:undefined,ranged:range.enabled,setRanged:range.setRanged,keep,setKeep,attachments,setAttachments,drafts,preparing,attachmentState,busy,error:error||text(range.error),field,add,send,discard,remove,empty:!value&&!attachments.length,editing};
}
export type PointNoteComposer=Omit<ReturnType<typeof useComposer>,'add'|'send'|'remove'|'range'>&{
 range?:MarkerRangeEditor;
 add(files:File[]):void|Promise<unknown>;
 send():Promise<unknown>;
 remove(operation:()=>void|Promise<void>):Promise<unknown>;
};
type Composer=PointNoteComposer;
/** Focuses the note once no menu is left to hand the focus back: a note started from a
 * context menu would otherwise be focused while the closing menu still returns focus to
 * where it was opened, lose the focus at once and, still empty, be dropped. */
function focusNote(node:HTMLTextAreaElement|null){
 let frames=0,menu=false;
 const attempt=()=>{
  if(!node?.isConnected)return;
  if(node.ownerDocument.querySelector('[role="menu"]')&&frames++<40){menu=true;requestAnimationFrame(attempt);return;}
  // the menu's last act, returning the focus, follows its removal: one frame more
  if(menu){menu=false;requestAnimationFrame(attempt);return;}
  node.focus();const end=node.value.length;node.setSelectionRange(end,end);
 };
 attempt();
}

function NoteField({composer,locked,placeholder,onCancel,onFocus,onBlur,autoFocus=false,label='写给 Agent 的修改要求'}:{composer:Composer;locked:boolean;placeholder:string;onCancel():void;onFocus?():void;onBlur?():void;autoFocus?:boolean;label?:string}){
 const {text,value,setValue,field,add,send,busy}=composer,comments=useStudioFeatures().comments;
 useLayoutEffect(()=>{if(autoFocus)focusNote(field.current);},[]);
 return <textarea ref={field} rows={1} className="studio-agent-text" data-telemetry-id="markers.compose" aria-label={text(label)}
  placeholder={placeholder} value={value} disabled={locked||busy} spellCheck={false}
  onFocus={onFocus} onBlur={onBlur}
  onInput={collapseUndoSelection} onChange={event=>setValue(event.target.value)}
  onPaste={event=>{const files=Array.from(event.clipboardData.files);if(files.length&&!comments){event.preventDefault();void add(files);}}}
  onKeyDown={event=>{
   if(event.nativeEvent.isComposing)return;
   if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();void send();}
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onCancel();field.current?.blur();}
  }}/>;
}
function NoteActions({composer,locked,onDelete,deleteLabel,pro=false,deleteDisabled=false,deleteLocked=locked}:{composer:Composer;locked:boolean;onDelete():void|Promise<void>;deleteLabel?:string;pro?:boolean;deleteDisabled?:boolean;deleteLocked?:boolean}){
 const {text,busy,preparing,empty,editing,add,send,attachmentState}=composer,comments=Boolean(useStudioFeatures().comments);
 deleteLabel??=comments?'删除评论':'删除 AI 标记';
 const saveLabel=pro?'确定拆分选择':comments?'发布评论':'保存为 AI 标记';
 return <>
  {!comments&&<MarkerAttachmentPicker disabled={locked||busy||preparing} add={files=>void add(files)} label={pro?text('选择拆分参考附件'):undefined}/>}
  <Button type="button" variant="ghost" size="icon-sm" className="studio-agent-delete" data-telemetry-id={pro?'pro.remove-choice':'markers.compose.delete'} aria-label={text(deleteLabel)} title={text(deleteLabel)}
   disabled={deleteLocked||busy||preparing||deleteDisabled} onClick={()=>void composer.remove(onDelete)}><Trash2/></Button>
  <Button type="button" size="icon" className="studio-agent-send" data-telemetry-id={pro?'pro.save-choice':'markers.compose.save'} aria-label={text(saveLabel)} title={text(pro?'确定（回车）':'{0}（回车）',[text(saveLabel)])}
   disabled={locked||busy||preparing||attachmentState.hasFailed||!editing&&empty} onClick={()=>void send()}><CornerDownLeft/></Button>
 </>;
}
function NoteStatus({composer,locked}:{composer:Composer;locked:boolean}){
 const {text,error,preparing}=composer;
 if(composer.attachmentState.error)return <MarkerAttachmentFeedback state={composer.attachmentState} locked={locked} busy={composer.busy} className="studio-agent-status"/>;
 return (error||preparing)?<p className="studio-agent-status" role={error?'alert':'status'}>{error||text('正在准备附件…')}</p>:null;
}

function NoteOptions({composer,locked,timed=true,policyLocked=false}:{composer:Composer;locked:boolean;timed?:boolean;policyLocked?:boolean}){
 const {text,busy}=composer;
 return <span className="studio-note-options">
  {timed&&<MarkerOption label={text('范围')} help={text('勾选后立即预览范围，默认取当前可见时间线的三分之一，最多 5 秒并止于工程末尾。可直接调整起止时间。')}
   checked={composer.ranged} onChange={composer.setRanged} disabled={locked||busy} telemetry="markers.compose.range"/>}
  {!useStudioFeatures().comments&&<MarkerKeepSwitch checked={composer.keep} onChange={composer.setKeep} disabled={locked||busy||policyLocked} telemetry="markers.compose.keep"/>}
 </span>;
}

function NoteRange({composer,locked}:{composer:Composer;locked:boolean}){
 const [focused,setFocused]=useState<{field:'start'|'end';edited:boolean}>();
 useEffect(()=>{if(!composer.ranged)setFocused(undefined);},[composer.ranged]);
 const range=composer.range;if(!range?.enabled)return null;
 const display=(value:string,field:'start'|'end')=>focused?.field===field&&focused.edited||value.trim()===''||!Number.isFinite(Number(value))?value:String(Number(Number(value).toFixed(4)));
 return <div className="studio-note-range" role="group" aria-label={composer.text('标记时间范围')}>
  <label><span>{composer.text('开始时间')}</span><Input type="number" step="any" min={0} max={Number.isFinite(range.maximum)?range.maximum:undefined} aria-label={composer.text('AI 标记范围开始时间')} data-telemetry-id="markers.compose.start" value={display(range.start,'start')} disabled={locked||composer.busy} onFocus={()=>setFocused({field:'start',edited:false})} onBlur={()=>setFocused(undefined)} onChange={event=>{setFocused({field:'start',edited:true});range.setStart(event.target.value);}} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void composer.send();}}}/><small>s</small></label>
  <span aria-hidden="true">–</span>
  <label><span>{composer.text('结束时间')}</span><Input type="number" step="any" min={0} max={Number.isFinite(range.maximum)?range.maximum:undefined} aria-label={composer.text('AI 标记范围结束时间')} data-telemetry-id="markers.compose.end" value={display(range.end,'end')} disabled={locked||composer.busy} onFocus={()=>setFocused({field:'end',edited:false})} onBlur={()=>setFocused(undefined)} onChange={event=>{setFocused({field:'end',edited:true});range.setEnd(event.target.value);}} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void composer.send();}}}/><small>s</small></label>
 </div>;
}

/** New and saved point notes share their fields, layout and attachment controls. */
export function PointNoteBody({composer,number,color,types,onTypeChange,locked,onCancel,onDelete,access,bodyRef,children,timed=true,deleteLabel,policyLocked=false,pro=false,header,options,deleteDisabled=false,deleteLocked=locked}:TypeProps&{
 composer:Composer;number?:number;color:string;locked:boolean;onCancel():void;onDelete?():void|Promise<void>;access?:MarkerAttachmentAccess;bodyRef?:Ref<HTMLDivElement>;children?:ReactNode;timed?:boolean;deleteLabel?:string;policyLocked?:boolean;pro?:boolean;header?:ReactNode;options?:ReactNode;deleteDisabled?:boolean;
 /** Deleting can stay open when the text cannot be changed (a product owner removing a comment). */
 deleteLocked?:boolean;
}){
 const {attachments,setAttachments,drafts,busy}=composer,comments=Boolean(useStudioFeatures().comments);
 return <><MarkerNoteSurface ref={bodyRef} className="studio-point-note-body"
  onDragOver={event=>{if(Array.from(event.dataTransfer.types).includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=locked?'none':'copy';}}}
  onDrop={event=>{if(!event.dataTransfer.files.length||comments)return;event.preventDefault();void composer.add(Array.from(event.dataTransfer.files));}}>
  {children}
  <MarkerNoteNumber className="studio-point-note-number" number={number}/>
  <div className="studio-agent-field">
   {header}
   {attachments.length>0&&<MarkerAttachmentStrip items={attachments} {...access} disabled={busy} remove={index=>setAttachments(drafts.current.filter((_,at)=>at!==index))}/>}
   <NoteField composer={composer} locked={locked} onCancel={onCancel} autoFocus label={pro?'拆分需求':comments?'评论':'AI 标记评论'} placeholder={composer.text(pro?'希望将这里拆成哪些可编辑图层？':comments?'写下对这里的评论，回车发布':'写下这里要改的地方，回车保存')}/>
  </div>
  <div className="studio-point-note-controls">
   {types&&onTypeChange&&<MarkerTypePicker color={color} types={types} disabled={locked||busy} onChange={onTypeChange} telemetry="markers.compose.type"/>}
   {options}
   {!pro&&<NoteOptions composer={composer} locked={locked} timed={timed} policyLocked={policyLocked}/>}
   <span className="studio-note-tools"><NoteActions composer={composer} locked={locked} deleteLocked={deleteLocked} pro={pro} deleteDisabled={deleteDisabled} deleteLabel={deleteLabel} onDelete={onDelete??(()=>{onCancel();composer.discard();})}/></span>
  </div>
  {!pro&&<NoteRange composer={composer} locked={locked}/>}
 </MarkerNoteSurface><NoteStatus composer={composer} locked={locked}/></>;
}
/** The type of the note being written: named types, and a switch that also becomes the type of the next note. */
type TypeProps={types?:Record<string,string>;onTypeChange?(color:string):void};

/** Leaving an untouched draft (focus moving outside the composer) drops it. */
const leaveEmpty=(composer:Composer,pending:PendingAnchor|undefined,cancel:()=>void)=>(event:React.FocusEvent<HTMLElement>)=>{
 const note=event.currentTarget,doc=note.ownerDocument;
 if(note.contains(event.relatedTarget as Node|null))return;
 // Switching apps or tabs blurs the window while the field still owns DOM focus.
 if(!event.relatedTarget&&!doc.hasFocus()&&note.contains(doc.activeElement))return;
 if(composer.range?.owner&&(event.relatedTarget as Element|null)?.getAttribute?.('data-marker-range-draft')===composer.range.owner)return;
 if(pending&&composer.empty&&!composer.busy)cancel();
};

/** To Agent, under the picture: one glass bar holding the pick key and the note.
 * Clicking into the note starts it at the current moment (it appears on the timeline
 * at once) and the note widens over the key; pressing the key widens it over the
 * note, carrying the picking hint. A note for a picked place is written on the
 * picture instead. */
export function AgentInput({locked,pointing,onPointingChange,pending,onCancelPending,onActivate,submit,timeLabel,access,showPointShortcut=true,upcoming,focusRequest,types,onTypeChange}:ComposerProps&TypeProps&{
 /** Changing the value focuses the row (a note started from the toolbar or a shortcut). */
 focusRequest?:number;
 pointing:boolean;
 onPointingChange(active:boolean):void;
 /** Starts a note at the current moment. */
 onActivate():void;
 timeLabel:ReactNode;
 showPointShortcut?:boolean;
 /** The number and colour the next marker will have. */
 upcoming:{number:number;color:string};
}){
 const [focused,setFocused]=useState(false);
 const comments=Boolean(useStudioFeatures().comments);
 const pair=useRef<HTMLDivElement>(null);
 const own=pending&&pending.x===undefined&&!pending.timelineAnchor?pending:undefined;
 const shortcuts=useStudioShortcutBindings(),pointKey=shortcutKeyLabel(shortcutKeys('pointMarker',shortcuts)[0]);
 const composer=useComposer({locked,range:own?{start:own.time}:undefined,submit:async note=>{
  // Release the initiating control before the busy render disables it: disabled
  // controls do not consistently blur or report the lost focus to React.
  const node=pair.current,active=node?.ownerDocument.activeElement;
  if(active instanceof HTMLElement&&node?.contains(active))active.blur();
  await submit(note);
  setFocused(false);
 }}),{text,attachments,setAttachments,drafts,busy,empty,add}=composer;
 useEffect(()=>{if(focusRequest)focusNote(composer.field.current);},[focusRequest]);
 // A note for a place on the picture is written there; the row stays at rest.
 const elsewhere=Boolean(pending&&(pending.x!==undefined||pending.timelineAnchor));
 useEffect(()=>{composer.setKeep(false);composer.range?.reset();},[own?.number,own?.time]);
 const elsewhereText=text(comments?(pending?.timelineAnchor?'正在时间线上写评论':'正在画面上写评论'):(pending?.timelineAnchor?'正在时间线上写修改要求':'正在画面上写修改要求'));
 const state=own||focused||!empty?'open':'rest';
 // a moment with no place on the picture: its thread leaves from a lit dot under the bar
 useTimelineLink(Boolean(own)&&!locked,pair,draftMark,{under:true,delay:.08});
 // Two bubbles side by side: picking a place on the left, the note on the right. Only the
 // note bubble opens on hover, so the pick key stays where the pointer found it. A placed
 // point is still the pick key's work until its note is saved or dropped, so the key keeps
 // the whole bar, lit, while that note is written on the picture.
 const held=!pointing&&elsewhere;
 // The bar, but for the pick key and its own controls, is the note's field: a press
 // anywhere else in it writes, keeping the caret where it was if the note is already open.
 const writeHere=(event:React.MouseEvent<HTMLDivElement>)=>{
  if(event.button!==0||locked||pointing||elsewhere)return;
  if((event.target as Element).closest('.studio-agent-point-bubble,button,a,input,textarea,select,label,[role="button"],[role="radio"],[contenteditable="true"]'))return;
  const node=composer.field.current;if(!node||node.disabled)return;
  event.preventDefault();
  if(node.ownerDocument.activeElement===node)return;
  node.focus();const end=node.value.length;node.setSelectionRange(end,end);
 };
 return <div ref={pair} className="studio-agent-pair" data-mh-ui-glass="default" data-state={state} data-pointing={pointing||held||undefined} onMouseDown={writeHere}>
  {/* Picking widens this key over the note bubble; writing widens the note over the key. */}
  <div className="studio-agent-point-bubble">
   <Button type="button" variant="ghost" size="sm" className="studio-agent-point" data-quick-start-anchor="pick" data-mh-ui-glass="edge" data-telemetry-id="markers.point" aria-pressed={pointing} data-held={held||undefined}
    disabled={locked} aria-keyshortcuts={showPointShortcut?shortcutAria('pointMarker',shortcuts):undefined}
    title={showPointShortcut?text('{0}（{1}）',[text('点选标记'),pointKey]):text('点选标记')} onClick={()=>onPointingChange(!pointing)}>
    <svg className="studio-agent-point-glyph" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M1.5 6V1.5H6M14.5 10v4.5H10"/><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/></svg>
    {pointing?<span key="pointing" className="studio-agent-point-hint studio-agent-point-guide" role="status"><strong>{text('点击')}</strong>{text('画面可标记，')}<strong>{text('按住并拖动')}</strong>{text('可')}<strong>{text('框选')}</strong>{text('画面标记，')}<span className="studio-agent-point-exit">{text('按')}<kbd>Esc</kbd>{text('退出')}</span></span>
     :held?<span key="held" className="studio-agent-point-hint" role="status">{elsewhereText}<kbd>Esc</kbd>{text('取消')}</span>
     :<><span>{text('点选标记')}</span>{showPointShortcut&&<kbd>{pointKey}</kbd>}</>}
   </Button>
  </div>
  <div className="studio-agent-input" data-quick-start-anchor="write" data-state={state} data-pending={own?'':undefined} data-focused={focused||undefined} data-busy={busy||undefined}
   onBlur={leaveEmpty(composer,own,onCancelPending)}
   onDragOver={event=>{if(Array.from(event.dataTransfer.types).includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=locked?'none':'copy';}}}
   onDrop={event=>{if(!event.dataTransfer.files.length||comments)return;event.preventDefault();if(!own)onActivate();void add(Array.from(event.dataTransfer.files));}}>
   <span className="studio-agent-to" aria-hidden="true">{comments?'COMMENT':'TO AGENT'}</span>
   {own&&<span className="studio-agent-draft" aria-hidden="true"><MarkerCard size="lane" number={own.number} color={own.color}/></span>}
   <div className="studio-agent-field" data-rest-hint={own||elsewhere?undefined:text(comments?'写评论':'写下要改的地方')}>
    {attachments.length>0&&<MarkerAttachmentStrip items={attachments} {...access} disabled={busy} remove={index=>setAttachments(drafts.current.filter((_,at)=>at!==index))}/>}
    {!elsewhere&&<NoteField composer={composer} locked={locked} onCancel={onCancelPending}
     placeholder={comments?(own?text('写下对这一刻的评论，回车发布'):text('写下评论，回车发布 · 先按「点选标记」可以指到画面上')):own?text('写下这一刻要改的地方，回车保存'):text('写下要改的地方，回车保存 · 先按「点选标记」可以指到画面上')}
     onFocus={()=>{setFocused(true);if(!own&&!locked)onActivate();}} onBlur={()=>setFocused(false)}/>}
    {elsewhere&&<span className="studio-agent-elsewhere">{elsewhereText}</span>}
    <i className="studio-agent-caret" data-agent-caret="" data-hidden={!empty||focused||elsewhere||undefined} aria-hidden="true"/>
   </div>
   {own&&types&&onTypeChange&&<MarkerTypePicker color={own.color} types={types} disabled={locked||busy} onChange={onTypeChange} telemetry="markers.compose.type"/>}
   <div className="studio-agent-timing"><span className="studio-agent-time">{timeLabel}</span>{own&&<NoteOptions composer={composer} locked={locked}/>}</div>
   {!elsewhere&&<NoteActions composer={composer} locked={locked} onDelete={()=>{onCancelPending();composer.discard();}}/>}
   {own&&<NoteRange composer={composer} locked={locked}/>}
   <NoteStatus composer={composer} locked={locked}/>
  </div>
 </div>;
}

/** A note for a place on the picture, written where the place is: the marker
 * card opens into this, its tip still on the point, and a thread runs from the point
 * to its moment on the timeline. */
export function PointNote({locked,pending,onCancelPending,submit,access,types,onTypeChange}:ComposerProps&TypeProps&{pending:PendingAnchor}){
 const composer=useComposer({locked,submit,range:{start:pending.time}});
 const element=useRef<MarkerNoteHandle>(null),body=useRef<HTMLDivElement>(null),point=useRef<HTMLElement|null>(null);
 // the note stands in the point's own (zero-sized) box
 useLayoutEffect(()=>{point.current=element.current?.element?.parentElement??null;},[]);
 useTimelineLink(!locked,point,draftMark,{glass:body,delay:.45});
 // Keep focus inside the draft when clicking a label or blank space in the note.
 return <MarkerNote ref={element} color={pending.color} close={onCancelPending} tabIndex={-1} onBlur={leaveEmpty(composer,pending,onCancelPending)}>
  <PointNoteBody composer={composer} number={pending.number} color={pending.color} types={types} onTypeChange={onTypeChange} locked={locked} onCancel={onCancelPending} access={access} bodyRef={body}/>
 </MarkerNote>;
}
