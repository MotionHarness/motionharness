import {useAsyncAction} from '../../studio/useAsyncAction.js';
import {useEffect,useState} from 'react';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import {Button} from '@motionharness/ui/button';
import {AudioTrackSelect} from '../assets/AudioTrackPicker.js';
import {InspectorSection} from '../common/InspectorSection.js';
import type {AssetInfo} from '../assets/types.js';
import {useStudioI18n} from '../../lib/i18n.js';
export function VideoSoundPanel({document,schema,instanceId,locked,preview,command,select}:{document:CompositionDocument;schema:CompositionSchema;instanceId:string;locked:boolean;preview(hash:string,signal:AbortSignal):Promise<AssetInfo>;command(body:Record<string,unknown>):Promise<unknown>;select(id:string):void}){
 const {text}=useStudioI18n(),instance=document.instances[instanceId],binding=schema.components[instance.componentId].video;
 const asset=binding?instance.values[binding.asset] as {$asset:string;kind:string}:undefined;
 const [streams,setStreams]=useState<AssetInfo['streams']>(),[stream,setStream]=useState(0);const {busy,error,setError,run}=useAsyncAction();
 useEffect(()=>{const abort=new AbortController();setStreams(undefined);setStream(0);setError('');if(asset?.kind==='video')void preview(asset.$asset,abort.signal).then(info=>{if(!abort.signal.aborted)setStreams(info.streams??[]);}).catch(error=>{if(!abort.signal.aborted)setError(String(error));});return()=>abort.abort();},[asset?.$asset,preview]);
 if(!binding||asset?.kind!=='video')return null;
 const linked=instance.sounds?.map(ref=>ref.$instance).filter(id=>document.instances[id].linkedVideo)??[];
 const enabled=linked.some(id=>document.instances[id].values.stream===stream);
 return <InspectorSection title={text('视频原声')}>
  {linked.map(id=><Button data-telemetry-id="timeline.video-sound.select" key={id} size="sm" variant="outline" onClick={()=>select(id)}>{document.instances[id].name??text('原声片段')}</Button>)}
  <AudioTrackSelect tracks={streams} stream={stream} disabled={locked||busy} change={setStream}/>
  <div className="studio-inspector-actions"><Button data-telemetry-id="timeline.video-sound.enable" size="sm" disabled={locked||busy||!streams?.length||enabled} onClick={()=>void run(()=>command({operation:'link-video',instanceId,stream}))}>{text(enabled?'原声已启用':'启用视频原声')}</Button></div>
  {streams?.length===0&&<p className="studio-field-description">{text('这个视频没有音轨')}</p>}{error&&<p role="alert">{text(error)}</p>}
 </InspectorSection>;
}
