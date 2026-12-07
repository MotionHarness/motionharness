import {evaluateInstanceValues,instanceLocalTime,isComputedParameter,type CompositionDocument} from '@motionharness/core/composition';
import type {CompositionSchema} from '@motionharness/sdk';

export function audioMuteState(document:CompositionDocument,schema:CompositionSchema,id:string,projectTime:number):
 {parameter:string;muted:boolean;readOnly:false}|{parameter:string;muted:undefined;readOnly:true}|undefined {
 const instance=document.instances[id];if(!instance)return;
 const parameter=schema.components[instance.componentId].audio?.muted;if(!parameter)return;
 if(isComputedParameter(instance,schema,parameter))return {parameter,muted:undefined,readOnly:true};
 const values=evaluateInstanceValues(instance,schema,instanceLocalTime(document,schema,id,projectTime));
 return {parameter,muted:values[parameter]===true,readOnly:false};
}
