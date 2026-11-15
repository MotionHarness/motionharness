import {useEffect,useState} from 'react';
import type {AssetReference} from '@motionharness/sdk';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@motionharness/ui/select';
import type {AssetInfo} from './types.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {useAsyncAction} from '../../studio/useAsyncAction.js';

/** Shared by audio originals and video sound; mono/stereo channels are not tracks. */
export function AudioTrackSelect({tracks,stream,disabled,change}:{tracks:AssetInfo['streams'];stream:number;disabled:boolean;change(stream:number):void}) {
 const {text}=useStudioI18n();
 if(!tracks||tracks.length<2)return null;
 return <div className="studio-audio-field"><span>{text('音轨')}</span><Select value={String(stream)} disabled={disabled} onValueChange={value=>change(Number(value))}><SelectTrigger data-telemetry-id="audio.track.select" aria-label={text('音轨')}><SelectValue/></SelectTrigger><SelectContent>{tracks.map(track=><SelectItem data-telemetry-id="audio.track.option" key={track.index} value={String(track.index)}>{track.name||text('音轨 {0}',[track.index+1])}</SelectItem>)}</SelectContent></Select></div>;
}

/** Track selection belongs beside its original and is absent for single-track files. */
export function AudioTrackPicker({reference,stream,locked,preview,change}:{reference:AssetReference;stream:number;locked:boolean;preview(hash:string,signal:AbortSignal):Promise<AssetInfo>;change(stream:number):Promise<void>}) {
 const {text}=useStudioI18n();
 const [tracks,setTracks]=useState<AssetInfo['streams']>();const {busy,error,setError,run}=useAsyncAction();
 useEffect(()=>{const abort=new AbortController();setTracks(undefined);setError('');void preview(reference.$asset,abort.signal).then(info=>{if(!abort.signal.aborted)setTracks(info.streams);}).catch(error=>{if(!abort.signal.aborted)setError(String(error));});return()=>abort.abort();},[reference.$asset,preview]);
 return <><AudioTrackSelect tracks={tracks} stream={stream} disabled={locked||busy} change={value=>void run(()=>change(value))}/>{error&&<p className="studio-field-error" role="alert">{text(error)}</p>}</>;
}
