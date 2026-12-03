import {MarkerNoteNumber,MarkerNoteSurface} from '@motionharness/ui/marker';
import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode,type Ref} from 'react';
import {Button} from '@motionharness/ui/button';
import {Checkbox} from '@motionharness/ui/checkbox';
import type {MarkerSketch,ProEditIntent} from '@motionharness/sdk';
import {CornerDownLeft,Trash2} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import type {MarkerAttachmentDraft} from '../../studio/marker-attachments.js';
import {savedMarkerAttachments} from '../../studio/marker-attachments.js';
import {useMarkerAttachments} from '../../studio/useMarkerAttachments.js';
import {MarkerAttachmentFeedback} from '../markers/MarkerAttachmentFeedback.js';
import {MarkerAttachmentPicker,MarkerAttachmentStrip,type MarkerAttachmentAccess} from '../timeline/MarkerAttachments.js';
import {MarkerCard} from '../markers/MarkerCard.js';
import {MarkerTypePicker} from '../markers/MarkerTypePicker.js';
import {MarkerKeepSwitch} from '../markers/MarkerKeepSwitch.js';
import {collapseUndoSelection} from '../markers/text-undo.js';
import {MarkerOption} from '../markers/MarkerOption.js';
import {MarkerSketchToolbar,PickReticleGlyph,SketchExitButton} from '../markers/MarkerSketchToolbar.js';
import {ConfirmStrip} from '@motionharness/ui/confirm';
import {Kbd} from '@motionharness/ui/kbd';
import type {MarkerSketchController} from '../../studio/useMarkerSketch.js';
import {useTimelineLink,draftMark} from './useTimelineLink.js';
import {MarkerNote,type MarkerNoteHandle} from '../markers/MarkerNote.js';
import {useMarkerRangeEditor,type MarkerRangeEditor} from '../../studio/marker-range.js';
import {Input} from '@motionharness/ui/input';
import {shortcutAria,shortcutKeyLabel,shortcutKeys,useStudioShortcutBindings} from '../../studio/shortcut-bindings.js';
import {useStudioFeatures,type StudioCommentAuthor} from '../../studio/studio-features.js';
import {markerColor} from '../timeline/TimeMarkerLane.js';

/** Review comments: who wrote one, shown where the comment is read or edited. */
export function CommentAuthor({author}:{author?:StudioCommentAuthor}){
 if(!author)return null;
 return <span className="studio-comment-author">{author.avatar?<img src={author.avatar} alt="" referrerPolicy="no-referrer"/>:<i aria-hidden="true">{Array.from(author.name.trim())[0]??'?'}</i>}<b>{author.name}</b></span>;
}

export type ProControlKey = NonNullable<ProEditIntent['controls']>[number];
export const PRO_CONTROL_CHOICES = [
 ['content','文字与图片','Text and images'],
 ['transform','位置与大小','Position and size'],
 ['appearance','颜色与外观','Color and appearance'],
 ['animation','时间与动画','Timing and animation'],
] as const;

export function ProControlOptions({controls,onChange,disabled}:{controls:readonly ProControlKey[];onChange(next:ProControlKey[]):void;disabled?:boolean}){
 const {locale}=useStudioI18n();
 return <div className="studio-pro-controls" role="group" aria-label={locale==='en'?'Editable dimensions':'可编辑维度'}>
  {PRO_CONTROL_CHOICES.map(([value,zhLabel,enLabel])=><label key={value} className="studio-marker-option" data-disabled={disabled||undefined}>
   <Checkbox data-telemetry-id={`markers.compose.pro-control.${value}`} checked={controls.includes(value)} disabled={disabled} onCheckedChange={checked=>onChange(checked?[...controls,value]:controls.filter(item=>item!==value))}/>
   <span>{locale==='en'?enLabel:zhLabel}</span>
  </label>)}
 </div>;
}

export type AgentNote={notes:string;attachments:MarkerAttachmentDraft[];start?:number;duration?:number;onResolve?:'keep'|'delete';sketch?:MarkerSketch;color?:string;proControls?:readonly ProControlKey[]};
/** A note being written: its moment, its number-to-be and colour, and, for a
 * point on the picture, where it points. It is shown as a marker but saved only
 * when the note is sent. */
export type PendingAnchor={time:number;number:number;color:string;x?:number;y?:number;width?:number;height?:number;sketch?:MarkerSketch;proSplit?:boolean;timelineAnchor?:{x:number;y:number}};

type ComposerProps={
 locked:boolean;
 /** The note this composer is writing, if any. */
 pending?:PendingAnchor;
 onCancelPending():void;
 submit(note:AgentNote):Promise<void>;
 access?:MarkerAttachmentAccess;
};

/** Text, attachments and sending, shared by the row and the card on the picture. */
export function useComposer({locked,submit,initial,editing=false,allowEmpty=false,range:rangeOptions}:Pick<ComposerProps,'locked'|'submit'>&{initial?:AgentNote;editing?:boolean;allowEmpty?:boolean;range?:{id?:string;start:number;maximum?:number}}){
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
  if(locked||sending.current||!attachmentState.ready()||!editing&&!allowEmpty&&!notes&&!drafts.current.length||!range.validate())return;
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
 return {text,value,setValue,range:rangeOptions?range:undefined,ranged:range.enabled,setRanged:range.setRanged,keep,setKeep,attachments,setAttachments,drafts,preparing,attachmentState,busy,error:error||text(range.error),field,add,send,discard,remove,empty:!value&&!attachments.length&&!allowEmpty,editing};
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

/** Top-row composer used while drawing a new sketch or editing an existing marker's sketch. */
function SketchComposerRow({
 locked,
 sketch,
 upcoming,
 types,
 onTypeChange,
 access,
 timeLabel,
 currentTime,
 proSplit = false,
 sketchTime,
 carriedNotes = '',
 carriedAttachments = [],
 onSubmitSketch,
 onRequestExit,
}: TypeProps & {
 locked: boolean;
 sketch: MarkerSketchController;
 upcoming: { number: number; color: string };
 access?: MarkerAttachmentAccess;
 timeLabel: ReactNode;
 currentTime: number;
 proSplit?: boolean;
 /** The moment the sketch was started on, already formatted. */
 sketchTime?: string;
 /** Words typed into the bar before marking began; a new sketch's note starts with them. */
 carriedNotes?: string;
 carriedAttachments?: MarkerAttachmentDraft[];
 onSubmitSketch(note: AgentNote): Promise<void>;
 onRequestExit(): void;
}) {
 const comments = Boolean(useStudioFeatures().comments);
 const editing = sketch.editingMarker;
 const isPro = proSplit || editing?.intent?.kind === 'pro-edit';
 const [editColor, setEditColor] = useState(() => (editing ? markerColor(editing) : upcoming.color));
 const [proControls, setProControls] = useState<ProControlKey[]>(() =>
  editing?.intent?.kind === 'pro-edit' ? [...(editing.intent.controls ?? [])] : [],
 );
 useEffect(() => {
  setEditColor(editing ? markerColor(editing) : upcoming.color);
  setProControls(editing?.intent?.kind === 'pro-edit' ? [...(editing.intent.controls ?? [])] : []);
 }, [editing?.id, upcoming.color]);

 const initial: AgentNote | undefined = editing
  ? {
     notes: editing.notes ?? '',
     attachments: savedMarkerAttachments(editing.attachments),
     duration: editing.start === undefined || editing.end === undefined ? 0 : editing.end - editing.start,
     onResolve: editing.onResolve ?? 'keep',
    }
  : carriedNotes || carriedAttachments.length ? { notes: carriedNotes, attachments: carriedAttachments } : undefined;

 const composer = useComposer({
  locked,
  editing: Boolean(editing),
  allowEmpty: true,
  initial,
  range: isPro
   ? undefined
   : editing
    ? editing.start !== undefined ? { id: editing.id, start: editing.start } : undefined
    : { start: sketch.startedAt ?? currentTime },
  submit: async note => {
   const items = sketch.finalizeItems();
   const nextSketch = items.length ? { items } : undefined;
   if (!editing && !nextSketch && !note.notes.trim() && !note.attachments.length) return;
   await onSubmitSketch({
    ...note,
    color: editing ? editColor : upcoming.color,
    sketch: nextSketch,
    ...(isPro ? { proControls } : {}),
   });
  },
 });

 const { text, attachments, setAttachments, drafts, busy, add } = composer;
 const saveLatest = useRef(composer.send); saveLatest.current = composer.send;

 // Allow pressing Enter right after finishing a stroke (even without clicking into the textarea).
 useEffect(() => {
  const onKeyDown = (event: KeyboardEvent) => {
   if (event.defaultPrevented || event.isComposing || event.key !== 'Enter' || event.shiftKey) return;
   const target = event.target instanceof Element ? event.target : null;
   if (target?.closest('.studio-sketch-text-editor,textarea,input,button,[role="dialog"],[role="alertdialog"],[role="menu"]')) return;
   if (!sketch.hasContent && !editing) return;
   event.preventDefault();
   void saveLatest.current();
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
 }, [sketch.hasContent, editing]);

 const number = editing?.number ?? upcoming.number;
 const activeColor = editing ? editColor : upcoming.color;

 return <div
  className="studio-sketch-composer"
  data-marker-note-area=""
  data-studio-draft={sketch.dirty || !composer.empty ? 'true' : undefined}
  onDragOver={event => {
   if (Array.from(event.dataTransfer.types).includes('Files')) {
    event.preventDefault();
    event.dataTransfer.dropEffect = locked ? 'none' : 'copy';
   }
  }}
  onDrop={event => {
   if (!event.dataTransfer.files.length || comments) return;
   event.preventDefault();
   void add(Array.from(event.dataTransfer.files));
  }}
 >
  <div className="studio-sketch-composer-main">
   <span className="studio-agent-draft" aria-hidden="true"><MarkerCard size="lane" number={number} color={isPro ? 'var(--studio-orange)' : activeColor}/></span>
   <div className="studio-agent-field">
    {attachments.length > 0 && <MarkerAttachmentStrip items={attachments} {...access} disabled={busy} remove={index => setAttachments(drafts.current.filter((_, at) => at !== index))}/>}
    <NoteField
     composer={composer}
     locked={locked}
     onCancel={onRequestExit}
     label={isPro ? '拆分需求' : comments ? '评论' : 'AI 标记评论'}
     placeholder={text(isPro ? '补充拆分说明（可选），回车确认' : comments ? '补充说明（可选），回车发布' : '补充修改要求（可选），回车保存')}
    />
   </div>
   <div className="studio-sketch-composer-side">
    {!isPro && types && onTypeChange && <MarkerTypePicker
     color={activeColor}
     types={types}
     disabled={locked || busy}
     onChange={next => { if (editing) setEditColor(next); else onTypeChange(next); }}
     telemetry="markers.compose.type"
    />}
    <span className="studio-agent-time" title={sketchTime ? text('笔迹画在这一刻，保存时标记也落在这里') : undefined}>{sketchTime ? text('画于 {0}', [sketchTime]) : timeLabel}</span>
    {!isPro && <NoteOptions composer={composer} locked={locked} timed={editing ? editing.start !== undefined : true}/>}
    <NoteActions
     composer={composer}
     locked={locked}
     pro={isPro}
     deleteLabel={editing ? '取消笔迹编辑' : '放弃标记'}
     onDelete={onRequestExit}
    />
   </div>
  </div>
  {isPro && <ProControlOptions controls={proControls} onChange={setProControls} disabled={locked || busy}/>}
  {!isPro && <NoteRange composer={composer} locked={locked}/>}
  {(sketch.limitNotice || composer.error || composer.preparing || composer.attachmentState.error) && (
   sketch.limitNotice && !composer.error && !composer.attachmentState.error
    ? <p className="studio-agent-status" role="status">{text(sketch.limitNotice)}</p>
    : <NoteStatus composer={composer} locked={locked}/>
  )}
 </div>;
}

/** To Agent, under the picture: one glass bar holding the pick key and the note.
 * When Pick Marker (or Sketch Editing / Pro Split) is active, it becomes a stable
 * two-row panel: guidance or note composer on top, Pick/Box + Sketch toolbar below. */
export function AgentInput({locked,pointing,onPointingChange,pending,onCancelPending,onActivate,submit,timeLabel,currentTime=0,access,showPointShortcut=true,upcoming,focusRequest,types,onTypeChange,sketch,sketchTime,proSplit=false,onSubmitSketch,onCancelSketch}:ComposerProps&TypeProps&{
 /** Changing the value focuses the row (a note started from the toolbar or a shortcut). */
 focusRequest?:number;
 pointing:boolean;
 onPointingChange(active:boolean):void;
 /** Starts a note at the current moment. */
 onActivate():void;
 timeLabel:ReactNode;
 currentTime?:number;
 showPointShortcut?:boolean;
 /** The number and colour the next marker will have. */
 upcoming:{number:number;color:string};
 /** Optional sketch controller enabling the two-row Pick + Draw toolbar. */
 sketch?:MarkerSketchController;
 /** When the sketch being drawn was started, formatted for display. */
 sketchTime?:string;
 /** Active when marking choices in Pro Split mode. */
 proSplit?:boolean;
 onSubmitSketch?(note:AgentNote):Promise<void>;
 onCancelSketch?():void;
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
 const held=!pointing&&elsewhere;

 const sketchPanel=Boolean(sketch&&(pointing||sketch.editingMarker||proSplit));
 // Whatever is drawn is this note's: the note row shows as long as anything is.
 const showSketchComposer=Boolean(sketchPanel&&sketch&&(sketch.editingMarker||sketch.hasContent));
 const mode=!sketchPanel||!sketch?'note':sketch.exitRequest?'confirm':showSketchComposer?'composing':'marking';

 const doExitSketch=()=>{
  if(onCancelSketch)onCancelSketch();
  else{sketch?.reset('pick');onPointingChange(false);}
 };
 const requestExitSketch=()=>{
  if(sketch?.textEditor){sketch.cancelText();return;}
  sketch?.requestExit(doExitSketch);
 };
 // Words and files put into the bar move into the sketch's note; once that note is saved they are spent.
 const submitSketch=onSubmitSketch&&(async(note:AgentNote)=>{
  const carried=Boolean(sketch&&!sketch.editingMarker&&(composer.value||composer.drafts.current.length));
  await onSubmitSketch(note);
  if(!carried)return;
  composer.setValue('');composer.setAttachments([]);
  if(own)onCancelPending();
 });

 // One bar throughout: its width follows CSS; its height, which CSS cannot animate to
 // and from auto, is carried across a change of mode on the same curve.
 const morph=useRef<{height:number;mode:string;running?:Animation}>({height:0,mode});
 // The resting height follows the bar's content without a layout read on every render.
 useLayoutEffect(()=>{
  const node=pair.current;if(!node)return;
  morph.current.height=node.getBoundingClientRect().height;
  const view=node.ownerDocument.defaultView;if(!view?.ResizeObserver)return;
  const observer=new view.ResizeObserver(()=>{if(!morph.current.running)morph.current.height=node.getBoundingClientRect().height;});
  observer.observe(node);return()=>observer.disconnect();
 },[]);
 // Only a change of mode morphs the bar: from where it stands now (mid-animation included)
 // to its natural height, measured once the previous animation is cancelled.
 useLayoutEffect(()=>{
  const node=pair.current,last=morph.current;if(!node||last.mode===mode)return;
  last.mode=mode;
  const from=last.running?node.getBoundingClientRect().height:last.height;
  last.running?.cancel();last.running=undefined;delete node.dataset.morphing;
  const to=node.getBoundingClientRect().height;last.height=to;
  if(!from||Math.abs(from-to)<1||typeof node.animate!=='function'||node.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
  node.dataset.morphing='';
  const running=node.animate([{height:`${from}px`},{height:`${to}px`}],{duration:mode==='note'?240:340,easing:'cubic-bezier(.2,.8,.2,1)'});
  last.running=running;
  const settle=()=>{if(last.running!==running)return;last.running=undefined;delete node.dataset.morphing;last.height=node.getBoundingClientRect().height;};
  running.onfinish=settle;running.oncancel=settle;
 },[mode]);

 // The pick key carries into marking: it travels from its place in the bar into the
 // toolbar's first slot, on the bar's own curve, rather than fading out and in.
 const pickKey=useRef<{rect?:DOMRect;mode:string}>({mode});
 useLayoutEffect(()=>{
  const node=pair.current,last=pickKey.current;if(!node)return;
  const entering=last.mode==='note'&&mode==='marking',from=last.rect;
  last.mode=mode;last.rect=mode==='note'?node.querySelector('.studio-agent-point')?.getBoundingClientRect():undefined;
  if(!entering||!from?.width)return;
  const key=node.querySelector<HTMLElement>('.studio-sketch-pick-btn');
  if(!key||typeof key.animate!=='function'||node.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
  const to=key.getBoundingClientRect();if(!to.width)return;
  key.animate([{transform:`translate(${from.left-to.left}px,${from.top-to.top}px)`,transformOrigin:'0 0'},{transform:'none',transformOrigin:'0 0'}],{duration:340,easing:'cubic-bezier(.2,.8,.2,1)'});
 },[mode]);

 // Handle Escape globally while the two-row marking/sketch panel is active.
 useEffect(()=>{
  if(!sketchPanel||!sketch)return;
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.defaultPrevented||event.key!=='Escape')return;
   if(sketch.exitRequest){event.preventDefault();event.stopPropagation();sketch.resolveExit(false);return;}
   const target=event.target instanceof Element?event.target:null;
   if(target?.closest('.studio-sketch-text-editor,[role="dialog"],[role="alertdialog"],[role="menu"]'))return;
   if(elsewhere&&sketch.tool==='pick'&&!sketch.editingMarker)return;
   event.preventDefault();
   event.stopPropagation();
   requestExitSketch();
  };
  window.addEventListener('keydown',onKeyDown,true);
  return()=>window.removeEventListener('keydown',onKeyDown,true);
 },[sketchPanel,sketch?.dirty,sketch?.tool,sketch?.editingMarker,sketch?.textEditor,sketch?.exitRequest,elsewhere]);

 const writeHere=(event:React.MouseEvent<HTMLDivElement>)=>{
  if(event.button!==0||locked||pointing||elsewhere||sketchPanel)return;
  if((event.target as Element).closest('.studio-agent-point-bubble,button,a,input,textarea,select,label,[role="button"],[role="radio"],[contenteditable="true"]'))return;
  const node=composer.field.current;if(!node||node.disabled)return;
  event.preventDefault();
  if(node.ownerDocument.activeElement===node)return;
  node.focus();const end=node.value.length;node.setSelectionRange(end,end);
 };

 if(sketchPanel&&sketch){
  const drawHint=sketch.tool==='text'
   ?<><strong>{text('点击画面')}</strong>{text('输入标注文字，按 ')}<Kbd tone="accent">Enter</Kbd>{text(' 确认文字，')}<span className="studio-agent-point-exit">{text('按')}<Kbd tone="accent">Esc</Kbd>{text('退出')}</span></>
   :sketch.tool==='eraser'
    ?<><strong>{text('点击或划过')}</strong>{text('笔迹即可擦除，支持 ')}<Kbd tone="accent">⌘Z</Kbd>{text(' 撤销，')}<span className="studio-agent-point-exit">{text('按')}<Kbd tone="accent">Esc</Kbd>{text('退出')}</span></>
    :<><strong>{text('按住拖动')}</strong>{text('在画面上绘制，可随时换色叠加多笔，')}<span className="studio-agent-point-exit">{text('按')}<Kbd tone="accent">Esc</Kbd>{text('退出')}</span></>;
  const pickHint=proSplit
   ?<><strong>{text('点击')}</strong>{text('或')}<strong>{text('框选')}</strong>{text('画面选择拆分内容，或切换右侧工具写画圈选，')}<span className="studio-agent-point-exit">{text('按')}<Kbd tone="accent">Esc</Kbd>{text('退出')}</span></>
   :<><strong>{text('点击')}</strong>{text('画面可标记，')}<strong>{text('按住并拖动')}</strong>{text('可')}<strong>{text('框选')}</strong>{text('画面标记，')}<span className="studio-agent-point-exit">{text('按')}<Kbd tone="accent">Esc</Kbd>{text('退出')}</span></>;

  const strokes=sketch.items.length+(sketch.textEditor?.text.trim()?1:0);
  const hintKey=elsewhere&&sketch.tool==='pick'?'elsewhere':sketch.tool;
  return <div ref={pair} className="studio-agent-pair studio-agent-pair-sketch" data-mh-ui-glass="default" data-pointing="" data-sketch-panel="" data-mode={mode} data-sketch-composing={showSketchComposer||undefined}>
   <div className="studio-sketch-top">
    <div className="studio-sketch-slot" data-covered={sketch.exitRequest||undefined} inert={sketch.exitRequest||undefined}>
     {showSketchComposer&&submitSketch
      ?<SketchComposerRow
        key={sketch.editingMarker?.id??'new-sketch'}
        locked={locked}
        sketch={sketch}
        upcoming={upcoming}
        types={types}
        onTypeChange={onTypeChange}
        access={access}
        timeLabel={timeLabel}
        currentTime={currentTime}
        proSplit={proSplit}
        sketchTime={sketchTime}
        carriedNotes={composer.value}
        carriedAttachments={composer.drafts.current}
        onSubmitSketch={submitSketch}
        onRequestExit={requestExitSketch}
       />
      :<div key={hintKey} className="studio-sketch-hint-bar" role="status">
        <PickReticleGlyph className="studio-sketch-hint-glyph"/>
        {elsewhere&&sketch.tool==='pick'
         ?<span className="studio-agent-point-hint">{elsewhereText}<Kbd tone="accent">Esc</Kbd>{text('取消')}</span>
         :<span className="studio-agent-point-hint studio-agent-point-guide">{sketch.tool==='pick'?pickHint:drawHint}</span>}
       </div>}
    </div>
    {sketch.exitRequest&&<ConfirmStrip
     className="studio-sketch-confirm"
     message={sketch.editingMarker?text('放弃对这条标记的修改？'):strokes>0?text('还有 {0} 处笔迹未保存，继续将清空',[String(strokes)]):text('还有未保存的笔迹，继续将清空')}
     cancelLabel={text('继续编辑')}
     confirmLabel={text('放弃')}
     cancelTelemetryId="markers.sketch.discard.keep"
     confirmTelemetryId="markers.sketch.discard.confirm"
     onCancel={()=>sketch.resolveExit(false)}
     onConfirm={()=>sketch.resolveExit(true)}
    />}
    <SketchExitButton locked={locked||sketch.exitRequest} onExit={requestExitSketch}/>
   </div>
   <div className="studio-sketch-bottom" inert={sketch.exitRequest||undefined}>
    <MarkerSketchToolbar sketch={sketch} locked={locked} allowPick={!sketch.editingMarker}/>
   </div>
  </div>;
 }

 return <div ref={pair} className="studio-agent-pair" data-mh-ui-glass="default" data-state={state} data-pointing={pointing||held||undefined} onMouseDown={writeHere}>
  {/* Picking widens this key over the note bubble; writing widens the note over the key. */}
  <div className="studio-agent-point-bubble">
   <Button type="button" variant="ghost" size="sm" className="studio-agent-point" data-quick-start-anchor="pick" data-mh-ui-glass="edge" data-telemetry-id="markers.point" aria-pressed={pointing} data-held={held||undefined}
    disabled={locked} aria-keyshortcuts={showPointShortcut?shortcutAria('pointMarker',shortcuts):undefined}
    title={showPointShortcut?text('{0}（{1}）',[text('点选标记'),pointKey]):text('点选标记')} onClick={event=>{pickKey.current.rect=event.currentTarget.getBoundingClientRect();onPointingChange(!pointing);}}>
    <PickReticleGlyph className="studio-agent-point-glyph"/>
    {pointing?<span key="pointing" className="studio-agent-point-hint studio-agent-point-guide" role="status"><strong>{text('点击')}</strong>{text('画面可标记，')}<strong>{text('按住并拖动')}</strong>{text('可')}<strong>{text('框选')}</strong>{text('画面标记，')}<span className="studio-agent-point-exit">{text('按')}<Kbd tone="accent">Esc</Kbd>{text('退出')}</span></span>
     :held?<span key="held" className="studio-agent-point-hint" role="status">{elsewhereText}<Kbd tone="accent">Esc</Kbd>{text('取消')}</span>
     :<><span>{text('点选标记')}</span>{showPointShortcut&&<Kbd>{pointKey}</Kbd>}</>}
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
 const isPro=Boolean(pending.proSplit);
 const [proControls,setProControls]=useState<ProControlKey[]>([]);
 const composer=useComposer({locked,allowEmpty:isPro,submit:note=>submit({...note,...(isPro?{proControls}:{})}),range:isPro?undefined:{start:pending.time}});
 const element=useRef<MarkerNoteHandle>(null),body=useRef<HTMLDivElement>(null),point=useRef<HTMLElement|null>(null);
 // the note stands in the point's own (zero-sized) box
 useLayoutEffect(()=>{point.current=element.current?.element?.parentElement??null;},[]);
 useTimelineLink(!locked,point,draftMark,{glass:body,delay:.45});
 // Keep focus inside the draft when clicking a label or blank space in the note.
 return <MarkerNote ref={element} color={isPro?'var(--studio-orange)':pending.color} close={onCancelPending} tabIndex={-1} onBlur={isPro?undefined:leaveEmpty(composer,pending,onCancelPending)}>
  <PointNoteBody composer={composer} pro={isPro} number={pending.number} color={isPro?'var(--studio-orange)':pending.color} types={isPro?undefined:types} onTypeChange={isPro?undefined:onTypeChange} locked={locked} onCancel={onCancelPending} access={access} bodyRef={body}
   options={isPro?<ProControlOptions controls={proControls} onChange={setProControls} disabled={locked||composer.busy}/>:undefined}/>
 </MarkerNote>;
}
