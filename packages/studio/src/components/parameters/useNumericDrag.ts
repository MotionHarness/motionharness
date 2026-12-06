import {useEffect} from 'react';
import {useNumericDrag as useSharedNumericDrag} from '@motionharness/ui/dial';
import {useEditContext,type EditContextSource} from './edit-context.js';

/** Studio supplies edit identity; the UI library owns pointer capture and lock. */
export function useNumericDrag(options: {
 contextKey:EditContextSource;resetToken?:string|number;disabled?:boolean;
 axis:'horizontal'|'diagonal';onMove(distance:number):void;onEnd(moved:boolean):void;onCancel():void;
}){
 const context=useEditContext(options.contextKey);
 const drag=useSharedNumericDrag({...options,readVersion:()=>JSON.stringify([context.read(),options.resetToken]),subscribeVersion:context.subscribe});
 useEffect(()=>drag.cancel,[options.contextKey,options.resetToken,options.disabled]);
 return drag;
}
