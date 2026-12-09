import {ActionBar} from '@motionharness/ui/action-bar';
import {forwardRef,useEffect,useId,useImperativeHandle,useRef,useState} from 'react';
import {useAiMarkers} from '../../studio/ai-markers.js';
import {Checkbox} from '@motionharness/ui/checkbox';
import {Switch} from '@motionharness/ui/switch';
import {Button} from '@motionharness/ui/button';
import {Input} from '@motionharness/ui/input';
import {Help} from '@motionharness/ui/help';
import {useStudioI18n} from '../../lib/i18n.js';
import {MarkerColorPalette} from './MarkerColorPalette.js';
import {MarkerAiHint} from './MarkerAiHint.js';
import type {MarkerDetailsHandle} from './MarkerDetails.js';

type Props={color:string;types:Record<string,string>;colorCounts:Record<string,number>;revision:number;locked:boolean;showLocalPolicy?:boolean;recordHistory?:boolean;onColorChange(color:string):void;close():void;command(route:string,body:Record<string,unknown>):Promise<unknown>};
export const MarkerSettings=forwardRef<MarkerDetailsHandle,Props>(function MarkerSettings({color,types,colorCounts,revision,locked,showLocalPolicy,recordHistory,onColorChange,close,command},ref){
 const {text}=useStudioI18n(),markers=useAiMarkers();
 const typeNameId=useId();
 const policyId=useId();
 const historyId=useId();
 const [savingPolicy,setSavingPolicy]=useState(false),[policyError,setPolicyError]=useState('');
 const changePolicy=async(enabled:boolean)=>{
  setSavingPolicy(true);setPolicyError('');
  try{await markers?.setMarkerAgentDecides?.(enabled);}catch(cause){setPolicyError(String(cause));}finally{setSavingPolicy(false);}
 };
 const [initial,setInitial]=useState({revision,types}),[draft,setDraft]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [savingHistory,setSavingHistory]=useState(false),[historyError,setHistoryError]=useState('');
 const pending=useRef<Promise<boolean>|undefined>(undefined);
 useEffect(()=>{if(!busy&&revision!==initial.revision)setInitial({revision,types});},[revision,types,busy]);
 const changes=Object.fromEntries(Object.entries(draft).filter(([color,name])=>name!==(initial.types[color]??'')));
 const hasDraft=Object.keys(changes).length>0;
 const save=async(closeAfter=true):Promise<boolean>=>{
  if(savingHistory)return false;
  if(pending.current){const ok=await pending.current;if(ok&&closeAfter)close();return ok;}
  if(!hasDraft){if(closeAfter)close();return true;}
  if(locked)return false;
  const write=async()=>{setBusy(true);setError('');try{await command('markers',{operation:'upsert',markers:[],types:changes,expectedRevision:initial.revision});setDraft({});return true;}catch(cause){setError(String(cause));return false;}finally{setBusy(false);}};
  pending.current=write();const ok=await pending.current;pending.current=undefined;if(ok&&closeAfter)close();return ok;
 };
 useImperativeHandle(ref,()=>({save}));
 const changeHistory=async(enabled:boolean)=>{
  setSavingHistory(true);setHistoryError('');
  try{await command('markers',{operation:'history-settings',enabled,expectedRevision:revision});}
  catch(cause){setHistoryError(cause instanceof Error?cause.message:String(cause));}
  finally{setSavingHistory(false);}
 };
 return <form className="studio-marker-form studio-marker-settings-form" data-studio-draft={hasDraft||undefined} onSubmit={event=>{event.preventDefault();void save();}}>
  <div className="studio-marker-form-body">
   <MarkerAiHint/>
   {showLocalPolicy&&markers?.markerAgentDecides!==undefined&&markers.setMarkerAgentDecides&&<div className="studio-note-policy-setting">
    <label htmlFor={policyId}>{text('由 Agent 决定是否保留')}</label>
    <Switch id={policyId} data-telemetry-id="markers.settings.agent-decides" aria-describedby={`${policyId}-hint`} checked={markers.markerAgentDecides} disabled={savingPolicy} size="sm" onCheckedChange={value=>void changePolicy(value)}/>
    <p id={`${policyId}-hint`}>{text('本机所有工程。默认保留已完成的标记并留下批注。')}</p>
    {policyError&&<p role="alert" className="studio-field-error">{text(policyError)}</p>}
   </div>}
   {recordHistory!==undefined&&<div className="studio-note-policy-setting">
    <label htmlFor={historyId}>{text('记录标记历史')}</label>
    <Switch id={historyId} data-telemetry-id="markers.settings.record-history" aria-describedby={`${historyId}-hint`} checked={recordHistory} disabled={locked||busy||savingHistory} size="sm" onCheckedChange={value=>void changeHistory(value)}/>
    <p id={`${historyId}-hint`}>{text('仅当前工程。开启后，Agent 完成的标记会存入历史记录。')}</p>
    {historyError&&<p role="alert" className="studio-field-error">{text(historyError)}</p>}
   </div>}
   <MarkerColorPalette label={text('默认颜色')} color={color} disabled={locked||busy} onChange={onColorChange}/>
   <div className="studio-marker-settings-field"><div className="studio-marker-field-heading"><label htmlFor={typeNameId}>{text('此颜色的类型名称')}</label><Help label={text('此颜色的类型名称')} description={[text('同色 AI 标记共用类型名称，修改后会同步更新。'),text('当前颜色有 {0} 个 AI 标记。',[colorCounts[color]??0])]} contentClassName="studio-marker-help" telemetryId="markers.settings.type-help"/></div><Input id={typeNameId} data-telemetry-id="markers.settings.type" aria-label={text('AI 标记类型名称')} placeholder={text('为这个颜色命名')} value={draft[color]??types[color]??''} disabled={locked||busy} onChange={event=>setDraft(current=>({...current,[color]:event.target.value}))}/></div>
   {markers&&<div className="studio-marker-visibility-settings">
    <label><Checkbox data-telemetry-id="markers.visibility.timeline" checked={markers.showTimeline} onCheckedChange={value=>markers.setShowTimeline(value===true)}/>{text('显示时间线 AI 标记')}</label>
    <label><Checkbox data-telemetry-id="markers.visibility.canvas" checked={markers.showCanvas} onCheckedChange={value=>markers.setShowCanvas(value===true)}/>{text('显示画面 AI 标记')}</label>
   </div>}
   {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
  </div>
  <ActionBar><Button type="submit" size="sm" data-telemetry-id="markers.settings.save" disabled={locked||busy||savingHistory}>{text('完成')}</Button></ActionBar>
 </form>;
});
