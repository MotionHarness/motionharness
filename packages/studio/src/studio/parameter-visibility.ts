import type {ParameterSchema} from '@motionharness/sdk';
/** Presentation only: hidden fields retain their saved values and animation. */
export function parameterVisible(parameter:ParameterSchema,values:Readonly<Record<string,unknown>>){
 return Object.entries(parameter.visibleWhen??{}).every(([name,allowed])=>allowed.some(value=>Object.is(value,values[name])));
}
