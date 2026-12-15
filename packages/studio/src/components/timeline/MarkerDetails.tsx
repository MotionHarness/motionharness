import {ActionBar} from '@motionharness/ui/action-bar';
import {Badge} from '@motionharness/ui/badge';
import {forwardRef,useEffect,useId,useImperativeHandle,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import type {ListedTimeMarker,MarkerUpdate} from '@motionharness/core/composition-markers';
import {Button} from '@motionharness/ui/button';
import {Checkbox} from '@motionharness/ui/checkbox';
import type {MarkerTarget} from '@motionharness/sdk';
import {Input} from '@motionharness/ui/input';
import {Help} from '@motionharness/ui/help';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from '@motionharness/ui/select';
import {Textarea} from '@motionharness/ui/textarea';
import {Pencil,Trash2,Check} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import {representativeTime} from '../../studio/project-time-interval.js';
import {markerColor,MARKER_COLORS} from './TimeMarkerLane.js';
import {markerTone} from '@motionharness/ui/marker';
import {MarkerAgentComment,MarkerAttachmentFeedback,MarkerKeepSwitch,collapseUndoSelection} from '../markers/marker-fields.js';
import type {MarkerCreation} from '../../studio/marker-creation.js';
import {compositionInstanceNames,type CompositionDocument} from '@motionharness/core/composition';
import type {CompositionSchema,MarkerAttachment} from '@motionharness/sdk';
import {markerTargetIdentity,useAiMarkers} from '../../studio/ai-markers.js';
import {captureMarkerAttachment,markerUpsert,sameMarkerAttachments,savedMarkerAttachments} from '../../studio/marker-attachments.js';
import {MarkerAttachmentStrip,MarkerAttachmentPicker,type MarkerAttachmentAccess} from './MarkerAttachments.js';
import {useMarkerAttachments} from '../../studio/useMarkerAttachments.js';
import {PointNoteBody,type PointNoteComposer} from '../agent/AgentInput.js';

function MarkerTargetPicker({target,document,schema,disabled,change}:{target:MarkerTarget;document:CompositionDocument;schema:CompositionSchema;disabled:boolean;change(target:MarkerTarget):void}){
 const {text}=useStudioI18n(),names=compositionInstanceNames(document,schema);
 const instanceId=target.kind==='component'?document.rootInstanceId:target.instanceId;
 const instance=document.instances[instanceId];
 const parameters=instance?Object.entries(schema.components[instance.componentId].parameters):[];
 const chooseInstance=(id:string)=>change(target.kind==='parameter'?{kind:'parameter',instanceId:id,parameter:Object.keys(schema.components[document.instances[id].componentId].parameters)[0]??''}:target.kind==='timing'?{kind:'timing',instanceId:id,channel:target.channel}:{kind:'instance',instanceId:id});
 return <div className="studio-marker-target-picker">
  <Select value={target.kind} disabled={disabled} onValueChange={kind=>{
   if(kind==='component')change({kind:'component',componentId:instance?.componentId??Object.keys(schema.components)[0]});
   else if(kind==='instance')change({kind:'instance',instanceId});
   else if(kind==='timing')change({kind:'timing',instanceId,channel:'time-remap'});
   else if(parameters.length)change({kind:'parameter',instanceId,parameter:parameters[0][0]});
  }}><SelectTrigger data-telemetry-id="markers.target.kind" aria-label={text('标记目标类型')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.target.kind.instance" value="instance">{text('图层 / 对象')}</SelectItem><SelectItem data-telemetry-id="markers.target.kind.parameter" value="parameter" disabled={!parameters.length}>{text('参数')}</SelectItem><SelectItem data-telemetry-id="markers.target.kind.timing" value="timing">{text('时间与速度')}</SelectItem><SelectItem data-telemetry-id="markers.target.kind.component" value="component">{text('组件定义')}</SelectItem></SelectContent></Select>
  {target.kind==='component'?<Select value={target.componentId} disabled={disabled} onValueChange={componentId=>change({kind:'component',componentId})}><SelectTrigger data-telemetry-id="markers.target.component" aria-label={text('目标组件')}><SelectValue/></SelectTrigger><SelectContent>{!schema.components[target.componentId]&&<SelectItem data-telemetry-id="markers.target.component.missing" value={target.componentId} disabled>{target.componentId}</SelectItem>}{Object.keys(schema.components).map(id=><SelectItem data-telemetry-id="markers.target.component.option" value={id} key={id}>{id}</SelectItem>)}</SelectContent></Select>:
   <Select value={instanceId} disabled={disabled} onValueChange={chooseInstance}><SelectTrigger data-telemetry-id="markers.target.instance" aria-label={text('目标对象')}><SelectValue/></SelectTrigger><SelectContent>{!instance&&<SelectItem data-telemetry-id="markers.target.instance.missing" value={instanceId} disabled>{instanceId}</SelectItem>}{[...names].map(([id,name])=><SelectItem data-telemetry-id="markers.target.instance.option" value={id} key={id} disabled={target.kind==='parameter'&&!Object.keys(schema.components[document.instances[id].componentId].parameters).length}>{name}</SelectItem>)}</SelectContent></Select>}
  {target.kind==='parameter'&&<Select value={target.parameter} disabled={disabled||!parameters.length} onValueChange={parameter=>change({kind:'parameter',instanceId,parameter})}><SelectTrigger data-telemetry-id="markers.target.parameter" aria-label={text('目标参数')}><SelectValue/></SelectTrigger><SelectContent>{!parameters.some(([name])=>name===target.parameter)&&<SelectItem data-telemetry-id="markers.target.parameter.missing" value={target.parameter} disabled>{target.parameter}</SelectItem>}{parameters.map(([name,field])=><SelectItem data-telemetry-id="markers.target.parameter.option" value={name} key={name}>{field.label} · {name}</SelectItem>)}</SelectContent></Select>}
  {target.kind==='timing'&&<Select value={target.channel} disabled={disabled} onValueChange={channel=>change({kind:'timing',instanceId,channel:channel as 'timing'|'time-remap'})}><SelectTrigger data-telemetry-id="markers.target.timing" aria-label={text('时间目标')}><SelectValue/></SelectTrigger><SelectContent><SelectItem data-telemetry-id="markers.target.timing.clip" value="timing">{text('片段时间')}</SelectItem><SelectItem data-telemetry-id="markers.target.timing.remap" value="time-remap">{text('时间与速度')}</SelectItem></SelectContent></Select>}
 </div>;
}

export const displayMarkerSeconds=(value:number)=>String(Number(value.toFixed(4)));
export function MarkerPolicyStatus({onResolve}:{onResolve?:'keep'|'delete'}){
 const {text}=useStudioI18n();
 return <span className="studio-marker-policy-status" title={text(onResolve==='delete'?'AI 确认完成后，自动移除这条标记。':'AI 处理后依然保留')}>{text(onResolve==='delete'?'自动解决':'依然保留')}</span>;
}
export type MarkerDetailsHandle={save(closeAfter?:boolean):Promise<boolean>;remove?():Promise<boolean>;revision?():number};
type Props=MarkerAttachmentAccess&{pointNote?:{header:ReactNode};candidateTarget?:MarkerTarget;selectedMarkerIds?:readonly string[];creation?:MarkerCreation<Pick<CompositionDocument,'revision'|'timeMarkers'>>;newNote?:boolean;document?:CompositionDocument;schema?:CompositionSchema;marker:ListedTimeMarker;types:Record<string,string>;revision:number;locked:boolean;owner?:string;focusNotes?:boolean;select(at:number):void;close():void;command(route:string,body:Record<string,unknown>):Promise<unknown>};
export const MarkerDetails=forwardRef<MarkerDetailsHandle,Props>(function MarkerDetails({pointNote,assetUrl,preview,captureFrame,candidateTarget,selectedMarkerIds,creation,newNote,document,schema,marker,types,revision,locked,owner,focusNotes,select,close,command},ref){
 const {text}=useStudioI18n();
 const aiMarkers=useAiMarkers();
 const notesId=useId();
 const deleting=(marker.intent?.kind==='delete-instance'||marker.intent?.kind==='delete-standard-audio');
 const proEditing=marker.intent?.kind==='pro-edit';
 const [proControls,setProControls]=useState<NonNullable<import('@motionharness/sdk').ProEditIntent['controls']>>(marker.intent?.kind==='pro-edit'?marker.intent.controls??[]:[]);
 const proChoices=[['content','文字与图片','Text and images'],['transform','位置与大小','Position and size'],['appearance','颜色与外观','Color and appearance'],['animation','时间与动画','Timing and animation']] as const;
 const {locale}=useStudioI18n();
 const [color,setColor]=useState(()=>markerColor(marker));
 const [initial,setInitial]=useState(()=>({marker:structuredClone(marker),revision}));
 const [notes,setNotes]=useState(marker.notes??'');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const attachmentState=useMarkerAttachments({initial:savedMarkerAttachments(marker.attachments),disabled:locked||busy});
 const {attachments,setAttachments,drafts:attachmentDraft,preparing:preparingAttachments,add:addAttachments}=attachmentState;
 const alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const [start,setStart]=useState(displayMarkerSeconds(marker.start??0)),[duration,setDuration]=useState(displayMarkerSeconds(marker.end===undefined?0:marker.end-(marker.start??0)));
 const [target,setTarget]=useState(marker.target),[editingTarget,setEditingTarget]=useState(false);
 const lastTarget=useRef<MarkerTarget|undefined>(marker.target??candidateTarget);
 const [onResolve,setOnResolve]=useState<'keep'|'delete'>(marker.onResolve??'keep');
 const [conflict,setConflict]=useState(false);
 const [startEdited,setStartEdited]=useState(false),[durationEdited,setDurationEdited]=useState(false);
 const [typeChanges,setTypeChanges]=useState<Record<string,string>>({}),[editingType,setEditingType]=useState(false);
 const pending=useRef<Promise<boolean>|undefined>(undefined),notesInput=useRef<HTMLTextAreaElement>(null);
 const savedNewNote=useRef(false);
 const committedRevision=useRef(revision);committedRevision.current=Math.max(committedRevision.current,revision);
 const [capturingFrame,setCapturingFrame]=useState(false);
 const frame=useRef<{time:number;work:Promise<void>;file?:File}>(undefined);
 useEffect(()=>{
  const time=marker.start;
  if(!creation||!captureFrame||marker.timeSpace!=='project'||typeof time!=='number')return;
  const controller=new AbortController();
  const current:{time:number;work:Promise<void>;file?:File}={time,work:Promise.resolve()};
  frame.current=current;setCapturingFrame(true);
  current.work=(async()=>{
   try{
    if(!creation.error)await creation.save().catch(()=>undefined);
    current.file=await captureMarkerAttachment(captureFrame,time,marker.anchor,controller.signal,marker.anchor?.width!==undefined?color:undefined,marker.sketch);
   }catch{}
   finally{if(alive.current&&frame.current===current)setCapturingFrame(false);}
  })();
  return()=>controller.abort();
 },[]);
 useEffect(()=>{if(focusNotes)notesInput.current?.focus();},[focusNotes]);
 useLayoutEffect(()=>{const node=notesInput.current;if(!pointNote||!node)return;node.style.height=notes?'0px':'';if(notes)node.style.height=`${Math.min(node.scrollHeight,4*20+12)}px`;},[notes,Boolean(pointNote)]);
 useEffect(()=>{
  if(busy||revision===initial.revision)return;
  const currentControls=marker.intent?.kind==='pro-edit'?marker.intent.controls??[]:[];
  const initialControls=initial.marker.intent?.kind==='pro-edit'?initial.marker.intent.controls??[]:[];
  if(JSON.stringify(proControls)!==JSON.stringify(initialControls)&&JSON.stringify(currentControls)!==JSON.stringify(initialControls)&&JSON.stringify(currentControls)!==JSON.stringify(proControls)){setConflict(true);setError(text('AI 标记已被其他操作更新，草稿已保留，请核对后载入最新标记。'));return;}
  if(JSON.stringify(proControls)===JSON.stringify(initialControls))setProControls(currentControls);
  const currentAttachments=savedMarkerAttachments(marker.attachments);
  const attachmentsUnchanged=sameMarkerAttachments(attachmentDraft.current,initial.marker.attachments);
  if((color!==markerColor(initial.marker)&&markerColor(marker)!==markerColor(initial.marker)&&markerColor(marker)!==color)||
     (markerTargetIdentity(target)!==markerTargetIdentity(initial.marker.target)&&markerTargetIdentity(marker.target)!==markerTargetIdentity(initial.marker.target)&&markerTargetIdentity(marker.target)!==markerTargetIdentity(target))||
     (notes!==(initial.marker.notes??'')&&marker.notes!==initial.marker.notes&&(marker.notes??'')!==notes)||
     (!attachmentsUnchanged&&!sameMarkerAttachments(currentAttachments,initial.marker.attachments)&&!sameMarkerAttachments(attachmentDraft.current,marker.attachments))||
     (startEdited&&marker.start!==initial.marker.start&&marker.start!==Number(start))||
     (durationEdited&&marker.end!==initial.marker.end&&(marker.end===undefined?0:marker.end-(marker.start??0))!==Number(duration))||
     (onResolve!==(initial.marker.onResolve??'keep')&&(marker.onResolve??'keep')!==(initial.marker.onResolve??'keep')&&(marker.onResolve??'keep')!==onResolve)){
    setConflict(true);setError(text('AI 标记已被其他操作更新，草稿已保留，请核对后载入最新标记。'));return;
  }
  if(markerTargetIdentity(target)===markerTargetIdentity(initial.marker.target))setTarget(marker.target);
  if(color===markerColor(initial.marker))setColor(markerColor(marker));
  if(onResolve===(initial.marker.onResolve??'keep'))setOnResolve(marker.onResolve??'keep');
  if(notes===(initial.marker.notes??''))setNotes(marker.notes??'');
  if(attachmentsUnchanged)setAttachments(currentAttachments);
  if(!startEdited)setStart(displayMarkerSeconds(marker.start??0));
  if(!durationEdited)setDuration(displayMarkerSeconds(marker.end===undefined?0:marker.end-(marker.start??0)));
  setInitial({marker:structuredClone(marker),revision});
 },[marker,revision,busy]);
 const run=async(body?:Record<string,unknown>,onSaved?:(attachments:readonly MarkerAttachment[]|undefined)=>void):Promise<boolean>=>{
  setBusy(true);setError('');try{
   const created=await creation?.save();
   if(!body)return true;
   if(created)body={...body,expectedRevision:Math.max(Number(body.expectedRevision),created.revision)};
   const result=await command('markers',body) as {document?:{revision:number;timeMarkers?:Record<string,{attachments?:readonly MarkerAttachment[]}>}}|undefined;
   if(result?.document){
    committedRevision.current=result.document.revision;
    onSaved?.(result.document.timeMarkers?.[marker.id]?.attachments);
   }
   return true;
  }catch(cause){setError(String(cause));return false;}finally{setBusy(false);}
 };
 const readUpdate=():MarkerUpdate|null=>{
  const original=initial.marker,update:MarkerUpdate=newNote?{id:marker.id,timeSpace:'none',label:marker.label,color,origin:'user',onResolve}:{id:marker.id};
  if(color!==markerColor(original))update.color=color;
  if(notes!==(original.notes??''))update.notes=notes||null;
  if(markerTargetIdentity(target)!==markerTargetIdentity(original.target))update.target=target??null;
  if(proEditing&&JSON.stringify(proControls)!==JSON.stringify(original.intent?.kind==='pro-edit'?original.intent.controls??[]:[]))update.intent={kind:'pro-edit',controls:proControls};
  if(onResolve!==(original.onResolve??'keep'))update.onResolve=onResolve;
  if(original.start!==undefined){
  const at=startEdited?Number(start):original.start,length=durationEdited?Number(duration):(original.end===undefined?0:original.end-original.start);
  if(!start.trim()||!duration.trim()||!Number.isFinite(at)||!Number.isFinite(length)||length<0)return null;
  if(at!==original.start)update.start=at;
  if(at!==original.start||length!==(original.end===undefined?0:original.end-original.start))update.end=length===0?null:at+length;
  }
  return update;
 };
 const changedTypes=Object.fromEntries(Object.entries(typeChanges).filter(([key,name])=>name!==(types[key]??'')));
 const renamedType=Object.keys(changedTypes).length>0;
 const draft=readUpdate();
 const newNoteContent=Boolean(notes.trim()||attachments.length);
 const hasDraft=preparingAttachments||attachmentState.hasFailed||(newNote?newNoteContent:!draft||Object.keys(draft).length>1||!sameMarkerAttachments(attachments,initial.marker.attachments)||renamedType);
 const save=async(closeAfter=true):Promise<boolean>=>{
  if(savedNewNote.current)return true;
  if(!await attachmentState.settled())return false;
  await frame.current?.work;
  const screenshot=(startEdited?Number(start):initial.marker.start)===frame.current?.time?frame.current?.file:undefined;
  if(conflict)return false;
  if(pending.current){const result=await pending.current;if(result&&closeAfter)close();return result;}
  const files=attachmentDraft.current,update=readUpdate();
  if(newNote&&!notes.trim()&&!files.length){if(closeAfter)close();return true;}
  if(!update){setError(text('请输入有效时间和非负时长。'));return false;}
  const nextAttachments=sameMarkerAttachments(files,initial.marker.attachments)?undefined:files;
  if(initial.marker.origin==='agent'&&(Object.keys(update).length>1||nextAttachments||screenshot||renamedType))update.origin='user';
  const changed=Object.keys(update).length>1||nextAttachments!==undefined||screenshot!==undefined;
  if(!changed&&!renamedType&&!creation){if(closeAfter)close();return true;}
  if(locked)return false;
  const upsert=changed?markerUpsert(update,nextAttachments,screenshot):{operation:'upsert',markers:[]};
  pending.current=run(changed||renamedType?{...upsert,types:changedTypes,expectedRevision:initial.revision}:undefined,
   nextAttachments===undefined?undefined:saved=>{
    setAttachments(savedMarkerAttachments(saved));
    setInitial(previous=>({...previous,marker:{...previous.marker,attachments:saved}}));
   });
  const result=await pending.current;pending.current=undefined;if(result){if(frame.current)frame.current.file=undefined;setTypeChanges({});setStartEdited(false);setDurationEdited(false);if(newNote)savedNewNote.current=true;if(newNote||closeAfter)close();}return result;
 };
 const removeIds=selectedMarkerIds?.includes(marker.id)?[...new Set(selectedMarkerIds)]:[marker.id];
 const remove=async()=>{
  if(locked||busy||creation||pending.current)return false;
  pending.current=run({operation:'remove',ids:removeIds,expectedRevision:revision});
  const result=await pending.current;pending.current=undefined;if(result)close();return result;
 };
 useImperativeHandle(ref,()=>({save,remove,revision:()=>committedRevision.current}));
 const attachmentFeedback=<MarkerAttachmentFeedback state={attachmentState} locked={locked} busy={busy}/>;
 const reloadDraft=()=>{setInitial({marker:structuredClone(marker),revision});setProControls(marker.intent?.kind==='pro-edit'?marker.intent.controls??[]:[]);setColor(markerColor(marker));setNotes(marker.notes??'');setStart(displayMarkerSeconds(marker.start??0));setDuration(displayMarkerSeconds(marker.end===undefined?0:marker.end-(marker.start??0)));setStartEdited(false);setDurationEdited(false);setTypeChanges({});setOnResolve(marker.onResolve??'keep');setTarget(marker.target);attachmentState.reset(savedMarkerAttachments(marker.attachments));setConflict(false);setError('');};
 const proOptions=proEditing&&<fieldset className="studio-pro-options"><legend>{locale==='en'?'What would you like to edit?':'你希望自己编辑什么？'}</legend><div className="studio-pro-options-grid">{proChoices.map(([value,zh,en])=><label key={value}><Checkbox data-telemetry-id={`pro.marker.${value}`} aria-label={locale==='en'?en:zh} checked={proControls.includes(value)} disabled={locked||busy} onCheckedChange={checked=>setProControls(current=>checked?[...current,value]:current.filter(item=>item!==value))}/>{locale==='en'?en:zh}</label>)}</div>{!pointNote&&<p>{locale==='en'?'Optional shortcuts help your Agent understand the request. Add details below.':'可选，帮助 Agent 理解需求；也可以直接在下方说明。'}</p>}</fieldset>;
 if(pointNote&&proEditing){
  const composer:PointNoteComposer={text,value:notes,setValue:setNotes,attachments,setAttachments,drafts:attachmentDraft,preparing:preparingAttachments,attachmentState,busy,error,field:notesInput,add:addAttachments,send:()=>save(),remove:async operation=>{await operation();},discard:close,empty:!notes&&!attachments.length,editing:true,ranged:Number(duration)>0,setRanged:enabled=>{setDuration(enabled?'3':'0');setDurationEdited(true);},keep:onResolve==='keep',setKeep:keep=>setOnResolve(keep?'keep':'delete')};
  const editSketchAction=marker.timeSpace==='project'&&!locked&&aiMarkers?.editSketch?<Button type="button" variant="ghost" size="sm" className="studio-edit-sketch-btn" data-telemetry-id="markers.sketch.edit" onClick={()=>{close();aiMarkers.editSketch!(marker.id);}}><Pencil size={12}/><span>{text(marker.sketch?.items.length?'编辑笔迹':'画布写画')}</span></Button>:undefined;
  return <div className="studio-pro-editor" data-studio-draft={hasDraft||undefined}><PointNoteBody pro composer={composer} number={marker.number} color={color} locked={locked} onCancel={close} onDelete={async()=>{await remove();}} deleteLabel={locale==='en'?'Remove split choice':'移除拆分选择'} deleteDisabled={Boolean(creation)||conflict} access={{assetUrl,preview}} header={pointNote.header} options={<>{proOptions}{editSketchAction}{error&&<Button data-telemetry-id="markers.reload" type="button" variant="ghost" size="sm" onClick={reloadDraft}>{locale==='en'?'Reload split request':'重新载入拆分需求'}</Button>}</>}/></div>;
 }
 const typeName=typeChanges[color]??types[color]??'';
 const typeOptions=Object.entries({...types,...typeChanges,[color]:typeName});
 const typeLabel=(value:string,name:string)=>name||`${text('未命名类型')} · ${text(MARKER_COLORS.find(item=>item.value===value)?.label??value)}`;
 return <form className="studio-marker-form" data-studio-draft={hasDraft||undefined} style={{'--marker-color':markerTone(color)} as CSSProperties} onSubmit={event=>{event.preventDefault();void save();}}>
  <div className="studio-marker-form-body">
  {deleting&&<p className="studio-marker-deletion-status">{text(marker.intent?.kind==='delete-standard-audio'?'这次音频引用已静音，等待 Agent 检查依赖并删除；取消标记会恢复原来的静音状态，素材原文件保留。':'此标记用于删除图层。Agent 验证图层已删除后会自动清理；取消标记会恢复原可见状态。')}</p>}
  {creation&&(creation.error?<p role="alert">{text('AI 标记尚未保存，输入内容已保留。')}<Button data-telemetry-id="markers.retry-save" type="button" variant="ghost" size="sm" disabled={locked||busy} onClick={()=>void save(false)}>{text('重试保存')}</Button></p>:creation.saving?<p role="status">{text('正在保存…')}</p>:null)}
  {(marker.origin==='agent'||marker.completion)&&<div className="studio-marker-statuses">{marker.origin==='agent'&&<Badge variant="secondary" size="sm" className="studio-marker-agent-badge">{text('Agent 创建')}</Badge>}{marker.completion&&<Badge variant="secondary" size="sm" tone="accent" className="studio-marker-resolved-badge"><Check size={12}/>{text('Agent 已修改')}</Badge>}</div>}
  {proOptions}
  {(marker.anchor||marker.sketch?.items.length)&&<section className="studio-marker-target-info studio-marker-position-info" title={text('AI 优先根据时间、画面位置和备注定位，关联对象仅供参考。')}><div className="studio-marker-field-heading"><small>{text(marker.sketch?.items.length?'画面笔迹':'画面位置')}</small>{marker.timeSpace==='project'&&!locked&&!deleting&&aiMarkers?.editSketch&&<Button type="button" variant="ghost" size="sm" className="studio-edit-sketch-btn" data-telemetry-id="markers.sketch.edit" onClick={()=>{close();aiMarkers.editSketch!(marker.id);}}><Pencil size={12}/><span>{text(marker.sketch?.items.length?'编辑笔迹':'画布写画')}</span></Button>}</div>{marker.anchor&&<b>X {Number(marker.anchor.x.toFixed(1))} · Y {Number(marker.anchor.y.toFixed(1))}</b>}</section>}
  {marker.anchor&&document&&schema&&<label className="studio-marker-object-option"><Checkbox data-telemetry-id="markers.target.associate" aria-label={text('关联对象')} checked={Boolean(target)} disabled={locked||busy} onCheckedChange={checked=>{if(!checked)lastTarget.current=target;setTarget(checked?(lastTarget.current??{kind:'instance',instanceId:Object.keys(document.instances).find(id=>id!==document.rootInstanceId)??document.rootInstanceId}):undefined);setEditingTarget(Boolean(checked));}}/>{text('关联对象')}<small>{text('可选')}</small></label>}
  {target&&document&&schema&&<section className="studio-marker-target-info"><div className="studio-marker-field-heading"><small>{text(marker.anchor?'关联对象（辅助参考）':'修改目标')}</small><Button data-telemetry-id="markers.target.change" type="button" variant="ghost" size="icon-xs" disabled={locked||busy||deleting} aria-label={text('重新关联目标')} onClick={()=>setEditingTarget(value=>!value)}><Pencil size={12}/></Button></div><b>{((markerTargetIdentity(target)===markerTargetIdentity(marker.target)?marker.targetInfo?.name??marker.context?.name:undefined)??(target.kind==='component'?target.componentId:document.instances[target.instanceId]?.name??document.instances[target.instanceId]?.componentId??target.instanceId))}</b>{target.kind==='parameter'&&<code>{[target.parameter,target.effectId,target.name,target.rowId,target.column].filter(value=>value!==undefined).join(' / ')}</code>}{target.kind==='timing'&&<small>{text(target.channel==='time-remap'?'时间与速度':'片段时间')}</small>}{target.kind==='component'&&<p>{text('这是组件定义标记，修改可能影响所有使用这个组件的实例。')}</p>}{marker.targetStatus==='missing'&&markerTargetIdentity(target)===markerTargetIdentity(marker.target)&&<p role="alert">{text(deleting?'目标图层已不存在，等待 Agent 验证并完成此请求。':marker.anchor?'关联对象已失效，AI 仍可根据画面位置和备注定位。':'目标已失效，备注已保留。请重新指定修改目标。')}</p>}{editingTarget&&target&&<MarkerTargetPicker target={target} document={document} schema={schema} disabled={locked||busy} change={setTarget}/>}</section>}
  {(marker.agentComment||marker.completion)&&<div className="studio-marker-agent-comment"><MarkerAgentComment marker={marker}/>
   {marker.completion&&<Button data-telemetry-id="markers.reopen" type="button" size="sm" variant="ghost" disabled={locked||busy} onClick={()=>void run({operation:'upsert',markers:[{id:marker.id,completion:null}],expectedRevision:initial.revision})}>{text('重新设为待处理')}</Button>}
  </div>}
  {marker.start!==undefined&&<div className="studio-marker-times"><label><span>{text('时间')}</span><span className="studio-marker-time-input"><Input data-telemetry-id="markers.start" aria-label={text('AI 标记时间')} type="number" required step="any" value={start} disabled={locked||busy} onChange={event=>{setStart(event.target.value);setStartEdited(true);}}/><small>s</small></span></label><label><span>{text('范围时长')}</span><span className="studio-marker-time-input"><Input data-telemetry-id="markers.duration" aria-label={text('AI 标记范围时长')} type="number" required step="any" min={0} value={duration} disabled={locked||busy} onChange={event=>{setDuration(event.target.value);setDurationEdited(true);}}/><small>s</small></span></label></div>}
  {marker.timeSpace==='source'&&owner&&<p className="studio-marker-owner">{owner} · {text('原件时间')}</p>}
  <div className="studio-marker-notes-field" onDragOver={event=>{if(Array.from(event.dataTransfer.types).includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=locked||busy?'none':'copy';}}} onDrop={event=>{if(!event.dataTransfer.files.length)return;event.preventDefault();event.stopPropagation();addAttachments(Array.from(event.dataTransfer.files));}}>
   <div className="studio-marker-notes-heading"><label htmlFor={notesId}>{text('评论')}</label><div className="studio-marker-ai-visible"><MarkerAttachmentPicker disabled={locked||busy||preparingAttachments} add={addAttachments}/><small>{text('AI 可见')}</small><Help label={text('AI 可见说明')} description={text('Agent 可以读取这条评论和你添加的附件。')} contentClassName="studio-marker-help" telemetryId="markers.comment.help"/></div></div>
   <MarkerAttachmentStrip items={attachments} assetUrl={assetUrl} preview={preview} disabled={locked||busy||preparingAttachments} remove={index=>setAttachments(attachmentDraft.current.filter((_,at)=>at!==index))}/>
   {preparingAttachments&&<small role="status">{text('正在准备附件…')}</small>}
   {attachmentFeedback}
   <Textarea data-telemetry-id="markers.text" id={notesId} ref={notesInput} aria-label={text('AI 标记评论')} placeholder={proEditing?(locale==='en'?'For example: make this title editable, keeping its current animation.':'例如：把这里的标题拆出来，方便改字和位置，保留原动画。'):text('说明希望 AI 修改的内容…')} value={notes} disabled={locked||busy} onInput={collapseUndoSelection} onChange={event=>setNotes(event.target.value)} onPaste={event=>{const files=Array.from(event.clipboardData.files);if(files.length){event.preventDefault();addAttachments(files);}}}/>
  </div>
  {marker.stale&&<p role="status">{text('素材已变化，请核对这个 AI 标记。')}</p>}{marker.projectionError&&<p role="status">{text(marker.projectionError)}</p>}
  {marker.timeSpace==='source'&&<div className="studio-marker-occurrences"><span>{text('工程中位置')}</span>{marker.occurrences.map((hit,index)=><Button data-telemetry-id="markers.occurrence" type="button" variant="ghost" size="sm" key={index} onClick={()=>select(representativeTime(hit))}>{displayMarkerSeconds(hit.start)}s{hit.end===hit.start?'':`–${displayMarkerSeconds(hit.end)}s`}</Button>)}</div>}
  {error&&<p role="alert">{text(error)}<Button data-telemetry-id="markers.reload" type="button" variant="ghost" size="sm" onClick={reloadDraft}>{text('载入最新 AI 标记')}</Button></p>}
  </div>
  {!proEditing&&<section className="studio-marker-classification" aria-label={text('类型')}>
   <div className="studio-marker-type-field"><div className="studio-marker-type-control"><label htmlFor={`marker-type-${marker.id}`}>{text('类型')}</label>
    {editingType?<div className="studio-marker-type-name"><span className="studio-marker-color-dot" aria-hidden="true"/><Input data-telemetry-id="markers.type-name" id={`marker-type-${marker.id}`} aria-label={text('AI 标记类型名称')} placeholder={text('输入类型名称')} value={typeName} disabled={locked||busy} onChange={event=>setTypeChanges(current=>({...current,[color]:event.target.value}))}/></div>:<Select value={color} onValueChange={setColor} disabled={locked||busy}><SelectTrigger id={`marker-type-${marker.id}`} data-telemetry-id="markers.type" aria-label={text('AI 标记类型')}><SelectValue><span className="studio-marker-color-dot"/>{typeName||text('未命名类型')}</SelectValue></SelectTrigger><SelectContent>{typeOptions.map(([value,name])=><SelectItem data-telemetry-id="markers.type.item" key={value} value={value}><span className="studio-marker-color-dot" style={{'--marker-color':markerTone(value)} as CSSProperties}/>{typeLabel(value,name)}</SelectItem>)}</SelectContent></Select>}
    <Button type="button" size="sm" variant="ghost" data-telemetry-id="markers.type.rename" aria-label={text(editingType?'收起类型名称':'编辑类型')} aria-expanded={editingType} disabled={locked||busy} onClick={()=>setEditingType(value=>!value)}><Pencil size={12}/>{text(editingType?'收起':'编辑类型')}</Button></div>
   </div>
  </section>}
  <ActionBar>{newNote?<Button type="button" variant="ghost" size="sm" data-telemetry-id="notes.add.cancel" disabled={busy} onClick={close}>{text('取消')}</Button>:<Button type="button" className="studio-marker-delete" data-telemetry-id="markers.delete" variant="ghost" size="sm" title={removeIds.length>1?text('删除选中 AI 标记'):undefined} disabled={locked||busy||Boolean(creation)} onClick={()=>void remove()}><Trash2 size={14}/>{text(deleting?'取消删除':'删除')}</Button>}<div className="studio-marker-resolve-actions"><MarkerKeepSwitch ordinary={!marker.intent} checked={onResolve==='keep'} onChange={keep=>setOnResolve(keep?'keep':'delete')} disabled={locked||busy||deleting||conflict} telemetry="markers.details.keep"/><Button type="submit" size="sm" data-telemetry-id={proEditing?'pro.save-marker':'markers.save'} disabled={locked||busy||preparingAttachments||capturingFrame||conflict||(newNote&&!newNoteContent)}>{proEditing?(locale==='en'?'Save request':'保存拆分标记'):text('保存')}</Button></div></ActionBar>
 </form>;
});
