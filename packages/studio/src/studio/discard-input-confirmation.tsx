import {useSyncExternalStore} from 'react';
import {ConfirmDialog} from '@motionharness/ui/confirm';
import {useStudioI18n} from '../lib/i18n.js';

/** Asks once whether a manual reopen may discard unconfirmed input. The host awaits
 * `request()`; the rendered dialog settles it. A newer request answers the older one "no". */
export type DiscardInputConfirmation={
 request():Promise<boolean>;
 settle(confirmed:boolean):void;
 subscribe(listener:()=>void):()=>void;
 isPending():boolean;
};

export function createDiscardInputConfirmation():DiscardInputConfirmation{
 let resolve:((confirmed:boolean)=>void)|undefined;
 const listeners=new Set<()=>void>();
 const emit=()=>{for(const listener of listeners)listener();};
 return {
  request(){
   resolve?.(false);
   return new Promise<boolean>(next=>{resolve=next;emit();});
  },
  settle(confirmed){
   const answer=resolve;if(!answer)return;
   resolve=undefined;emit();answer(confirmed);
  },
  subscribe(listener){listeners.add(listener);return()=>{listeners.delete(listener);};},
  isPending:()=>resolve!==undefined,
 };
}

export function DiscardInputDialog({confirmation}:{confirmation:DiscardInputConfirmation}){
 const {text}=useStudioI18n();
 const open=useSyncExternalStore(confirmation.subscribe,confirmation.isPending,confirmation.isPending);
 return <ConfirmDialog open={open} tone="danger" title={text('放弃未确认的输入？')}
  description={text('当前输入尚未确认。重新打开会放弃这些输入，是否继续？')}
  cancelLabel={text('继续编辑')} confirmLabel={text('放弃并重新打开')}
  cancelTelemetryId="recovery.discard-input.cancel" confirmTelemetryId="recovery.discard-input.confirm"
  onCancel={()=>confirmation.settle(false)} onConfirm={()=>confirmation.settle(true)}/>;
}
