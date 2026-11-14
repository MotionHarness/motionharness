import {audioOwnerChoices,audioReparentReason,audioReparentOperation} from '../../studio/audio-ownership.js';
import {audioMuteState} from '../../studio/audio-state.js';
import {TimelineMenuTime} from '../timeline/TimelineMenuTime.js';
import {useEffect,useMemo,useState} from 'react';
import {compositionTimeEditCapability,compositionInstanceOwners,type CompositionDocument} from '@motionharness/core/composition';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {DropdownMenuItem,DropdownMenuLabel,DropdownMenuSeparator,DropdownMenuSub,DropdownMenuSubTrigger,DropdownMenuSubContent} from '@motionharness/ui/dropdown-menu';
import {PointerMenu} from '../common/PointerMenu.js';
import {LayerNameDialog} from './LayerNameDialog.js';
import {findInstanceNode,instanceTree} from '../../studio/instance-tree.js';
import {duplicateSelectedInstances} from '../../studio/duplicate-selection.js';
import {deleteSelectedInstances} from '../../studio/delete-selection.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {useAiMarkers} from '../../studio/ai-markers.js';
import {pendingLayerDeletions} from '../../studio/pending-deletion.js';
export type InstanceMenuTarget={x:number;y:number;id:string;ids:readonly string[];at?:number};
export function InstanceContextMenu({target,close,document,schema,locked,select,commit,toggleSolo,soloIds,time,addMarkerAt,addKeysAt,canAddKeys,openRetime,retimeInstances,keyframePaste}:{target?:InstanceMenuTarget;close():void;document:CompositionDocument;schema:CompositionSchema;locked:boolean;select(ids:string[]):void;commit(operations:CompositionOperation[],revision:number):Promise<void>;toggleSolo?(id:string):void;soloIds?:ReadonlySet<string>;time:number;addMarkerAt?(at:number):void;addKeysAt?(at:number,id:string):void;canAddKeys?(id:string):boolean;openRetime?(id:string):void;retimeInstances?:ReadonlySet<string>;keyframePaste?:{enabled:boolean;operations(at:number):CompositionOperation[]}}){
 const {text}=useStudioI18n(),[rename,setRename]=useState<{id:string;name:string;revision:number}>(),[error,setError]=useState(''),[pending,setPending]=useState(false);
 const aiMarkers=useAiMarkers();
 useEffect(()=>{close();},[document.revision,locked]);
 const open=target!==undefined;
 // Keep tree/name/owner derivation off every playback frame until the menu opens.
 const tree=useMemo(()=>open?instanceTree(document,schema):undefined,[open,document,schema]);
 const node=target&&tree?findInstanceNode(tree,target.id):undefined,instance=node?document.instances[node.id]:undefined;
 const sound=instance?schema.components[instance.componentId].audio:undefined;
 const owners=useMemo(()=>open?compositionInstanceOwners(document,schema):new Map<string,string>(),[open,document,schema]);
 const parent=node?owners.get(node.id):undefined;
 const deletion=node?pendingLayerDeletions(document,owners).get(node.id):undefined;
 const destinations=useMemo(()=>node&&sound?audioOwnerChoices(document,schema,node.id):[],[node?.id,sound,document,schema]);
 const moveReason=node&&sound?audioReparentReason(document,schema,node.id):undefined;
 const timeCapability=node?compositionTimeEditCapability(document,schema,node.id):undefined;
 const mute=node?audioMuteState(document,schema,node.id,time):undefined;
 let duplicate:CompositionOperation[]=[],remove:CompositionOperation[]=[],duplicateReason='',removeReason='';
 if(target){try{duplicate=duplicateSelectedInstances(document,schema,target.ids);}catch(e){duplicateReason=String(e);}try{remove=deleteSelectedInstances(document,schema,target.ids);}catch(e){removeReason=String(e);}}
 const run=async(operations:CompositionOperation[])=>{if(locked||pending)return;close();setPending(true);try{await commit(operations,document.revision);setError('');}catch(e){setError(String(e));}finally{setPending(false);}};
 const pasteKeys=async()=>{if(locked||pending||!keyframePaste?.enabled)return;try{await run(keyframePaste.operations(target?.at??time));}catch(cause){setError(String(cause));}};
 return <><PointerMenu keyframes={Boolean(keyframePaste)} point={target} close={close}>
 <DropdownMenuLabel>{node?.label}</DropdownMenuLabel>{target?.at!==undefined&&<TimelineMenuTime time={target.at} fps={document.settings.fps}/>}
 {aiMarkers&&target&&target.at===undefined&&<DropdownMenuItem data-telemetry-id="markers.layer.add" disabled={locked} onSelect={()=>{void aiMarkers.add({target:{kind:'instance',instanceId:target.id}},new DOMRect(target.x,target.y,1,1));close();}}>{text('添加 AI 标记')}</DropdownMenuItem>}
 {target?.at!==undefined&&<>{addMarkerAt&&<DropdownMenuItem data-telemetry-id="layers.context.1" disabled={locked||!addMarkerAt} onSelect={()=>{if(aiMarkers)void aiMarkers.add({time:target.at,target:{kind:"instance",instanceId:target.id}},new DOMRect(target.x,target.y,1,1));else addMarkerAt?.(target.at!);close();}}>{text('在此处添加 AI 标记')}</DropdownMenuItem>}<DropdownMenuItem data-telemetry-id="layers.context.2" disabled={locked||!addKeysAt||!canAddKeys?.(target.id)} onSelect={()=>{addKeysAt?.(target.at!,target.id);close();}}>{text('在此处添加关键帧')}</DropdownMenuItem><DropdownMenuSeparator/></>}
 {keyframePaste&&<DropdownMenuItem data-telemetry-id="layers.context.paste-keyframes" disabled={locked||pending||!keyframePaste.enabled} onSelect={()=>void pasteKeys()}>{text('在此处粘贴关键帧')}</DropdownMenuItem>}
 <DropdownMenuItem data-telemetry-id="layers.context.3" onSelect={()=>{if(node)select([node.id]);close();}}>{text('选择图层')}</DropdownMenuItem>
 {openRetime&&<DropdownMenuItem data-telemetry-id="layers.context.retime" disabled={locked||pending||!node||(!retimeInstances?.has(node.id)&&!timeCapability?.editable)} title={timeCapability?.readOnlyReason} onSelect={()=>{if(node)openRetime(node.id);close();}}>{text(node&&retimeInstances?.has(node.id)?'关闭变速控制':'变速控制')}</DropdownMenuItem>}
 <DropdownMenuItem data-telemetry-id="layers.context.retime.reset" disabled={locked||pending||!node||!instance?.timeRemap||!timeCapability?.editable} title={timeCapability?.readOnlyReason} onSelect={()=>{if(node)void run([{type:'time-remap/retime',instanceId:node.id,operation:'reset'}]);}}>{text('回到原始速度')}</DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="layers.context.4" disabled={locked||pending||!node||node.id===document.rootInstanceId} onSelect={()=>{if(node)setRename({id:node.id,name:node.label,revision:document.revision});close();}}>{text('重命名图层')}</DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="layers.context.5" disabled={locked||pending||!duplicate.length} title={duplicateReason} onSelect={()=>void run(duplicate)}>{text('复制选中图层')}</DropdownMenuItem>
 {sound&&instance?.linkedVideo&&<DropdownMenuItem data-telemetry-id="layers.context.audio.unlink-video" disabled={locked||pending} onSelect={()=>void run([{type:'audio',operation:'unlink-video',instanceId:node!.id}])}>{text('分离视频原声')}</DropdownMenuItem>}
 {sound&&target?.ids.length===1&&<>
  <DropdownMenuSub><DropdownMenuSubTrigger data-telemetry-id="layers.context.audio.move" disabled={locked||pending||Boolean(moveReason)||!destinations.some(item=>!item.reason)} title={moveReason?text(moveReason):undefined}>{text('更改所属组…')}</DropdownMenuSubTrigger><DropdownMenuSubContent>{destinations.map(item=><DropdownMenuItem data-telemetry-id="layers.context.audio.destination" key={item.id} disabled={Boolean(item.reason)} title={item.reason?text(item.reason):text('保留工程时间位置')} onSelect={()=>void run([audioReparentOperation(node!.id,item.id)])}>{text(item.label)}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>
  {moveReason&&<DropdownMenuLabel className="studio-audio-move-reason">{text(moveReason)}</DropdownMenuLabel>}
 </>}
 {mute?<DropdownMenuItem data-telemetry-id="layers.context.6" disabled={locked||pending||mute.readOnly} title={mute.readOnly?text('静音由代码计算，请先烘焙后再编辑。'):undefined} onSelect={()=>{if(!mute.readOnly)void run([{type:'edit',instanceId:node!.id,parameter:mute.parameter,value:!mute.muted,time}]);}}>{text(mute.muted?'取消静音':'静音')}</DropdownMenuItem>:node&&node.id!==document.cameraInstanceId&&<DropdownMenuItem data-telemetry-id="layers.context.7" disabled={locked||pending} onSelect={()=>void run([{type:'visibility',instanceId:node.id,visible:instance?.visible===false}])}>{text(instance?.visible===false?'显示图层':'隐藏图层')}</DropdownMenuItem>}
 {sound&&toggleSolo&&<DropdownMenuItem data-telemetry-id="layers.context.8" disabled={locked} onSelect={()=>{toggleSolo(node!.id);close();}}>{text(soloIds?.has(node!.id)?'取消独奏':'独奏')}</DropdownMenuItem>}
 <DropdownMenuSeparator/>{deletion&&<DropdownMenuItem data-telemetry-id="layers.context.cancel-delete" disabled={locked||pending} onSelect={()=>void run([{type:'markers',operation:'remove',ids:[deletion.id]}])}>{text('取消删除')}</DropdownMenuItem>}<DropdownMenuItem data-telemetry-id="layers.context.9" disabled={locked||pending||!remove.length} title={removeReason} onSelect={()=>void run(remove)}>{text('删除选中图层')}</DropdownMenuItem>
 </PointerMenu>{rename&&<LayerNameDialog name={rename.name} locked={locked||pending} close={()=>setRename(undefined)} rename={async name=>{await commit([{type:'instance/rename',instanceId:rename.id,name}],rename.revision);}}/>}{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}</>;
}
