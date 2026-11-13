import type { CompositionSchema, InstanceReference } from "@motionharness/sdk";
import { compositionInstanceNames, type CompositionDocument } from "@motionharness/core/composition";
import { animationDocument } from './animation-document.js';
export interface InstanceNode {
  id: string;
  label: string;
  children: InstanceNode[];
  list?: {
    ownerId: string;
    parameter: string;
    index: number;
    length: number;
    min: number;
    max: number;
  };
}
export function findInstanceNode(node: InstanceNode, id: string): InstanceNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findInstanceNode(child, id);
    if (found) return found;
  }
}
const treeCache = new WeakMap<CompositionDocument, WeakMap<CompositionSchema, { revision: number; tree: InstanceNode }>>();
const latestTree = new WeakMap<CompositionSchema, { signature: string; tree: InstanceNode }>();

// Studio document snapshots are immutable. Keep the expensive kernel-backed
// name map and recursive structure shared by timeline, layers and menus.
export function instanceTree(
  document: CompositionDocument,
  schema: CompositionSchema,
): InstanceNode {
  document=animationDocument(document,schema);
  let schemas = treeCache.get(document);
  if (!schemas) { schemas = new WeakMap(); treeCache.set(document, schemas); }
  const hit = schemas.get(schema);
  if (hit?.revision === document.revision) return hit.tree;
  // Timing previews change clocks, not names or containment. Keep their tree
  // shared without retaining a draft document or rerunning the kernel name map.
  const signature = JSON.stringify([document.title, document.rootInstanceId, document.cameraInstanceId, document.layerOrder,
    Object.entries(document.instances).map(([id, instance]) => [id, instance.componentId, instance.name, instance.sounds, instance.elements,
      Object.entries(schema.components[instance.componentId].parameters).flatMap(([name, field]) =>
        field.kind === 'component' || field.kind === 'component-list' ? [[name, instance.values[name]]] : [])])]);
  const previous = latestTree.get(schema);
  if (previous?.signature === signature) {
    schemas.set(schema, { revision: document.revision, tree: previous.tree });
    return previous.tree;
  }
  const names = compositionInstanceNames(document, schema);
  const visit = (
    id: string,
    list?: InstanceNode["list"],
  ): InstanceNode => {
    const instance = document.instances[id];
    const children = Object.entries(
      schema.components[instance.componentId].parameters,
    ).flatMap(([name, field]) => {
      if (field.kind === "component")
        return [
          visit(
            (instance.values[name] as InstanceReference).$instance,
          ),
        ];
      if (field.kind === "component-list") {
        const refs = instance.values[name] as InstanceReference[];
        return refs.map((ref, index) =>
          visit(ref.$instance, {
            ownerId: id,
            parameter: name,
            index,
            length: refs.length,
            min: field.minItems ?? 0,
            max: field.maxItems ?? Infinity,
          }),
        );
      }
      return [];
    });
    children.push(...(instance.sounds??[]).map(ref=>visit(ref.$instance)));
    const elements=[...instance.elements??[]].reverse().map(ref=>visit(ref.$instance));
    if(document.layerOrder)elements.sort((a,b)=>document.layerOrder!.indexOf(a.id)-document.layerOrder!.indexOf(b.id));
    children.unshift(...elements);
    return { id, label: names.get(id)!, children, list };
  };
  const root = visit(document.rootInstanceId);
  if (document.cameraInstanceId)
    root.children.unshift(visit(document.cameraInstanceId));
  schemas.set(schema, { revision: document.revision, tree: root });
  latestTree.set(schema, { signature, tree: root });
  return root;
}
export function computedParameters(
  document: CompositionDocument,
  schema: CompositionSchema,
  id: string,
) {
  const instance = document.instances[id],
    definition = schema.components[instance.componentId];
  return Object.entries(definition.parameters).filter(
    ([name]) =>
      Object.values(definition.outputs ?? {}).some(
        (output) => output.parameter === name,
      ) && !instance.drivers?.[name],
  );
}
