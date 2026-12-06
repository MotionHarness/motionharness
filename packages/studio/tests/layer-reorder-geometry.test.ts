import { describe, expect, it } from 'vitest';
import { compositionInstanceOwners, createCompositionDocument } from '@motionharness/core/composition';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { timelineRows } from '../src/studio/timeline-rows.js';
import { applyOptimisticLayerOrder, buildSiblingBlocks, resolveLayerDrop } from '../src/studio/useLayerReorder.js';

const Leaf = defineComponent({
  id: 'reorder-leaf',
  parameters: {
    x: field.number({ label: '位置 X', default: 0, animatable: true, defaultAnimation: { keyframes: [{ time: 0, value: 0 }] } }),
  },
  component: () => null,
});

const Group = defineComponent({
  id: 'reorder-group',
  parameters: {
    child: field.component({ label: '子项', component: Leaf }),
  },
  component: () => null,
});

const Root = defineComponent({
  id: 'reorder-root',
  parameters: {
    a: field.component({ label: '层A', component: Leaf }),
    b: field.component({ label: '组B', component: Group }),
    c: field.component({ label: '层C', component: Leaf }),
  },
  component: () => null,
});

const schema = discoverComposition(defineComposition({ id: '排序几何', component: Root, width: 200, height: 100, fps: 30, duration: 3 }));

describe('layer reorder slot geometry', () => {
  it('maps pointer Y across sibling midpoints, treats own adjacent slots as no-op, and resolves expanded subtrees', () => {
    const document = createCompositionDocument(schema);
    const values = document.instances[document.rootInstanceId].values;
    const a = (values.a as { $instance: string }).$instance;
    const b = (values.b as { $instance: string }).$instance;
    const c = (values.c as { $instance: string }).$instance;
    const bc = (document.instances[b].values.child as { $instance: string }).$instance;
    const owners = compositionInstanceOwners(document, schema);

    // Timeline lists siblings foreground-to-background: C, B (with child 子项), A (expanded with 1 property row).
    const rows = timelineRows(document, schema, new Set([a]), [document.rootInstanceId], document.layerOrder);
    const offsets = [0];
    for (const row of rows) offsets.push(offsets.at(-1)! + (row.property ? 34 : 46));
    // Expected row blocks:
    // C: [0..46], mid = 23
    // B: [46..138], mid = 92 (46 group + 46 child)
    // A: [138..218], mid = 178 (46 header + 34 property)
    const { blocks, sourceIndex } = buildSiblingBlocks(rows, offsets, owners, document, c);
    expect(sourceIndex).toBe(0);
    expect(blocks.map(block => [block.id, block.top, block.bottom, block.childCount])).toEqual([
      [c, 0, 46, 0],
      [b, 46, 138, 1],
      [a, 138, 218, 0],
    ]);

    // Upper half of B is slot 1 (C's own trailing boundary) -> no-op.
    expect(resolveLayerDrop({ blocks, sourceIndex, hoveredId: b, pointerY: 70, hasGeometry: true, owners })).toEqual({
      blocked: false,
    });
    // Hovering B's child in the lower half of B's subtree resolves cleanly to slot 2 (after B), never blocked.
    expect(resolveLayerDrop({ blocks, sourceIndex, hoveredId: bc, pointerY: 110, hasGeometry: true, owners })).toEqual({
      target: b,
      dropY: 138,
      blocked: false,
    });
    // Hovering A's expanded property area in lower half of A resolves cleanly to slot 3 (after A).
    expect(resolveLayerDrop({ blocks, sourceIndex, hoveredId: a, pointerY: 195, hasGeometry: true, owners })).toEqual({
      target: a,
      dropY: 218,
      blocked: false,
    });

    // Dragging A upward: upper half of B lands before B (dropY = 46), upper half of C lands at very top (dropY = 0).
    const fromA = buildSiblingBlocks(rows, offsets, owners, document, a);
    expect(resolveLayerDrop({ blocks: fromA.blocks, sourceIndex: fromA.sourceIndex, hoveredId: b, pointerY: 60, hasGeometry: true, owners })).toEqual({
      target: b,
      dropY: 46,
      blocked: false,
    });
    expect(resolveLayerDrop({ blocks: fromA.blocks, sourceIndex: fromA.sourceIndex, hoveredId: c, pointerY: 10, hasGeometry: true, owners })).toEqual({
      target: c,
      dropY: 0,
      blocked: false,
    });
    // Lower half of B when dragging A is A's own leading boundary -> no-op.
    expect(resolveLayerDrop({ blocks: fromA.blocks, sourceIndex: fromA.sourceIndex, hoveredId: bc, pointerY: 115, hasGeometry: true, owners })).toEqual({
      blocked: false,
    });
  });

  it('mirrors edit-kernel layer-order move semantics for optimistic rendering', () => {
    const document = createCompositionDocument(schema);
    const values = document.instances[document.rootInstanceId].values;
    const a = (values.a as { $instance: string }).$instance;
    const b = (values.b as { $instance: string }).$instance;
    const c = (values.c as { $instance: string }).$instance;
    const owners = compositionInstanceOwners(document, schema);

    // Initial foreground-to-background order is [c, b, a].
    const movedDown = applyOptimisticLayerOrder(document, owners, c, a);
    expect(movedDown.filter(id => id === a || id === b || id === c)).toEqual([b, a, c]);

    const movedUp = applyOptimisticLayerOrder(document, owners, a, c);
    expect(movedUp.filter(id => id === a || id === b || id === c)).toEqual([a, c, b]);
  });
});
