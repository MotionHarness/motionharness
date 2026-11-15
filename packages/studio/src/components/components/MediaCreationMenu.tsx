import {useEffect,useRef,useState} from 'react';
import {assetAccepts,type AssetAccept,type AssetReference} from '@motionharness/sdk';
import type {AssetCatalogItem} from '../assets/types.js';
import {Popover,PopoverContent,PopoverTrigger} from '@motionharness/ui/popover';
import {Button} from '@motionharness/ui/button';
import {Input} from '@motionharness/ui/input';
import {useStudioI18n} from '../../lib/i18n.js';
export function MediaCreationMenu({label,kind,disabled,read,create}:{label:string;kind:AssetAccept;disabled:boolean;read():Promise<AssetCatalogItem[]>;create(asset:AssetReference):Promise<void>}){
 const {text}=useStudioI18n();const [open,setOpen]=useState(false),[items,setItems]=useState<AssetCatalogItem[]>([]),[query,setQuery]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState('');const gate=useRef(false),generation=useRef(0);
 useEffect(()=>()=>{generation.current++;},[]);
 const changeOpen=(value:boolean)=>{
  if(gate.current)return;
  const current=++generation.current;setOpen(value);setLoading(value);setError('');
  if(value){setItems([]);setQuery('');void read().then(result=>{if(current===generation.current)setItems(result);},cause=>{if(current===generation.current)setError(String(cause));}).finally(()=>{if(current===generation.current)setLoading(false);});}
 };
 const matching=items.filter(item=>assetAccepts(kind,item.reference.kind)&&item.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
 return <Popover open={open} onOpenChange={changeOpen}><PopoverTrigger asChild><Button data-telemetry-id="components.components.media-creation-menu.button.001" size="sm" variant="outline" disabled={disabled||busy} aria-label={text("选择素材创建{0}",[label])}>{text("选素材创建")}</Button></PopoverTrigger>
 <PopoverContent><Input data-telemetry-id="media.source" aria-label={text("搜索可选素材")} value={query} onChange={event=>setQuery(event.target.value)}/>
 <div className="studio-asset-picker-list">{loading||busy?<p role="status">{text("正在读取素材…")}</p>:matching.map(item=><Button data-telemetry-id="components.components.media-creation-menu.button.002" key={item.reference.$asset} variant="ghost" disabled={disabled||busy} onClick={()=>{
  if(gate.current)return;gate.current=true;setBusy(true);setError('');
  void create(item.reference).then(()=>setOpen(false),cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>{gate.current=false;setBusy(false);});
 }}>{item.label}</Button>)}{!loading&&!busy&&!error&&!matching.length&&<p>{text("请先在素材中心导入匹配的素材。")}</p>}</div>
 {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}</PopoverContent></Popover>;
}
