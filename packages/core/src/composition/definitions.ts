import {audioContract,AUDIO_COMPONENT_ID} from "@motionharness/sdk/host";
import type { ComponentDefinition, Composition } from '@motionharness/sdk';
import {canvasTextDefinition} from './text.js';
export function compositionDefinitions(composition: Composition<any>) {
  const definitions = new Map<string, ComponentDefinition<any>>();
  function collect(component: ComponentDefinition<any>) {
    if (definitions.has(component.definition.id)) return;
    definitions.set(component.definition.id, component);
    for (const parameter of Object.values(component.definition.parameters)) if (parameter && typeof parameter === 'object' && 'component' in parameter && parameter.component) collect(parameter.component as ComponentDefinition<any>);
  }
  collect(composition.component);
  if(canvasTextDefinition)definitions.set(canvasTextDefinition.definition.id,canvasTextDefinition);
  definitions.set(AUDIO_COMPONENT_ID,Object.assign(()=>null,{definition:{id:AUDIO_COMPONENT_ID,parameters:audioContract().parameters as any,audio:audioContract().audio}})); return definitions;
}
