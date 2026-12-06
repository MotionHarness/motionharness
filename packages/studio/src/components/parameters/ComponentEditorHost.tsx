import {flushSync} from 'react-dom';
import { localizeMessage } from "@motionharness/core/i18n";
import { parameterPresentation } from "../../lib/parameter-labels.js";
import {BoundParameterField} from './BoundParameterField.js';
import {AssetPicker} from '../assets/deferred-assets.js';
import type {AssetInfo} from '../assets/types.js';
import type {AssetReference} from '@motionharness/sdk';
import { useStudioI18n } from "../../lib/i18n.js";
import { Component, memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { CompositionSchema } from "@motionharness/sdk";
import type { CompositionDocument } from "@motionharness/core/composition";
import { resolveControlProTarget } from "@motionharness/core/composition-editor";
import type { WorkRuntime } from "../../studio/work-runtime.js";
import { Button } from "@motionharness/ui/button";
import { CornerFrame } from "@motionharness/ui/decoration";
import { FieldGroup } from "@motionharness/ui/field";
class ControlBoundary extends Component<{children:ReactNode;revision:number},{error:string;revision:number}> {
  state={error:"",revision:this.props.revision};
  // Retry failures on a new revision without remounting every healthy field.
  static getDerivedStateFromProps(props:{revision:number},state:{revision:number}) {
    return props.revision===state.revision?null:{error:"",revision:props.revision};
  }
  static getDerivedStateFromError(cause:unknown){return {error:cause instanceof Error?cause.message:String(cause)};}
  render(){return this.state.error?<ControlFailure error={this.state.error}/>:this.props.children;}
}
function ControlFailure({error}:{error:string}){const {text}=useStudioI18n();return <p role="alert" className="studio-field-error">{text("自定义控件无法显示：{0}",[error])}</p>;}
function BoundControl({create}:{create:()=>ReactNode}){return create();}
interface ComponentEditorHostProps {
 runtime:Pick<WorkRuntime,'renderControl'>;schema:CompositionSchema;document:CompositionDocument;instanceId:string;buildId:string;time:number;locked:boolean;
 read?<T>(path:string):Promise<T>;
 assetPreview?(hash:string,signal:AbortSignal):Promise<AssetInfo>;
 replaceAsset?(instanceId:string,parameter:string,file:File):Promise<void>;
 placement?:"inspector"|"toolbar"|"overlay"|"standard";
 onOpenPro?(target:{instanceId:string;parameter?:string}):void|Promise<void>;
 onFieldStart?():void;
 onFieldPreview?(instanceId:string,parameter:string,value:unknown):void;
 command(route:string,change:Record<string,unknown>):Promise<unknown>;
}
interface ControlVersion {instanceId:string;time:number;expectedRevision:number;expectedBuildId:string}
type RunCommand=(route:string,change:Record<string,unknown>)=>Promise<void>;
type ReplaceBoundAsset=(version:ControlVersion,instanceId:string,parameter:string,file:File)=>Promise<void>;
function sameVersion(a:ControlVersion,b:ControlVersion) {
 return a.instanceId===b.instanceId&&a.expectedRevision===b.expectedRevision&&a.expectedBuildId===b.expectedBuildId;
}

export function ComponentEditorHost({runtime,schema,document,instanceId,buildId,time,locked,placement="inspector",command,read,assetPreview,replaceAsset,onFieldStart,onFieldPreview,onOpenPro}:ComponentEditorHostProps) {
 const [pending,setPending]=useState(false),[error,setError]=useState("");
 const mounted=useRef(false),pendingWrite=useRef(false);
 const controlRoot=useRef<HTMLElement>(null),writeCompletion=useRef<Promise<boolean>|undefined>(undefined);
 const version={instanceId,time,expectedRevision:document.revision,expectedBuildId:buildId};
 const committed=useRef({version,locked,command,read,assetPreview,replaceAsset,onOpenPro,document,schema});
 // A suspended render must not change the ports, version, or lock of the UI
 // that is still visible. Publish one snapshot only after React commits it.
 useLayoutEffect(()=>{committed.current={version,locked,command,read,assetPreview,replaceAsset,onOpenPro,document,schema};});
 useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const reportError=useCallback((cause:unknown)=>{if(mounted.current)setError(cause instanceof Error?cause.message:String(cause));},[]);
 // Native and author controls can invoke these Promise ports from a child
 // layout effect, before this host's layout effect publishes its snapshot.
 // Let the synchronous commit finish first; validate the original request
 // against that committed snapshot rather than rebinding it to a newer version.
 const run=useCallback<RunCommand>(async(route,change)=>{
  await Promise.resolve();
  if(!mounted.current)throw new Error("控件已卸载，请使用当前选中元素的控件。");
  const current=committed.current;
  if(change.instanceId!==current.version.instanceId||change.expectedBuildId!==current.version.expectedBuildId||change.expectedRevision!==current.version.expectedRevision){
   const cause=new Error("工程版本已变化，请使用更新后的组件控件。");reportError(cause);throw cause;
  }
  if(change.time!==current.version.time){
   const cause=new Error("播放时间已变化，请使用当前时间的组件控件。");reportError(cause);throw cause;
  }
  if(current.locked||pendingWrite.current)throw new Error("当前无法编辑，请等待操作完成。");
  // The request owns this lock. Rendering an older pending state cannot release it.
  pendingWrite.current=true;setPending(true);setError("");
  let finish!:(success:boolean)=>void,success=false;
  const completion=new Promise<boolean>(resolve=>{finish=resolve;});writeCompletion.current=completion;
  try{await current.command(route,change);success=true;}catch(cause){reportError(cause);throw cause;}finally{pendingWrite.current=false;setPending(false);finish(success);if(writeCompletion.current===completion)writeCompletion.current=undefined;}
 },[reportError]);
 const assetPorts=useMemo(()=>({
  read:async<T,>(path:string)=>{
   await Promise.resolve();
   const port=committed.current.read;
   if(!mounted.current||!port)throw new Error('素材读取端口已不可用，请使用当前控件。');
   return port<T>(path);
  },
  preview:async(hash:string,signal:AbortSignal)=>{
   await Promise.resolve();
   const port=committed.current.assetPreview;
   if(!mounted.current||!port)throw new Error('素材预览端口已不可用，请使用当前控件。');
   return port(hash,signal);
  },
 }),[]);
 const replaceBoundAsset=useCallback<ReplaceBoundAsset>(async(bound,id,parameter,file)=>{
  await Promise.resolve();
  const current=committed.current;
  // System file/font pickers can finish after the bound control has changed.
  if(!mounted.current||!sameVersion(current.version,bound)||!current.replaceAsset)
   throw new Error('工程版本已变化，请重新选择素材。');
  return current.replaceAsset(id,parameter,file);
 },[]);
 const navigate=useCallback(async(bound:ControlVersion & {control:string},target:{instanceId:string;parameter?:string})=>{
  await Promise.resolve();
  if(!mounted.current||bound.expectedBuildId!==committed.current.version.expectedBuildId)throw new Error('控件来源已变化，请使用当前面板。');
  const focused=window.document.activeElement;
  const input=focused instanceof HTMLElement&&controlRoot.current?.contains(focused)?focused:undefined;
  // A PRO click must finish the current field before hiding its editor.
  flushSync(()=>input?.blur());
  await Promise.resolve();
  const completion=writeCompletion.current;
  if(completion&&!await completion)throw new Error('请先修正当前输入，再进入 PRO。');
  await Promise.resolve();
  flushSync(()=>{});
  if(input?.isConnected&&input.getAttribute('aria-invalid')==='true')throw new Error('请先修正当前输入，再进入 PRO。');
  const current=committed.current;
  if(!mounted.current||bound.expectedBuildId!==current.version.expectedBuildId||bound.instanceId!==current.version.instanceId)throw new Error('控件来源已变化，请使用当前面板。');
  if(current.locked||!current.onOpenPro)throw new Error('当前无法进入 PRO，请稍后再试。');
  const resolved=resolveControlProTarget(current.document,current.schema,{...bound,...current.version},{$instance:target.instanceId},target.parameter);
  await current.onOpenPro(resolved);
 },[]);
 return <ControlContents runtime={runtime} schema={schema} document={document} instanceId={instanceId} buildId={buildId} time={time} locked={locked} placement={placement}
  controlRoot={controlRoot} navigate={navigate} onFieldStart={onFieldStart} onFieldPreview={onFieldPreview} pending={pending} error={error} run={run} reportError={reportError}
  read={read?assetPorts.read:undefined} assetPreview={assetPreview?assetPorts.preview:undefined} replaceAsset={replaceAsset?replaceBoundAsset:undefined}/>;
}

type ControlContentsProps=Omit<ComponentEditorHostProps,'command'|'replaceAsset'|'onOpenPro'>&{
 controlRoot:RefObject<HTMLElement|null>;navigate(bound:ControlVersion & {control:string},target:{instanceId:string;parameter?:string}):Promise<void>;
 pending:boolean;error:string;run:RunCommand;reportError(cause:unknown):void;replaceAsset?:ReplaceBoundAsset;
};
// Transport callback churn does not invalidate controls. Every visual or binding
// input is an explicit prop; React context still updates localization normally.
const ControlContents=memo(function ControlContents({runtime,schema,document,instanceId,buildId,time,locked,placement="inspector",pending,error,run,reportError,read,assetPreview,replaceAsset,onFieldStart,onFieldPreview,controlRoot,navigate}:ControlContentsProps) {
 const {text,locale}=useStudioI18n();
 const definition=schema.components[document.instances[instanceId].componentId];
 const controls=Object.entries(definition.controls??{}).filter(([,control])=>control.placement===placement);
 const actions=placement==="inspector"?Object.entries(definition.actions??{}):[];
 const version={instanceId,time,expectedRevision:document.revision,expectedBuildId:buildId};
 if(!controls.length&&!actions.length)return null;
 const floating=placement==='toolbar'||placement==='overlay';
 return <FieldGroup asChild variant={floating?undefined:'inset'}><section ref={controlRoot} className="studio-component-editor" data-mh-ui-backdrop={floating?'':undefined} data-placement={placement} aria-label={text("组件自定义编辑")}>
  {actions.length>0&&<div className="studio-component-actions">{actions.map(([name,action])=><Button data-telemetry-id="components.parameters.component-editor-host.button.001" key={name} variant="outline" size="sm" title={action.description} disabled={locked||pending} onClick={()=>void run("component/action",{...version,action:name}).catch(()=>{})}>{action.label}</Button>)}</div>}
  {controls.map(([name,metadata])=>{
   const key=`${buildId}:${instanceId}:${name}`;
   const control=<section key={key} className="studio-custom-control" aria-label={text(metadata.label)}>
    {placement === "standard" ? <header className="studio-standard-heading">{localizeMessage(metadata.label, 'en') !== localizeMessage(metadata.label, 'zh-CN') && <small lang={locale === 'en' ? 'zh-CN' : 'en'}>{localizeMessage(metadata.label, locale === 'en' ? 'zh-CN' : 'en')}</small>}<strong>{text(metadata.label)}</strong></header> : <strong>{text(metadata.label)}</strong>}{metadata.description&&<p className="studio-field-description">{text(metadata.description)}</p>}
    <fieldset disabled={locked||pending} aria-busy={pending}>
      <ControlBoundary revision={document.revision}><BoundControl create={()=>runtime.renderControl(schema,document,{...version,control:name},{
        locale,
        openPro:navigate,
        renderField:(reference,fieldName,sourceParameter,value,readonly,onChange,targets)=>{
          const parameter=sourceParameter.kind==='asset'?parameterPresentation(sourceParameter,locale):sourceParameter,id=reference.$instance;
          const contextKey=`${buildId}:${document.revision}:${time}:${id}:${fieldName}`;
          const disabled=locked||pending||readonly;
          return <BoundParameterField density={placement==="standard"?"comfortable":"compact"} key={`${id}:${fieldName}`} testId={`control-field-${id}-${fieldName}`} parameter={sourceParameter} value={value} contextKey={contextKey} disabled={disabled}
            markerTarget={targets.length===1?{kind:'parameter',instanceId:id,parameter:fieldName}:undefined}
            onStart={onFieldStart}
            onPreview={targets.length===1&&onFieldPreview?(next)=>onFieldPreview(id,fieldName,next):undefined}
            onCommit={next=>onChange(next as import('@motionharness/sdk').EditableValue)}
            onReset={placement === "standard" ? async()=>{await run("component/control",{...version,control:name,operations:[{type:"reset",parameters:targets}]});}:undefined}
            assetEditor={parameter.kind==='asset'&&read&&assetPreview&&replaceAsset?<AssetPicker value={value as AssetReference} accept={parameter.accept} optional={parameter.optional} label={parameter.label} disabled={disabled} contextKey={contextKey} read={read} preview={assetPreview} onChoose={onChange} onReplace={file=>replaceAsset(version,id,fieldName,file)}/>:undefined}/>;
        },
        onError:reportError,
        commit:async(request,operations)=>run("component/control",{...request,operations}),
        invoke:async(request)=>run("component/action",{...request}),
      })}/></ControlBoundary>
    </fieldset>
   </section>;
   return floating?control:<CornerFrame key={key} asChild tone="neutral" surface>{control}</CornerFrame>;
  })}
  {pending&&<p role="status">{text("正在应用组件修改…")}</p>}{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
 </section></FieldGroup>;

});
