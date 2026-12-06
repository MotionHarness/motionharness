import {MarkerNoteSurface} from '@motionharness/ui/marker';
import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore,type CSSProperties,type ReactNode,type Ref} from 'react';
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
import type {MarkerSketchController,MarkerSketchNotesSnapshot} from '../../studio/useMarkerSketch.js';
import {useTimelineLink,draftMark,timelineMarkOf} from './useTimelineLink.js';
import {MarkerNote,type MarkerNoteHandle} from '../markers/MarkerNote.js';
import {useMarkerRangeEditor,type MarkerRangeEditor} from '../../studio/marker-range.js';
import {Input} from '@motionharness/ui/input';
import {shortcutAria,shortcutKeyLabel,shortcutKeys,useStudioShortcutBindings} from '../../studio/shortcut-bindings.js';
import {useStudioFeatures,type StudioCommentAuthor} from '../../studio/studio-features.js';
import {markerColor} from '../timeline/TimeMarkerLane.js';

const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_NOTES_SNAPSHOT: MarkerSketchNotesSnapshot = { value: '', historyNonce: 0 };
const GET_EMPTY_NOTES = () => EMPTY_NOTES_SNAPSHOT;
const stagger = (index: number): CSSProperties => ({ '--stagger-i': index } as CSSProperties);

const PH_DECODE_POOL = {
 zh: '帧驭动态导演万千由你镜头图层时间曲线关键标记画笔',
 en: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
};
const PH_STATIC_CHAR = /^[\s，,。…·/（）()\-—]$/;

/** Slogan-style rolling character decode engine (zero React re-renders per frame via single rAF loop). */
function DecodeText({ text, active = true, animateOnMount = false, delayMs = 0, className }: {
 text: string;
 active?: boolean;
 animateOnMount?: boolean;
 delayMs?: number;
 className?: string;
}) {
 const { locale } = useStudioI18n();
 const root = useRef<HTMLSpanElement>(null);
 const prevText = useRef<string | undefined>(animateOnMount ? undefined : text);
 const chars = Array.from(text);

 useLayoutEffect(() => {
  const el = root.current;
  const changed = prevText.current !== text;
  prevText.current = text;
  if (!el || !changed || !active) {
   if (el) {
    el.querySelectorAll<HTMLElement>('.studio-ph-char').forEach(node => {
     node.textContent = node.dataset.c ?? '';
     delete node.dataset.state;
    });
   }
   return;
  }
  const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return;

  const nodes = Array.from(el.querySelectorAll<HTMLElement>('.studio-ph-char'));
  const pool = locale === 'en' ? PH_DECODE_POOL.en : PH_DECODE_POOL.zh;
  const started = performance.now() + delayMs;
  const stepMs = 36;
  const steps = 3;
  const staggerMs = 16;
  const totalDuration = nodes.length * staggerMs + steps * stepMs + 24;
  let frame = 0;

  if (delayMs > 0) {
   for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!PH_STATIC_CHAR.test(node.dataset.c ?? '')) node.dataset.state = 'pending';
   }
  }

  const tick = (now: number) => {
   const elapsed = now - started;
   if (elapsed < 0) {
    frame = requestAnimationFrame(tick);
    return;
   }
   let allDone = true;
   for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const finalChar = node.dataset.c ?? '';
    const charAt = i * staggerMs;
    if (PH_STATIC_CHAR.test(finalChar)) {
     node.textContent = finalChar;
     node.dataset.state = 'set';
     continue;
    }
    if (elapsed < charAt) {
     allDone = false;
     node.dataset.state = 'pending';
     node.textContent = pool[(i * 7 + 3) % pool.length];
    } else if (elapsed < charAt + steps * stepMs) {
     allDone = false;
     const step = Math.floor((elapsed - charAt) / stepMs);
     node.dataset.state = 'scramble';
     node.textContent = pool[(i * 11 + step * 5 + finalChar.charCodeAt(0)) % pool.length];
    } else if (node.dataset.state !== 'set') {
     node.textContent = finalChar;
     node.dataset.state = 'set';
    }
   }
   if (!allDone && elapsed < totalDuration) {
    frame = requestAnimationFrame(tick);
   }
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
 }, [text, active, delayMs, locale]);

 return <span ref={root} className={className}>
  {chars.map((char, index) => <span key={index} className="studio-ph-char" data-c={char}>{char}</span>)}
 </span>;
}

/** Slogan-style rolling character decode overlay for placeholder transitions. */
function AnimatedPlaceholder({ text, visible, rest = false, animateOnMount = false, delayMs = 0 }: {
 text: string;
 visible: boolean;
 rest?: boolean;
 animateOnMount?: boolean;
 delayMs?: number;
}) {
 return <span className="studio-ph-overlay" data-hidden={!visible || undefined} data-rest={rest || undefined} aria-hidden="true">
  <DecodeText text={text} active={visible} animateOnMount={animateOnMount} delayMs={delayMs}/>
 </span>;
}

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

type NotesSetter = (next: string, options?: { discrete?: boolean; composing?: boolean; selection?: readonly [number, number]; prevSelection?: readonly [number, number] }) => void;

/** Text, attachments and sending, shared by the row and the card on the picture. */
export function useComposer({locked,submit,initial,editing=false,allowEmpty=false,range:rangeOptions,externalValue}:Pick<ComposerProps,'locked'|'submit'>&{initial?:AgentNote;editing?:boolean;allowEmpty?:boolean;range?:{id?:string;start:number;maximum?:number;duration?:number};externalValue?:{value:string;setValue:NotesSetter}}){
 const {text}=useStudioI18n();
 const [internalValue,setInternalValue]=useState(initial?.notes??'');
 const value=externalValue?externalValue.value:internalValue;
 const setValue:NotesSetter=externalValue?externalValue.setValue:(next:string)=>setInternalValue(next);
 const range=useMarkerRangeEditor(rangeOptions?{...rangeOptions,duration:rangeOptions.duration??initial?.duration}:undefined);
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
  try{await submit({notes,attachments:drafts.current,...(range.changedStart?{start:range.at}:{}),duration:range.duration,onResolve:keep?'keep':'delete'});if(!editing){setValue('',{discrete:true});setInternalValue('');attachmentState.reset();range.reset();setKeep(false);}}
  catch(cause){setError(text(cause instanceof Error?cause.message:String(cause)));}
  finally{sending.current=false;setBusy(false);}
 };
 const discard=()=>{setValue('',{discrete:true});setInternalValue('');attachmentState.reset();range.reset();setKeep(false);setError('');field.current?.blur();};
 const remove=async(operation:()=>void|Promise<void>)=>{
  if(locked||sending.current||preparing)return;
  sending.current=true;setBusy(true);setError('');
  try{await operation();}catch(cause){setError(text(cause instanceof Error?cause.message:String(cause)));}
  finally{sending.current=false;setBusy(false);}
 };
 return {text,value,internalValue,setInternalValue,setValue,range:rangeOptions?range:undefined,ranged:range.enabled,setRanged:range.setRanged,keep,setKeep,attachments,setAttachments,drafts,preparing,attachmentState,busy,error:error||text(range.error),field,add,send,discard,remove,empty:!value&&!attachments.length&&!allowEmpty,editing};
}
export type PointNoteComposer=Omit<ReturnType<typeof useComposer>,'add'|'send'|'remove'|'range'|'internalValue'|'setInternalValue'>&{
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
 let frames=0,menu=false,raf=0,cancelled=false;
 const attempt=()=>{
  if(cancelled||!node?.isConnected)return;
  if(node.ownerDocument.querySelector('[role="menu"]')&&frames++<40){menu=true;raf=requestAnimationFrame(attempt);return;}
  // the menu's last act, returning the focus, follows its removal: one frame more
  if(menu){menu=false;raf=requestAnimationFrame(attempt);return;}
  node.focus();const end=node.value.length;node.setSelectionRange(end,end);
 };
 attempt();
 return()=>{cancelled=true;if(raf)cancelAnimationFrame(raf);};
}

const DISCRETE_INPUT_TYPES=new Set(['insertFromPaste','insertFromPasteAsQuotation','insertFromDrop','insertReplacementText','deleteByCut','deleteByDrag','insertLineBreak','insertParagraph']);
function NoteField({composer,locked,placeholder,onCancel,onFocus,onBlur,autoFocus=false,label='写给 Agent 的修改要求',sketchNotes=false,sketchHistory}:{composer:Composer;locked:boolean;placeholder:string;onCancel():void;onFocus?():void;onBlur?():void;autoFocus?:boolean;label?:string;sketchNotes?:boolean;sketchHistory?:{sealNotesBurst():void;undo():boolean;redo():boolean;historyNonce:number;selection?:readonly [number,number]}}){
 const {text,value,setValue,field,add,send,busy}=composer,comments=useStudioFeatures().comments;
 const composing=useRef(false);
 const prevSelection=useRef<readonly [number,number]>([value.length,value.length]);
 const pendingDiscrete=useRef(false);
 const lastAppliedNonce=useRef(sketchHistory?.historyNonce??0);
 const sketchHistoryRef=useRef(sketchHistory);
 sketchHistoryRef.current=sketchHistory;
 useLayoutEffect(()=>{if(autoFocus)return focusNote(field.current);},[]);
 // Restore caret position after chronological sketch undo/redo.
 useLayoutEffect(()=>{
  if(!sketchNotes||!sketchHistory||sketchHistory.historyNonce===lastAppliedNonce.current)return;
  lastAppliedNonce.current=sketchHistory.historyNonce;
  const node=field.current;
  if(!node||!sketchHistory.selection)return;
  const [start,end]=sketchHistory.selection;
  const clampedStart=Math.max(0,Math.min(node.value.length,start));
  const clampedEnd=Math.max(0,Math.min(node.value.length,end));
  if(node.ownerDocument.activeElement===node){
   node.setSelectionRange(clampedStart,clampedEnd);
  }
  prevSelection.current=[clampedStart,clampedEnd];
 },[sketchNotes,sketchHistory?.historyNonce]);
 const captureSelection=()=>{
  const node=field.current;
  if(node)prevSelection.current=[node.selectionStart??node.value.length,node.selectionEnd??node.value.length];
 };
 // Attach native beforeinput listener so cut (deleteByCut), paste, and browser native historyUndo/historyRedo are reliably captured.
 useEffect(()=>{
  const node=field.current;
  if(!sketchNotes||!node)return;
  const onNativeBeforeInput=(event:InputEvent)=>{
   const inputType=event.inputType;
   if(inputType==='historyUndo'){event.preventDefault();sketchHistoryRef.current?.undo();return;}
   if(inputType==='historyRedo'){event.preventDefault();sketchHistoryRef.current?.redo();return;}
   prevSelection.current=[node.selectionStart??node.value.length,node.selectionEnd??node.value.length];
   pendingDiscrete.current=DISCRETE_INPUT_TYPES.has(inputType);
  };
  node.addEventListener('beforeinput',onNativeBeforeInput as EventListener);
  return()=>node.removeEventListener('beforeinput',onNativeBeforeInput as EventListener);
 },[sketchNotes]);
 return <textarea ref={field} rows={1} className="studio-agent-text" data-telemetry-id="markers.compose" data-sketch-notes={sketchNotes?'':undefined} aria-label={text(label)}
  placeholder={placeholder} value={value} disabled={locked||busy} spellCheck={false}
  onFocus={()=>{captureSelection();onFocus?.();}}
  onBlur={()=>{sketchHistory?.sealNotesBurst();onBlur?.();}}
  onSelect={sketchNotes?captureSelection:undefined}
  onCompositionStart={()=>{composing.current=true;captureSelection();sketchHistory?.sealNotesBurst();}}
  onCompositionEnd={()=>{composing.current=false;sketchHistory?.sealNotesBurst();}}
  onInput={sketchNotes?undefined:collapseUndoSelection}
  onChange={event=>{
   const nextSel:[number,number]=[event.target.selectionStart??event.target.value.length,event.target.selectionEnd??event.target.value.length];
   const discrete=pendingDiscrete.current;
   pendingDiscrete.current=false;
   if(sketchNotes){
    setValue(event.target.value,{composing:composing.current,discrete,selection:nextSel,prevSelection:prevSelection.current});
    prevSelection.current=nextSel;
   }else{
    setValue(event.target.value);
   }
  }}
  onPaste={event=>{const files=Array.from(event.clipboardData.files);if(files.length&&!comments){event.preventDefault();void add(files);}}}
  onKeyDown={event=>{
   if(event.nativeEvent.isComposing)return;
   if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();void send();}
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onCancel();field.current?.blur();}
  }}/>;
}
function NoteStatus({composer,locked}:{composer:Composer;locked:boolean}){
 const {text,error,preparing}=composer;
 if(composer.attachmentState.error)return <MarkerAttachmentFeedback state={composer.attachmentState} locked={locked} busy={composer.busy} className="studio-agent-status"/>;
 return (error||preparing)?<p className="studio-agent-status" role={error?'alert':'status'}>{error||text('正在准备附件…')}</p>:null;
}

function NoteOptions({composer,locked,timed=true,policyLocked=false,staggerStart}:{composer:Composer;locked:boolean;timed?:boolean;policyLocked?:boolean;staggerStart?:number}){
 const {text,busy}=composer,comments=Boolean(useStudioFeatures().comments);
 const rangeEl=timed?<MarkerOption label={text('范围')} help={text('勾选后立即预览范围，默认取当前可见时间线的三分之一，最多 5 秒并止于工程末尾。可直接调整起止时间。')}
  checked={composer.ranged} onChange={composer.setRanged} disabled={locked||busy} telemetry="markers.compose.range"/>:null;
 const keepEl=!comments?<MarkerKeepSwitch checked={composer.keep} onChange={composer.setKeep} disabled={locked||busy||policyLocked} telemetry="markers.compose.keep"/>:null;
 if(staggerStart!==undefined){
  return <span className="studio-note-options">
   {rangeEl&&<span className="studio-meta-reveal" style={stagger(staggerStart)}>{rangeEl}</span>}
   {keepEl&&<span className="studio-meta-reveal" style={stagger(staggerStart+(rangeEl?1:0))}>{keepEl}</span>}
  </span>;
 }
 return <span className="studio-note-options">{rangeEl}{keepEl}</span>;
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

/** New and saved point notes share the same compact 440px glass language as the bottom dock:
 * - Top row: raised TO AGENT / custom header on left; Range / Keep + Delete on right (no horizontal divider)
 * - Bottom row: clickable vertically-centered [01] tag color picker + input + Attach + Send */
export function PointNoteBody({composer,number,color,types,onTypeChange,locked,onCancel,onDelete,access,bodyRef,children,timed=true,deleteLabel,policyLocked=false,pro=false,header,options,deleteDisabled=false,deleteLocked=locked}:TypeProps&{
 composer:Composer;number?:number;color:string;locked:boolean;onCancel():void;onDelete?():void|Promise<void>;access?:MarkerAttachmentAccess;bodyRef?:Ref<HTMLDivElement>;children?:ReactNode;timed?:boolean;deleteLabel?:string;policyLocked?:boolean;pro?:boolean;header?:ReactNode;options?:ReactNode;deleteDisabled?:boolean;
 /** Deleting can stay open when the text cannot be changed (a product owner removing a comment). */
 deleteLocked?:boolean;
}){
 const {text,attachments,setAttachments,drafts,busy,preparing,empty,editing,add,send,attachmentState}=composer,comments=Boolean(useStudioFeatures().comments);
 const resolvedDeleteLabel=deleteLabel??(comments?'删除评论':'删除 AI 标记');
 const saveLabel=pro?'确定拆分选择':comments?'发布评论':'保存为 AI 标记';
 const removeAction=onDelete??(()=>{onCancel();composer.discard();});
 const pointPlaceholder=composer.text(pro?'希望拆成哪些可编辑图层？':comments?'写下对这里的评论，回车发布':'写下这里要改的地方，回车保存');
 const deleteStagger=pro?1:(timed?1:0)+(!comments?1:0)+1;
 return <><MarkerNoteSurface ref={bodyRef} className="studio-point-note-body"
  onDragOver={event=>{if(Array.from(event.dataTransfer.types).includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=locked?'none':'copy';}}}
  onDrop={event=>{if(!event.dataTransfer.files.length||comments)return;event.preventDefault();void add(Array.from(event.dataTransfer.files));}}>
  {children}
  <div className="studio-point-note-head">
   <div className="studio-point-note-lead studio-meta-reveal" style={stagger(0)}>
    {header??<span className="studio-agent-to studio-point-note-to" aria-hidden="true">{pro?'PRO SPLIT':comments?'COMMENT':'TO AGENT'}</span>}
   </div>
   <div className="studio-point-note-meta">
    {!pro&&<NoteOptions composer={composer} locked={locked} timed={timed} policyLocked={policyLocked} staggerStart={1}/>}
    <span className="studio-meta-reveal" style={stagger(deleteStagger)}>
     <Button type="button" variant="ghost" size="icon-sm" className="studio-agent-delete" data-telemetry-id={pro?'pro.remove-choice':'markers.compose.delete'} aria-label={text(resolvedDeleteLabel)} title={text(resolvedDeleteLabel)}
      disabled={deleteLocked||busy||preparing||deleteDisabled} onMouseDown={event=>event.preventDefault()} onClick={()=>void composer.remove(removeAction)}><Trash2/></Button>
    </span>
   </div>
  </div>
  <div className="studio-point-note-main">
   {number!==undefined&&(types&&onTypeChange&&!pro
    ?<MarkerTypePicker number={number} color={color} types={types} disabled={locked||busy} onChange={onTypeChange} telemetry="markers.compose.type"/>
    :<span className="studio-agent-draft studio-tag-chip" aria-hidden="true"><MarkerCard size="lane" number={number} color={color}/></span>)}
   <div className="studio-agent-field" data-animated-ph="">
    {attachments.length>0&&<MarkerAttachmentStrip items={attachments} {...access} disabled={busy} remove={index=>setAttachments(drafts.current.filter((_,at)=>at!==index))}/>}
    <div className="studio-agent-field-input">
     <NoteField composer={composer} locked={locked} onCancel={onCancel} autoFocus label={pro?'拆分需求':comments?'评论':'AI 标记评论'} placeholder={pointPlaceholder}/>
     <AnimatedPlaceholder text={pointPlaceholder} visible={!composer.value} animateOnMount delayMs={220}/>
    </div>
   </div>
   <span className="studio-agent-end-actions">
    {!comments&&<span className="studio-end-reveal" style={stagger(0)}><MarkerAttachmentPicker disabled={locked||busy||preparing} add={files=>void add(files)} label={pro?text('选择拆分参考附件'):undefined}/></span>}
    <span className="studio-end-reveal" style={stagger(comments?0:1)}>
     <Button type="button" size="icon" className="studio-agent-send" data-telemetry-id={pro?'pro.save-choice':'markers.compose.save'} aria-label={text(saveLabel)} title={text(pro?'确定（回车）':'{0}（回车）',[text(saveLabel)])}
      disabled={locked||busy||preparing||attachmentState.hasFailed||!editing&&empty} onClick={()=>void send()}><CornerDownLeft/></Button>
    </span>
   </span>
  </div>
  {options&&<div className="studio-point-note-extra">{options}</div>}
  {!pro&&<NoteRange composer={composer} locked={locked}/>}
 </MarkerNoteSurface><NoteStatus composer={composer} locked={locked}/></>;
}
/** The type of the note being written: named types, and a switch that also becomes the type of the next note. */
type TypeProps={types?:Record<string,string>;onTypeChange?(color:string):void};

/** Leaving an untouched draft (focus moving outside the composer) drops it. */
const leaveEmpty=(composer:Composer,pending:PendingAnchor|undefined,cancel:()=>void)=>(event:React.FocusEvent<HTMLElement>)=>{
 const note=event.currentTarget,doc=note.ownerDocument;
 const related=event.relatedTarget as Element|null;
 if(note.contains(related))return;
 // Clicking or focusing a portaled swatch/options popover belongs to this composer.
 if(related?.closest?.('[data-swatch-popover],[data-sketch-popover]'))return;
 if(!related&&doc.querySelector('[data-swatch-popover][data-state="open"],[data-sketch-popover][data-state="open"]'))return;
 // Switching apps or tabs blurs the window while the field still owns DOM focus.
 if(!event.relatedTarget&&!doc.hasFocus()&&note.contains(doc.activeElement))return;
 if(composer.range?.owner&&related?.getAttribute?.('data-marker-range-draft')===composer.range.owner)return;
 if(pending&&composer.empty&&!composer.busy)cancel();
};

/** Unified To Agent dock under the picture:
 * One single glass bar that smoothly expands upward (grid-template-rows: 0fr -> 1fr) and widens
 * cleanly when writing or marking:
 * - Bottom row (always anchored): fixed-size [点选标记 M] toggle on the left, then [01] + tag color
 *   swatch right beside it, the text input, attachment picker at the input's end, and Send.
 * - Top row (revealed inside the expanding glass box): timestamp + Range/Keep + Delete when writing,
 *   or progressive-disclosure drawing tools + timestamp + Range/Keep + Exit when marking. */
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
 /** Optional sketch controller enabling the unified upper Pick + Draw tray. */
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

 const editing=sketch?.editingMarker;
 const sketchPanel=Boolean(sketch&&(pointing||editing||proSplit));
 const isPro=Boolean(sketchPanel&&(proSplit||editing?.intent?.kind==='pro-edit'));
 const notesSnapshot=useSyncExternalStore(sketch?.subscribeNotes??NOOP_SUBSCRIBE,sketch?.getNotesSnapshot??GET_EMPTY_NOTES);
 const [editColor,setEditColor]=useState(()=>(editing?markerColor(editing):upcoming.color));
 const [proControls,setProControls]=useState<ProControlKey[]>(()=>editing?.intent?.kind==='pro-edit'?[...(editing.intent.controls??[])]:[]);

 const editingDuration=editing&&editing.start!==undefined&&editing.end!==undefined&&editing.end>editing.start?editing.end-editing.start:undefined;
 const rangeConfig=sketchPanel
  ?(isPro?undefined:editing?(editing.start!==undefined?{id:editing.id,start:editing.start,duration:editingDuration}:undefined):{start:sketch?.startedAt??currentTime})
  :(own?{start:own.time}:undefined);

 const composer=useComposer({
  locked,
  editing:Boolean(editing),
  allowEmpty:Boolean(sketchPanel&&(editing||sketch?.hasContent)),
  range:rangeConfig,
  externalValue:sketchPanel&&sketch?{value:notesSnapshot.value,setValue:sketch.setNotes}:undefined,
  submit:async note=>{
   if(sketch?.exitRequest)return;
   const node=pair.current,active=node?.ownerDocument.activeElement;
   if(active instanceof HTMLElement&&node?.contains(active))active.blur();
   if(sketchPanel&&sketch&&onSubmitSketch){
    const items=sketch.finalizeItems();
    const nextSketch=items.length?{items}:undefined;
    if(!editing&&!nextSketch&&!note.notes.trim()&&!note.attachments.length)return;
    await onSubmitSketch({
     ...note,
     color:editing?editColor:upcoming.color,
     sketch:nextSketch,
     ...(isPro?{proControls}:{}),
    });
    if(own)onCancelPending();
    setFocused(false);
    return;
   }
   await submit(note);
   setFocused(false);
  },
 });
 const {text,attachments,setAttachments,drafts,busy,empty,add}=composer;

 const hasExtraSketchDirty=(()=>{
  if(!sketchPanel)return false;
  if(composer.preparing)return true;
  if(!editing)return attachments.length>0;
  if(editColor.toLowerCase()!==markerColor(editing).toLowerCase())return true;
  if(!isPro&&composer.keep!==((editing.onResolve??'keep')==='keep'))return true;
  if(isPro){
   const baseline=editing.intent?.kind==='pro-edit'?(editing.intent.controls??[]):[];
   if(proControls.length!==baseline.length||proControls.some((item,i)=>item!==baseline[i]))return true;
  }
  const savedAttachments=savedMarkerAttachments(editing.attachments);
  if(attachments.length!==savedAttachments.length||attachments.some((item,i)=>item.reference!==savedAttachments[i]?.reference))return true;
  if(!isPro&&editing.start!==undefined){
   const hadRange=Boolean(editingDuration&&editingDuration>0);
   if(composer.range?.changedStart)return true;
   if(composer.ranged!==hadRange)return true;
   if(composer.ranged&&Math.abs((composer.range?.duration??0)-(editingDuration??0))>1e-4)return true;
  }
  return false;
 })();

 const doExitSketch=()=>{
  const fromConfirm=Boolean(sketch?.exitRequest);
  const node=pair.current,active=node?.ownerDocument.activeElement;
  if(active instanceof HTMLElement&&node?.contains(active))active.blur();
  setFocused(false);
  if(own)onCancelPending();
  composer.discard();
  if(onCancelSketch)onCancelSketch();
  else{sketch?.reset('pick');onPointingChange(false);}
  // Hand focus to the toggle button on discard confirmation so ConfirmStrip's unmount focus restore never re-focuses the textarea.
  if(fromConfirm){
   node?.querySelector<HTMLButtonElement>('.studio-agent-point')?.focus({preventScroll:true});
  }
 };
 const requestExitSketch=()=>{
  if(sketch?.textEditor){sketch.cancelText();return;}
  sketch?.requestExit(doExitSketch,hasExtraSketchDirty);
 };

 // Sync existing marker fields when entering edit-sketch mode.
 const prevEditingId=useRef<string|undefined>(undefined);
 useEffect(()=>{
  setEditColor(editing?markerColor(editing):upcoming.color);
  if(editing&&editing.id!==prevEditingId.current){
   setProControls(editing.intent?.kind==='pro-edit'?[...(editing.intent.controls??[])]:[]);
   composer.setKeep((editing.onResolve??'keep')==='keep');
   setAttachments(savedMarkerAttachments(editing.attachments));
  }else if(!editing&&prevEditingId.current){
   setProControls([]);
   composer.setKeep(false);
   setAttachments([]);
  }
  prevEditingId.current=editing?.id;
 },[editing?.id,upcoming.color]);

 // Carry any text already typed in the idle To Agent bar into the sketch chronological stack once on entry.
 const prevSketchPanel=useRef(sketchPanel);
 useLayoutEffect(()=>{
  if(sketchPanel&&!prevSketchPanel.current&&sketch&&!editing){
   if(composer.internalValue){
    sketch.carryNotes(composer.internalValue);
    composer.setInternalValue('');
   }
  }else if(!sketchPanel&&prevSketchPanel.current){
   setProControls([]);
   composer.setKeep(false);
   composer.range?.reset();
   composer.attachmentState.reset();
   setFocused(false);
   const active=pair.current?.ownerDocument.activeElement;
   if(active instanceof HTMLElement&&pair.current?.contains(active))active.blur();
  }
  prevSketchPanel.current=sketchPanel;
 },[sketchPanel,editing]);

 useEffect(()=>{if(focusRequest)return focusNote(composer.field.current);},[focusRequest]);
 // A note for a place on the picture is written there; the row stays at rest.
 const elsewhere=Boolean(pending&&(pending.x!==undefined||pending.timelineAnchor));
 useEffect(()=>{if(!sketchPanel){composer.setKeep(false);composer.range?.reset();}},[own?.number,own?.time,sketchPanel]);
 const elsewhereText=text(comments?(pending?.timelineAnchor?'正在时间线上写评论':'正在画面上写评论'):(pending?.timelineAnchor?'正在时间线上写修改要求':'正在画面上写修改要求'));
 const noteOpen=Boolean(!sketchPanel&&(own||focused||!empty));
 const held=!sketchPanel&&elsewhere;

 // Whatever is drawn or typed belongs to this note.
 const showSketchComposer=Boolean(sketchPanel&&sketch&&(editing||sketch.hasContent));
 const mode=!sketchPanel||!sketch?(noteOpen?'open':'note'):sketch.exitRequest?'confirm':showSketchComposer?'composing':'marking';
 const trayOpen=Boolean(sketchPanel||noteOpen);
 const activeTrayKind:'confirm'|'sketch'|'note'|undefined=sketchPanel?(sketch?.exitRequest?'confirm':'sketch'):noteOpen?'note':undefined;
 // Keep the last rendered tray kind alive during its close transition so folding down is silky,
 // while synchronously reflecting any active tray kind on the very first render (preventing 1-frame unmounts of shared controls).
 const [renderedTray,setRenderedTray]=useState<'confirm'|'sketch'|'note'|undefined>(activeTrayKind);
 useLayoutEffect(()=>{if(activeTrayKind)setRenderedTray(activeTrayKind);},[activeTrayKind]);
 const displayTray=activeTrayKind??renderedTray;
 // Fallback clear for reduced-motion environments where transitionend does not fire.
 useEffect(()=>{
  if(trayOpen||!renderedTray)return;
  const timer=window.setTimeout(()=>setRenderedTray(undefined),320);
  return()=>clearTimeout(timer);
 },[trayOpen,renderedTray]);
 // Distinguish opening from rest (wait until box finishes expanding before staggering Row 1)
 // vs switching modes while already open (immediate left-side wave; right-side stays mounted & still).
 const wasTrayOpenRef=useRef(trayOpen);
 const [settledOpen,setSettledOpen]=useState(trayOpen);
 useLayoutEffect(()=>{
  wasTrayOpenRef.current=trayOpen;
  if(!trayOpen){setSettledOpen(false);return;}
  const timer=window.setTimeout(()=>setSettledOpen(true),240);
  return()=>clearTimeout(timer);
 },[trayOpen]);
 const alreadyOpen=settledOpen&&trayOpen;

 // Flowing timeline thread: connects from a lit dot under the bar down to the draft or edited marker on the timeline,
 // both when writing a To Agent note and when picking/drawing on the canvas.
 const linkTarget=sketchPanel&&editing?timelineMarkOf(editing.id):draftMark;
 const linkEnabled=Boolean(!locked&&!isPro&&(own||(sketchPanel&&!elsewhere&&(!editing||editing.start!==undefined))));
 useTimelineLink(linkEnabled,pair,linkTarget,{under:true,delay:.08});

 // Allow pressing Enter right after finishing a stroke (even without clicking into the textarea).
 const saveLatest=useRef(composer.send); saveLatest.current=composer.send;
 useEffect(()=>{
  if(!sketchPanel||!sketch)return;
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.key!=='Enter'||event.shiftKey||sketch.exitRequest)return;
   const target=event.target instanceof Element?event.target:null;
   const shell=pair.current?.closest('[data-studio-shell]');
   if(shell&&target&&target!==pair.current?.ownerDocument.body&&!shell.contains(target)&&!target.closest('[data-studio-portal]'))return;
   if(target?.closest('.studio-sketch-text-editor,textarea,input,button,[role="dialog"],[role="alertdialog"],[role="menu"]'))return;
   if(!sketch.hasContent&&!editing)return;
   event.preventDefault();
   void saveLatest.current();
  };
  window.addEventListener('keydown',onKeyDown);
  return()=>window.removeEventListener('keydown',onKeyDown);
 },[sketchPanel,sketch?.hasContent,sketch?.exitRequest,editing]);

 // Handle Escape globally while the marking/sketch tray is active.
 useEffect(()=>{
  if(!sketchPanel||!sketch)return;
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.key!=='Escape')return;
   const target=event.target instanceof Element?event.target:null;
   const shell=pair.current?.closest('[data-studio-shell]');
   if(shell&&target&&target!==pair.current?.ownerDocument.body&&!shell.contains(target)&&!target.closest('[data-studio-portal]'))return;
   if(sketch.exitRequest){event.preventDefault();event.stopPropagation();sketch.resolveExit(false);return;}
   // Let any open tool/colour/size popover consume Escape first.
   if(pair.current?.ownerDocument.querySelector('[data-swatch-popover][data-state="open"],[data-sketch-popover][data-state="open"]'))return;
   if(target?.closest('.studio-sketch-text-editor,[role="dialog"],[role="alertdialog"],[role="menu"]'))return;
   if(elsewhere&&sketch.tool==='pick'&&!editing)return;
   event.preventDefault();
   event.stopPropagation();
   requestExitSketch();
  };
  window.addEventListener('keydown',onKeyDown,true);
  return()=>window.removeEventListener('keydown',onKeyDown,true);
 },[sketchPanel,sketch?.dirty,hasExtraSketchDirty,sketch?.tool,editing,sketch?.textEditor,sketch?.exitRequest,elsewhere]);

 const writeHere=(event:React.MouseEvent<HTMLDivElement>)=>{
  if(event.button!==0||locked||elsewhere)return;
  if((event.target as Element).closest('.studio-agent-point,button,a,input,textarea,select,label,[role="button"],[role="radio"],[contenteditable="true"]'))return;
  const node=composer.field.current;if(!node||node.disabled)return;
  event.preventDefault();
  if(node.ownerDocument.activeElement===node)return;
  node.focus();const end=node.value.length;node.setSelectionRange(end,end);
 };

 const activeNumber=sketchPanel?(editing?.number??upcoming.number):own?.number;
 const activeTagColor=sketchPanel?(editing?editColor:upcoming.color):(own?.color??upcoming.color);
 const activeBadgeColor=isPro?'var(--studio-orange)':activeTagColor;
 const timed=editing?editing.start!==undefined:true;
 const strokes=sketch?(sketch.items.length+(sketch.textEditor?.text.trim()?1:0)):0;
 const canSend=Boolean(!locked&&!busy&&!composer.preparing&&!composer.attachmentState.hasFailed&&(editing||(sketchPanel?(Boolean(sketch?.hasContent)||Boolean(composer.value.trim())||attachments.length>0):!empty)));
 const saveLabel=isPro?'确定拆分选择':comments?'发布评论':'保存为 AI 标记';

 const inputPlaceholder=sketchPanel
  ?(isPro?text('补充拆分说明（可选），回车确认')
   :sketch?.tool==='pick'&&!sketch.hasContent&&!editing
    ?text(comments?'点选画面，或直接写下评论':'点选画面，或用上方工具绘制')
    :sketch?.tool==='text'
     ?text('点画面写字，或在此补充要求')
     :sketch?.tool==='eraser'
      ?text('划过擦除，或在此补充要求')
      :text(comments?'补充说明（可选），回车发布':'补充要求（可选），回车保存'))
  :(comments?(own?text('写下评论，回车发布'):text('写评论')):(own?text('写下要改的地方，回车保存'):text('写下要改的地方')));

 const hasSketchClearable=Boolean(sketch&&(sketch.items.length>0||Boolean(sketch.textEditor?.text.trim())||Boolean(composer.value.trim())||attachments.length>0));
 // Lock the initial meta stagger index on rest -> open so switching note <-> sketch never changes animation-delay on the persistent right cluster.
 const metaStaggerOffsetRef=useRef(0);
 if(!wasTrayOpenRef.current&&trayOpen)metaStaggerOffsetRef.current=sketchPanel?5:0;
 const metaStaggerOffset=metaStaggerOffsetRef.current;

 const showTrayOptions=Boolean(!isPro&&(displayTray==='sketch'||own||(!trayOpen&&displayTray==='note')));

 const trayContent=displayTray==='confirm'&&sketch
  ?<div key="tray-confirm" className="studio-agent-tray-row studio-agent-tray-confirm">
    <ConfirmStrip
     className="studio-sketch-confirm"
     message={editing?text('放弃对这条标记的修改？'):strokes>0?text('还有 {0} 处笔迹未保存，继续将清空',[String(strokes)]):text('还有未保存的标记内容，继续将清空')}
     cancelLabel={text('继续编辑')}
     confirmLabel={text('放弃')}
     cancelTelemetryId="markers.sketch.discard.keep"
     confirmTelemetryId="markers.sketch.discard.confirm"
     onCancel={()=>sketch.resolveExit(false)}
     onConfirm={()=>sketch.resolveExit(true)}
    />
   </div>
  :displayTray==='sketch'||displayTray==='note'
   ?<>
    <div
     className={`studio-agent-tray-row ${displayTray==='sketch'?'studio-agent-tray-sketch':'studio-agent-tray-note'}`}
     data-marker-note-area={displayTray==='sketch'?'':undefined}
     data-studio-draft={displayTray==='sketch'&&sketch&&(sketch.dirty||!composer.empty)?'true':undefined}
    >
     <div className="studio-agent-tray-lead">
      {displayTray==='sketch'&&sketch
       ?<>
        <SketchExitButton locked={locked} onExit={requestExitSketch}/>
        <span className="studio-sketch-divider studio-stagger-item" style={stagger(0)} aria-hidden="true"/>
        <MarkerSketchToolbar sketch={sketch} locked={locked} allowPick={!editing}/>
       </>
       :<span className="studio-agent-to-spacer" aria-hidden="true"/>}
     </div>
     <div className="studio-agent-tray-meta">
      <span className="studio-agent-time studio-meta-reveal" style={stagger(metaStaggerOffset)} title={displayTray==='sketch'&&sketchTime?text('笔迹画在这一刻，保存时标记也落在这里'):undefined}>
       {displayTray==='sketch'&&sketchTime?sketchTime:timeLabel}
      </span>
      {showTrayOptions&&<NoteOptions composer={composer} locked={locked} timed={timed} staggerStart={metaStaggerOffset+1}/>}
      <span className="studio-meta-reveal" style={stagger(metaStaggerOffset+(showTrayOptions?(timed?1:0)+(!comments?1:0)+1:1))}>
       {displayTray==='sketch'&&sketch
        ?<Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="studio-agent-delete"
          data-telemetry-id={sketch.items.length>0?'markers.sketch.clear':'markers.compose.delete'}
          aria-label={sketch.items.length>0?text('清空笔迹'):text(comments?'清空评论':'清空内容')}
          title={sketch.items.length>0?text('清空笔迹'):text(comments?'清空评论':'清空内容')}
          disabled={locked||busy||composer.preparing||!hasSketchClearable}
          onMouseDown={event=>event.preventDefault()}
          onClick={()=>{
           if(sketch.items.length>0||sketch.textEditor?.text.trim())sketch.clear();
           else{sketch.setNotes('',{discrete:true});setAttachments([]);composer.attachmentState.reset();}
          }}
         ><Trash2/></Button>
        :<Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="studio-agent-delete"
          data-telemetry-id="markers.compose.delete"
          aria-label={text(comments?'删除评论':'删除 AI 标记')}
          title={text(comments?'删除评论':'删除 AI 标记')}
          disabled={locked||busy||composer.preparing}
          onMouseDown={event=>event.preventDefault()}
          onClick={()=>void composer.remove(()=>{onCancelPending();composer.discard();setFocused(false);})}
         ><Trash2/></Button>}
      </span>
     </div>
    </div>
    {attachments.length>0&&<div className="studio-agent-tray-attachments"><MarkerAttachmentStrip items={attachments} {...access} disabled={busy} remove={index=>setAttachments(drafts.current.filter((_,at)=>at!==index))}/></div>}
    {displayTray==='sketch'&&isPro&&<div className="studio-agent-tray-sub"><ProControlOptions controls={proControls} onChange={setProControls} disabled={locked||busy}/></div>}
    {!isPro&&composer.ranged&&(displayTray==='sketch'||own)&&<div className="studio-agent-tray-sub"><NoteRange composer={composer} locked={locked}/></div>}
    {displayTray==='sketch'&&sketch
     ?((sketch.limitNotice||composer.error||composer.preparing||composer.attachmentState.error)&&(
       sketch.limitNotice&&!composer.error&&!composer.attachmentState.error
        ?<p className="studio-agent-status" role="status">{text(sketch.limitNotice)}</p>
        :<NoteStatus composer={composer} locked={locked}/>
      ))
     :<NoteStatus composer={composer} locked={locked}/>}
   </>
  :null;

 const toAgentPos=elsewhere||displayTray==='confirm'||sketchPanel?'hidden':trayOpen?'top':'rest';
 const showTextField=!(elsewhere&&(!sketchPanel||sketch?.tool==='pick'&&!editing));
 const showAnimatedPh=showTextField&&!composer.value;

 return <div
  ref={pair}
  className="studio-agent-pair"
  data-mh-ui-glass="default"
  data-state={trayOpen?'open':'rest'}
  data-comments={comments||undefined}
  data-pointing={sketchPanel||held||undefined}
  data-sketch-panel={sketchPanel||undefined}
  data-mode={mode}
  data-sketch-composing={showSketchComposer||undefined}
  onBlur={event=>{if(!sketchPanel)leaveEmpty(composer,own,onCancelPending)(event);}}
  onDragOver={event=>{if(Array.from(event.dataTransfer.types).includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=locked?'none':'copy';}}}
  onDrop={event=>{if(!event.dataTransfer.files.length||comments)return;event.preventDefault();if(!sketchPanel&&!own)onActivate();void add(Array.from(event.dataTransfer.files));}}
  onTransitionEnd={event=>{if(event.target===event.currentTarget&&!trayOpen)setRenderedTray(undefined);}}
 >
  {/* Single persistent TO AGENT badge: glides smoothly via GPU transform from Row 2 up into Row 1 on open. */}
  <span className="studio-agent-to studio-agent-to-glide" data-pos={toAgentPos} aria-hidden="true" onMouseDown={writeHere}>{comments?'COMMENT':'TO AGENT'}</span>

  {/* Row 1 (inside the SAME expanding glass box): smoothly expands upward via grid-template-rows 0fr -> 1fr. */}
  <div className="studio-agent-expand" data-open={trayOpen||undefined} data-already-open={alreadyOpen||undefined} data-tray-kind={displayTray} inert={!trayOpen||undefined}>
   <div className="studio-agent-expand-body">
    {trayContent}
   </div>
  </div>

  {/* Row 2 (anchored bottom row): inert while discard confirmation is active so Tab/Enter cannot submit behind the prompt. */}
  <div className="studio-agent-base" onMouseDown={writeHere} inert={Boolean(sketch?.exitRequest)||undefined}>
   <Button
    type="button"
    variant="ghost"
    size="sm"
    className="studio-agent-point"
    data-quick-start-anchor="pick"
    data-mh-ui-glass="edge"
    data-telemetry-id="markers.point"
    aria-pressed={sketchPanel||pointing}
    data-held={held||undefined}
    disabled={locked}
    aria-keyshortcuts={showPointShortcut?shortcutAria('pointMarker',shortcuts):undefined}
    title={sketchPanel?text('点击关闭点选标记（Esc）'):showPointShortcut?text('{0}（{1}）',[text('点选标记'),pointKey]):text('点选标记')}
    onMouseDown={event=>{
     // Prevent active textarea blur from firing leaveEmpty before this button's click runs.
     event.preventDefault();
    }}
    onClick={()=>{
     if(sketchPanel){
      requestExitSketch();
     }else{
      const next=!pointing;
      if(next){
       if(own)onCancelPending();
       setFocused(false);
       const active=pair.current?.ownerDocument.activeElement;
       if(active instanceof HTMLElement&&pair.current?.contains(active))active.blur();
      }
      onPointingChange(next);
     }
    }}
   >
    <PickReticleGlyph className="studio-agent-point-glyph"/>
    <span>{text('点选标记')}</span>
    {showPointShortcut&&<Kbd>{pointKey}</Kbd>}
   </Button>

   <div className="studio-agent-input" data-quick-start-anchor="write" data-state={trayOpen?'open':'rest'} data-elsewhere={elsewhere||undefined} data-pending={own||sketchPanel?'':undefined} data-focused={focused||undefined} data-busy={busy||undefined}>
    {trayOpen&&!elsewhere&&activeNumber!==undefined&&<span className="studio-agent-tag-pair">
     {!isPro&&types&&onTypeChange
      ?<MarkerTypePicker
        number={activeNumber}
        color={activeTagColor}
        types={types}
        disabled={locked||busy}
        onChange={next=>{if(sketchPanel&&editing)setEditColor(next);else onTypeChange(next);}}
        telemetry="markers.compose.type"
       />
      :<span className="studio-agent-draft studio-tag-chip" aria-hidden="true"><MarkerCard size="lane" number={activeNumber} color={activeBadgeColor}/></span>}
    </span>}
    <div className="studio-agent-field" data-animated-ph="">
     {showTextField&&<NoteField
      composer={composer}
      locked={locked}
      sketchNotes={sketchPanel}
      sketchHistory={sketchPanel&&sketch?{
       sealNotesBurst:sketch.sealNotesBurst,
       undo:sketch.undo,
       redo:sketch.redo,
       historyNonce:notesSnapshot.historyNonce,
       selection:notesSnapshot.selection,
      }:undefined}
      label={sketchPanel?(isPro?'拆分需求':comments?'评论':'AI 标记评论'):'写给 Agent 的修改要求'}
      placeholder={inputPlaceholder}
      onCancel={sketchPanel?requestExitSketch:onCancelPending}
      onFocus={()=>{setFocused(true);if(!sketchPanel&&!own&&!locked)onActivate();}}
      onBlur={()=>setFocused(false)}
     />}
     {showTextField&&<AnimatedPlaceholder text={inputPlaceholder} visible={showAnimatedPh} rest={!trayOpen}/>}
     {!showTextField&&<span className="studio-agent-elsewhere">
      <DecodeText text={elsewhereText} animateOnMount/>
      <Kbd tone="accent" className="studio-elsewhere-kbd">Esc</Kbd>
      <DecodeText text={text('取消')} animateOnMount delayMs={160}/>
     </span>}
     <i className="studio-agent-caret" data-agent-caret="" data-hidden={trayOpen||!empty||focused||elsewhere||undefined} aria-hidden="true"/>
    </div>
    {trayOpen&&showTextField&&<span className="studio-agent-end-actions">
     {!comments&&<span className="studio-end-reveal" style={stagger(0)}><MarkerAttachmentPicker disabled={locked||busy||composer.preparing} add={files=>void add(files)} label={isPro?text('选择拆分参考附件'):undefined}/></span>}
     <span className="studio-end-reveal" style={stagger(comments?0:1)}>
      <Button
       type="button"
       size="icon"
       className="studio-agent-send"
       data-telemetry-id={isPro?'pro.save-choice':'markers.compose.save'}
       aria-label={text(saveLabel)}
       title={text(isPro?'确定（回车）':'{0}（回车）',[text(saveLabel)])}
       disabled={!canSend}
       onClick={()=>void composer.send()}
      ><CornerDownLeft/></Button>
     </span>
    </span>}
   </div>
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
