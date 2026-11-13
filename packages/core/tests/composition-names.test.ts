import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field, type InstanceReference } from '@motionharness/sdk';
import { compositionInstanceNames, createCompositionDocument, editCompositionList, editCompositionParameter, renameCompositionInstance, type CompositionDocument } from '../src/composition/document.js';
import { applyCompositionBatch } from '../src/composition/batch.js';
import { importCompositionTable } from '../src/composition/table.js';

function fixture() {
  const Card = defineComponent({ id: 'card', parameters: {
    title: field.text({ label: '标题', default: 'Card' }),
    x: field.number({ label: 'X', default: 0, animatable: true, defaultAnimation: { keyframes: [{ time: 0, value: 0 }, { time: 1, value: 10 }] } }),
  }, component: () => null });
  const Root = defineComponent({ id: 'root', parameters: { cards: field.componentList({ label: '卖点卡片', component: Card, initialItems: [{ title: 'A' }, { title: 'B' }] }) }, component: () => null });
  const schema = discoverComposition(defineComposition({ id: 'project', component: Root, width: 100, height: 100, fps: 30, duration: 2 }));
  const document = createCompositionDocument(schema), ownerId = document.rootInstanceId;
  const refs = (doc: CompositionDocument) => doc.instances[ownerId].values.cards as InstanceReference[];
  const [a, b] = refs(document).map(ref => ref.$instance);
  return { schema, document, ownerId, refs, a, b };
}

it('moves identities with saved names, content, timing and keyframes, including legacy documents', () => {
  for (const legacy of [false, true]) {
    const { schema, document, ownerId, refs, a, b } = fixture();
    if (legacy) for (const instance of Object.values(document.instances)) delete instance.name;
    const original = structuredClone(document), names = compositionInstanceNames(document, schema);
    const moved = editCompositionList(document, schema, { ownerId, parameter: 'cards', operation: 'move', instanceId: b, index: 0, expectedRevision: 0 });
    expect(refs(moved).map(ref => ref.$instance)).toEqual([b, a]);
    for (const id of [a, b]) expect(moved.instances[id]).toEqual({ ...original.instances[id], name: names.get(id) });
    expect(compositionInstanceNames(JSON.parse(JSON.stringify(moved)), schema)).toEqual(names);
    expect(document).toEqual(original);

  }
});

it('renames through the shared transaction, survives content edits', () => {
  const { schema, document, a } = fixture();
  const renamed = applyCompositionBatch(document, schema, { expectedRevision: 0, operations: [{ type: 'instance/rename', instanceId: a, name: '  动效卖点  ' }] });
  expect(renamed.instances[a]).toEqual({ ...document.instances[a], name: '动效卖点' });
  const edited = editCompositionParameter(renamed, schema, { instanceId: a, parameter: 'title', value: 'Another title', expectedRevision: 1 });
  expect(edited.instances[a].name).toBe('动效卖点');
  expect(edited.instances[a].tracks).toEqual(document.instances[a].tracks);
  expect(() => renameCompositionInstance(renamed, schema, { instanceId: a, name: 'stale', expectedRevision: 0 })).toThrow(/changed/);
  expect(() => renameCompositionInstance(document, schema, { instanceId: a, name: ' ', expectedRevision: 0 })).toThrow(/不能为空/);
});

it('names duplicates independently and does not renumber surviving layers after remove/add', () => {
  const { schema, document, ownerId, refs, a, b } = fixture();
  let next = editCompositionList(document, schema, { ownerId, parameter: 'cards', operation: 'duplicate', instanceId: a, expectedRevision: 0 });
  const copy = refs(next)[1].$instance;
  expect(next.instances[copy].name).toBe('卖点卡片 1 副本');
  expect(next.instances[copy].tracks.x.keyframes[0].id).not.toBe(document.instances[a].tracks.x.keyframes[0].id);
  next = editCompositionList(next, schema, { ownerId, parameter: 'cards', operation: 'duplicate', instanceId: a, expectedRevision: next.revision });
  expect(next.instances[refs(next)[1].$instance].name).toBe('卖点卡片 1 副本 2');
  next = editCompositionList(next, schema, { ownerId, parameter: 'cards', operation: 'remove', instanceId: a, expectedRevision: next.revision });
  expect(next.instances[b].name).toBe('卖点卡片 2');
  next = editCompositionList(next, schema, { ownerId, parameter: 'cards', operation: 'add', expectedRevision: next.revision });
  const names = refs(next).map(ref => next.instances[ref.$instance].name);
  expect(new Set(names).size).toBe(names.length);
  expect(next.instances[b]).toEqual(document.instances[b]);
});

it('keeps names on identity-matched table imports and upgrades legacy labels', () => {
  const { schema, document, a, b, ownerId, refs } = fixture();
  for (const instance of Object.values(document.instances)) delete instance.name;
  const imported = importCompositionTable(document, schema, { instanceId: ownerId, parameter: 'cards', identity: 'title', rows: [{ title: 'B' }, { title: 'C' }, { title: 'A' }], expectedRevision: 0 });
  expect(refs(imported)[0].$instance).toBe(b);
  expect(imported.instances[b].name).toBe('卖点卡片 2');
  expect(imported.instances[a].name).toBe('卖点卡片 1');
  expect(imported.instances[refs(imported)[1].$instance].name).toBe('卖点卡片 3');

});
