import type {CompositionSchema,ParameterSchema} from '@motionharness/sdk';

/** Only explicitly supplied translations affect chrome; source labels and values stay intact. */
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
