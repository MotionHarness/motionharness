import {createContext,useContext,useEffect,useRef,useState,type ReactNode,type HTMLAttributes} from 'react';
import {ArrowRight,Check,Copy,Layers,MousePointer2,X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription,DialogFooter} from '@motionharness/ui/dialog';
import {StudioChrome} from '../../lib/theme.js';
import {useStudioI18n} from '../../lib/i18n.js';
import type {TimeMarker} from '@motionharness/sdk';
import type {StudioRequest} from '../../studio/transport.js';
import {emitStudioTelemetry} from '../../studio/ui-telemetry.js';

export interface ProHandoff {directory:string;instanceIds:string[];time:number;requests:{id:string;requestVersion:number}[]}
interface SplitEditor {id:string;render(close:()=>void):ReactNode;close():void}
interface Workflow {projectType:'standard'|'pro';active:boolean;marking:boolean;locked:boolean;pending:number;handoff?:ProHandoff;error:string;copied:boolean;prompt:string;editor?:SplitEditor;start():void;finish():void;cancel():void;open():void;copy():void;dismiss():void;visible:boolean}
const Context=createContext<Workflow|null>(null);
export const useProWorkflow=()=>useContext(Context);
export const proRequestIds=(markers?:Record<string,TimeMarker>,includeCompleted=false)=>Object.entries(markers??{}).filter(([,marker])=>marker.intent?.kind==='pro-edit'&&marker.origin!=='agent'&&(includeCompleted||!marker.completion)).map(([id])=>id);
function ProGlass({className,...props}:HTMLAttributes<HTMLDivElement>){
 return <StudioChrome style={{display:'contents'}}><div {...props} className={`studio-point-note-body ${className??''}`} data-mh-ui-glass="dense"/></StudioChrome>;
}

export function ProWorkflowProvider({disabled=false,projectType,projectDirectory,marking,onMarkingChange,onDiscard,onReveal,markers,handoff,request,locked,editor,children}:{
 /** No Pro handoff in this product: children render without the workflow. */
 disabled?:boolean;
 projectType:'standard'|'pro';projectDirectory?:string;marking:boolean;onMarkingChange(value:boolean):Promise<void>|void;
 onDiscard():Promise<void>|void;onReveal?(result:ProHandoff):void;markers?:Record<string,TimeMarker>;handoff?:ProHandoff;request:StudioRequest;locked:boolean;editor?:SplitEditor;children:ReactNode;
}){
 const {locale}=useStudioI18n(),zh=locale!=='en';
 // The host's owned capture tab must seek without an interactive focus trap.
 const capturing=new URLSearchParams(location.search).get('telemetry')==='preview';
 const pending=proRequestIds(markers).length;
 const [active,setActive]=useState(!capturing&&(marking||pending>0)),[busy,setBusy]=useState(false),[error,setError]=useState(''),[copied,setCopied]=useState(false),[dismissed,setDismissed]=useState(false);
 const running=useRef(false);
 const prompt=zh?'请读取当前工程的 Pro 拆分需求，将所选内容拆成可编辑图层，并在拆分范围内把原有动画转为可编辑关键帧。需要在画布上调整的对象应能直接点选、拖动，选框贴合对象；纯绘制内容不单独建图层。':'Read this project’s Pro split requests. Split the selected content into editable layers and convert its existing motion to editable keyframes within the requested scope. Objects meant for canvas editing should be directly selectable and draggable with a close-fitting outline. Keep drawing-only content out of the layer list.';
 useEffect(()=>{if(!capturing&&(marking||pending>0))setActive(true);if(marking)setCopied(false);},[marking,pending,capturing]);
 useEffect(()=>{setDismissed(false);},[marking,pending,JSON.stringify(handoff)]);
 const run=(work:()=>Promise<void>)=>{if(running.current||locked)return;running.current=true;setBusy(true);setError('');void work().catch(cause=>setError(String(cause instanceof Error?cause.message:cause))).finally(()=>{running.current=false;setBusy(false);});};
 const open=()=>run(async()=>{
  if(!handoff)return;
  await onMarkingChange(false);
  if(projectType==='pro'&&projectDirectory===handoff.directory&&onReveal){onReveal(handoff);emitStudioTelemetry(document,'pro.result_opened',{item_count:handoff.instanceIds.length});setActive(false);setDismissed(true);return;}
  const result=await request<{url:string}>('project/launch',{operation:'open',directory:handoff.directory});
  const target=new URL(result.url,window.location.href);
  if(target.origin!==window.location.origin||target.username||target.password)throw new Error(zh?'工程宿主地址无效':'Invalid project host address');
  target.hash=`mh-pro-result=${encodeURIComponent(JSON.stringify({time:handoff.time,instanceIds:handoff.instanceIds}))}`;
  emitStudioTelemetry(document,'pro.result_opened',{item_count:handoff.instanceIds.length});
  window.location.assign(target.href);
 });
 const value:Workflow={projectType,active:!capturing&&active,marking,locked:locked||busy,pending,handoff,error,copied,prompt,editor,visible:!capturing&&(active||!dismissed&&(Boolean(handoff)||Boolean(error))),
  start:()=>{setDismissed(false);if(handoff&&pending===0&&projectType==='standard'){open();return;}run(async()=>{await onMarkingChange(true);setActive(true);});},
  finish:()=>run(async()=>{await onMarkingChange(false);setActive(true);}),
  cancel:()=>run(async()=>{await onMarkingChange(false);await onDiscard();setActive(false);setCopied(false);setDismissed(true);}),open,
  dismiss:()=>setDismissed(true),
  copy:()=>run(async()=>{await onMarkingChange(false);await navigator.clipboard.writeText(prompt);setCopied(true);}),
 };
 return disabled?<>{children}</>:<Context.Provider value={value}>{children}</Context.Provider>;
}

function ProSplitPrompt({flow,ready,open}:{flow:Workflow;ready:boolean;open:boolean}){
 const {locale}=useStudioI18n(),zh=locale!=='en',primary=useRef<HTMLButtonElement>(null);
 const current=ready?3:flow.copied?2:1;
 const steps=[
  {title:zh?'复制并发送提示词':'Copy and send the prompt',description:zh?'复制下方提示词，粘贴到当前 Agent 对话中并发送。':'Copy the prompt below, paste it into your current Agent conversation, and send it.'},
  {title:zh?'等待 Agent 拆分':'Wait for your Agent',description:zh?'发送后请保留此页面，等待 Agent 将所选内容拆成可编辑图层。':'After sending, keep this page open while your Agent splits the selected content into editable layers.'},
  {title:flow.projectType==='pro'?(zh?'查看图层，继续编辑':'Reveal layers and continue editing'):(zh?'打开工程，继续编辑':'Open the editable project'),description:flow.projectType==='pro'?(zh?'拆分完成后，点击「查看图层」，继续在当前工程中调整图层、参数和关键帧。':'When the split is ready, choose Show layers to edit the new layers, parameters and keyframes in this project.'):(zh?'拆分完成后，这里会显示「打开可编辑工程」按钮，进入后即可调整图层、文字和动画。':'When the split is ready, an Open editable project button will appear here. Open it to adjust layers, text and animation.')},
 ];
 return <Dialog open={open}><DialogContent className="studio-pro-prompt" data-mh-ui-glass="dense" showCloseButton={false}
  onOpenAutoFocus={event=>{event.preventDefault();primary.current?.focus({preventScroll:true});}}
  onEscapeKeyDown={event=>event.preventDefault()} onInteractOutside={event=>event.preventDefault()}>
  <header className="studio-pro-prompt-heading"><span className="studio-pro-tag">PRO</span><DialogTitle>{ready?(zh?'可编辑图层已准备好':'Editable layers are ready'):(zh?'拆分为可编辑图层':'Split into editable layers')}</DialogTitle><DialogDescription>{ready?(zh?'Agent 已完成拆分，可以进入工程继续编辑。':'Your Agent has finished the split. Continue in the editable project.'):(zh?'按照下面三步完成拆分。当前画面和选择会保留，请等待 Agent 处理。':'Follow these three steps. Your picture and choices stay in place while your Agent prepares the layers.')}</DialogDescription></header>
  <ol className="studio-pro-steps" aria-label={zh?'拆分步骤':'Split steps'}>{steps.map((step,index)=><li key={index} aria-current={current===index+1?'step':undefined} data-done={current>index+1||undefined}><span className="studio-pro-step-number" aria-hidden="true">{current>index+1?<Check size={15}/>:index+1}</span><div><strong>{step.title}</strong><p>{step.description}</p></div></li>)}</ol>
  <section className="studio-pro-prompt-code" aria-label={zh?'发送给 Agent 的提示词':'Prompt for your Agent'}><small>{zh?'发送给 Agent 的提示词':'Prompt for your Agent'}</small><p className="studio-pro-prompt-text">{flow.prompt}</p></section>
  {flow.error&&<p role="alert" className="studio-field-error">{flow.error}</p>}
  <footer className="studio-pro-prompt-actions"><p role="status">{ready?(zh?'拆分已完成，可以打开可编辑图层了。':'The editable layers are ready to open.'):flow.copied?(zh?'已复制。请发送给 Agent，然后在这里等待拆分完成。':'Copied. Send it to your Agent, then wait here for the split to finish.'):(zh?'复制提示词后，请先将它发送给 Agent。':'After copying, send the prompt to your Agent.')}</p><div>{!ready&&<Button data-telemetry-id="pro.mark-more" variant="outline" size="sm" disabled={flow.locked} onClick={flow.start}>{zh?'继续选择':'Continue selecting'}</Button>}{ready?<Button ref={primary} data-telemetry-id="pro.open-result" size="sm" disabled={flow.locked} onClick={flow.open}>{flow.projectType==='pro'?(zh?'查看图层':'Show layers'):(zh?'打开可编辑工程':'Open editable project')}<ArrowRight size={14}/></Button>:<Button ref={primary} data-telemetry-id="pro.copy-request" size="sm" disabled={flow.locked} onClick={flow.copy}>{flow.copied?<Check size={14}/>:<Copy size={14}/>} {flow.copied?(zh?'已复制':'Copied'):(zh?'复制提示词':'Copy prompt')}</Button>}</div></footer>
 </DialogContent></Dialog>;
}

export function ProWorkflowBanner(){
 const flow=useProWorkflow(),{locale}=useStudioI18n(),zh=locale!=='en';
 const [confirmReturn,setConfirmReturn]=useState(false),stay=useRef<HTMLButtonElement>(null);
 useEffect(()=>{if(!flow?.active)setConfirmReturn(false);},[flow?.active]);
 if(!flow?.visible)return null;
 const ready=Boolean(flow.handoff)&&!flow.marking&&flow.pending===0,waiting=flow.active&&!flow.marking;
 return <><ProGlass className={`studio-pro-workflow ${flow.active?'is-active':''}`} data-marker-note-obstacle="" role="region" aria-label={zh?'拆分为可编辑图层':'Split into editable layers'}>
  <div className="studio-pro-workflow-icon">{ready?<Check size={18}/>:flow.marking?<MousePointer2 size={18}/>:<Layers size={18}/>}</div>
  <div className="studio-pro-workflow-copy"><div><span className="studio-pro-tag">PRO</span><strong>{flow.marking?(zh?'选择要拆分的内容':'Choose content to split'):ready?(zh?'可编辑图层已准备好':'Editable layers are ready'):(zh?'拆分需求已就绪':'Split requests are ready')}</strong></div>
   <p>{flow.marking?(zh?'点击或框选画面，选择想自己编辑的内容。':'Click or drag on the picture to choose what you want to edit.'):ready?(flow.projectType==='pro'?(zh?'查看新开放的图层，继续编辑当前作品。':'Reveal the newly editable layers and continue this project.'):(zh?'进入 Pro，调整图层、参数和关键帧。':'Continue in Pro with layers, parameters and keyframes.')):(zh?'复制提示词交给 Agent，准备可编辑图层。':'Copy the prompt to your Agent to prepare editable layers.')}</p>
   {flow.error&&!confirmReturn&&!waiting&&<p role="alert" className="studio-pro-error">{flow.error}</p>}
  </div>
  <div className="studio-pro-workflow-actions">{flow.active&&flow.marking&&<Button data-telemetry-id="pro.cancel" variant="outline" size="sm" disabled={flow.locked} onClick={()=>setConfirmReturn(true)}>{zh?'退回标准模式':'Return to Standard'}</Button>}
   {flow.marking?<><span className="studio-pro-count" role="status">{zh?`已选择 ${flow.pending} 处`:`${flow.pending} selected`}</span><Button data-telemetry-id="pro.finish-marking" size="sm" disabled={flow.locked||flow.pending===0} onClick={flow.finish}>{zh?'完成选择':'Done selecting'}</Button></>:!waiting&&(ready?<Button data-telemetry-id="pro.open-result" size="sm" disabled={flow.locked} onClick={flow.open}>{flow.projectType==='pro'?(zh?'查看图层':'Show layers'):(zh?'打开可编辑工程':'Open editable project')}<ArrowRight size={14}/></Button>:<Button data-telemetry-id="pro.mark-more" variant="outline" size="sm" disabled={flow.locked} onClick={flow.start}>{zh?'继续选择':'Continue selecting'}</Button>)}
   {!flow.active&&<Button data-telemetry-id="pro.dismiss" variant="outline" size="icon-sm" aria-label={zh?'收起 Pro 提示':'Dismiss Pro notice'} onClick={flow.dismiss}><X size={14}/></Button>}
  </div>
 </ProGlass>
 <ProSplitPrompt flow={flow} ready={ready} open={waiting&&!confirmReturn}/>
 <Dialog open={confirmReturn} onOpenChange={open=>{if(!flow.locked)setConfirmReturn(open);}}><DialogContent className="studio-pro-return-dialog" role="alertdialog" showCloseButton={false} onOpenAutoFocus={event=>{event.preventDefault();stay.current?.focus();}} onEscapeKeyDown={event=>{if(flow.locked)event.preventDefault();}} onInteractOutside={event=>{if(flow.locked)event.preventDefault();}}>
  <DialogTitle>{zh?'退回标准模式？':'Return to Standard?'}</DialogTitle><DialogDescription>{zh?'退回后会删除本次全部拆分选择及其需求、附件引用，不会保留在时间线上。是否继续？':'Returning deletes all split choices, their requests and attachment references from this session, including their timeline flags. Continue?'}</DialogDescription>
  {flow.error&&<p role="alert" className="studio-field-error">{flow.error}</p>}<DialogFooter><Button ref={stay} variant="outline" disabled={flow.locked} data-telemetry-id="pro.keep-splitting" onClick={()=>setConfirmReturn(false)}>{zh?'留在 Pro':'Stay in Pro'}</Button><Button variant="destructive" disabled={flow.locked} data-telemetry-id="pro.confirm-return" onClick={flow.cancel}>{zh?'删除并退回':'Delete and return'}</Button></DialogFooter>
 </DialogContent></Dialog></>;
}
