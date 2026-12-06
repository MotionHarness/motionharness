import type { CompositionSchema, InstanceReference } from '@motionharness/sdk';
import type { CompositionDocument, CompositionInstance } from './document.js';

/** Shared traversal of native content, including legacy sound ownership. */
export function attachedInstanceReferences(instance: Pick<CompositionInstance, 'sounds' | 'elements'>): InstanceReference[] {
  return [...instance.sounds ?? [], ...instance.elements ?? []];
}

export function compositionInstanceOwners(document: CompositionDocument, schema: CompositionSchema): Map<string, string> {
  const owners = new Map<string, string>();
  for (const [id, instance] of Object.entries(document.instances)) {
    for (const [name, field] of Object.entries(schema.components[instance.componentId].parameters)) {
      if (field.kind === 'component') owners.set((instance.values[name] as InstanceReference).$instance, id);
      if (field.kind === 'component-list') for (const child of instance.values[name] as InstanceReference[]) owners.set(child.$instance, id);
    }
    for (const child of attachedInstanceReferences(instance)) owners.set(child.$instance, id);
  }
  return owners;
}
