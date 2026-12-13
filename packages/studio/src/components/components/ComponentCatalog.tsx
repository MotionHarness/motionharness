import {assetAccepts} from '@motionharness/sdk';
import { MediaCreationMenu } from "./MediaCreationMenu.js";
import type { AssetCatalogItem } from "../assets/types.js";
import {useRef,useState} from "react";
import type {CompositionSchema,InstanceReference} from "@motionharness/sdk";
import type {CompositionDocument} from "@motionharness/core/composition";
import {instanceTree,type InstanceNode} from "../../studio/instance-tree.js";
import {useStudioI18n} from "../../lib/i18n.js";
import {Input} from "@motionharness/ui/input";
import {CornerFrame} from "@motionharness/ui/decoration";
import {Button} from "@motionharness/ui/button";
import {ReadonlyNotice} from "../parameters/ReadonlyNotice.js";
import {ArrowUpRight,Component,Type} from "lucide-react";
import {AiMarkerTarget} from "../timeline/AiMarkerTarget.js";
export function componentDestinations(document:CompositionDocument,schema:CompositionSchema){
 const result:Array<{ownerId:string;parameter:string;preset?:string;label:string;path:string;count:number;max:number}>=[];
 const visit=(node:InstanceNode,path:string)=>{
  const instance=document.instances[node.id];
  for(const [name,field] of Object.entries(schema.components[instance.componentId].parameters)){
   if(field.kind==='component-list'){
    const target={ownerId:node.id,parameter:name,label:field.label,path,count:(instance.values[name] as InstanceReference[]).length,max:field.maxItems??Infinity};
    result.push(target);
    for(const [preset,definition] of Object.entries(field.presets??{}))result.push({...target,preset,label:definition.label,path:`${path} / ${field.label}`});
   }
  }
  for(const child of node.children)visit(child,`${path} / ${child.label}`);
 };
 const root=instanceTree(document,schema);visit(root,root.label);return result;
}
export function ComponentCatalog({document,schema,locked,create,createText,readAssets,browseTemplatesUrl}:{document:CompositionDocument;schema:CompositionSchema;locked:boolean;create(ownerId:string,parameter:string,preset?:string,initialProps?:Record<string,unknown>):Promise<void>;createText?():Promise<void>;readAssets?():Promise<AssetCatalogItem[]>;browseTemplatesUrl?:string}){
 const {text}=useStudioI18n();const [query,setQuery]=useState(''),[pending,setPending]=useState(false),[error,setError]=useState('');const gate=useRef(false);
 const destinations=componentDestinations(document,schema),filtered=destinations.filter(item=>`${item.label} ${item.path}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 return <section className="studio-component-catalog" aria-label={text("组件")}>

  <Input data-telemetry-id="components.search" type="search" aria-label={text("搜索可添加组件")} placeholder={text("搜索组件或所在位置")} value={query} onChange={event=>setQuery(event.target.value)}/>
  {createText&&schema.components['mh.text']&&`${text('文本')} text`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())&&<CornerFrame asChild tone="neutral" surface><Button data-telemetry-id="components.text.add" className="studio-component-card" variant="outline" disabled={locked||pending} onClick={()=>{
    if(gate.current)return;gate.current=true;setPending(true);setError('');
    void createText().catch(cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>{gate.current=false;setPending(false);});
  }}><span className="studio-creation-symbol"><Type size={22}/></span><span className="studio-creation-copy"><b>{text('添加文本')}</b><small>{text('在画布上添加文字')}</small></span></Button></CornerFrame>}
  {!destinations.length?(createText&&schema.components["mh.text"]?null:<ReadonlyNotice reason="此工程尚未开放可添加的组件列表。" prompt="为作品开放可添加的组件列表。"/>):!filtered.length?<p>{text("没有匹配的组件")}</p>:<ul>{filtered.map(item=><li key={`${item.ownerId}:${item.parameter}:${item.preset??"default"}`}>

   <div className="studio-component-media">{readAssets&&(()=>{
    const list=schema.components[document.instances[item.ownerId].componentId].parameters[item.parameter];
    const assets=Object.entries(schema.components[list.componentId!].parameters).filter(([,field])=>field.kind==='asset'&&(assetAccepts(field.accept,'image')||assetAccepts(field.accept,'video')));
    if(assets.length!==1)return null;
    const [name,field]=assets[0];
    return <MediaCreationMenu key={`${document.revision}:${item.ownerId}:${item.parameter}`} label={item.label} kind={field.accept!} disabled={locked||pending||item.count>=item.max} read={readAssets} create={asset=>create(item.ownerId,item.parameter,item.preset,{[name]:asset})}/>;
   })()}</div>
   <AiMarkerTarget target={{kind:"component",componentId:schema.components[document.instances[item.ownerId].componentId].parameters[item.parameter].componentId!}}><CornerFrame asChild tone="neutral" surface><Button data-telemetry-id="components.components.component-catalog.button.001" className="studio-component-card" variant="outline" aria-label={text("向{0}添加组件",[item.label])} title={text(item.count>=item.max?"已达到数量上限":"添加组件")} disabled={locked||pending||item.count>=item.max} onClick={()=>{
    if(gate.current)return;gate.current=true;setPending(true);setError('');
    void create(item.ownerId,item.parameter,item.preset).catch(cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>{gate.current=false;setPending(false);});
   }}><span className="studio-creation-symbol"><Component size={22}/></span><span className="studio-creation-copy"><b>{item.label}</b><small>{item.path}</small><small>{Number.isFinite(item.max)?text("{0} / {1} 项",[item.count,item.max]):text("{0} 项",[item.count])}</small></span></Button></CornerFrame></AiMarkerTarget>
  </li>)}</ul>}
  {browseTemplatesUrl&&<CornerFrame asChild tone="neutral" surface><Button data-telemetry-id="components.hub.browse-templates" className="studio-component-card studio-component-hub-link" variant="outline" asChild><a data-telemetry-id="components.hub.browse-templates" href={browseTemplatesUrl} target="_blank" rel="noopener noreferrer"><span className="studio-creation-symbol"><ArrowUpRight size={20}/></span><span className="studio-creation-copy"><b>{text('前往 Motion Hub 模板库')}</b><small>{text('浏览更多可复用模板与组件')}</small></span></a></Button></CornerFrame>}
  {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
 </section>;
}
