import type {CompositionSchema,ParameterSchema} from '@motionharness/sdk';

export function parameterPresentation(parameter:ParameterSchema,locale:string):ParameterSchema {
 return {
  ...parameter,
  label:parameter.labelTranslations?.[locale] ?? parameter.label,
  ...(parameter.options?{options:parameter.options.map(option=>({...option,label:option.labelTranslations?.[locale]??option.label}))}:{}),
  ...(parameter.columns?{columns:Object.fromEntries(Object.entries(parameter.columns).map(([key,column])=>[key,parameterPresentation(column,locale)]))}:{}),
 };
}
export function schemaPresentation(schema:CompositionSchema,locale:string):CompositionSchema {
 return {...schema,components:Object.fromEntries(Object.entries(schema.components).map(([id,component])=>[id,{...component,parameters:Object.fromEntries(Object.entries(component.parameters).map(([key,parameter])=>[key,parameterPresentation(parameter,locale)]))}]))};
}

export function numberPresentation(basic:ParameterSchema['basicProperty'],unit?:string){
 const percent=basic&&['scaleX','scaleY','opacity'].includes(basic);
 return {factor:percent?100:1,displayUnit:unit??(percent?'%':basic==='rotation'||basic==='skew'?'°':basic?'px':undefined)};
}

export function audioUnit(component:CompositionSchema['components'][string],name:string){
 const audio=component.audio;
 if(!audio)return undefined;
 if(audio.volume===name)return 'dB';
 return [audio.fadeIn,audio.fadeOut,audio.startFrom,audio.holdAt].includes(name)?'s':undefined;
}
