// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import * as core from '@motionharness/core/composition';
import { editCompositionMarkers } from '@motionharness/core/composition-markers';
import { useTimelineRanges } from '../src/components/timeline/TimelineRanges.js';
import { createTimelineState } from '../src/studio/timeline.js';
import { studioMarkerData } from '../src/studio/marker-data.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function fixture() {
  const leaf = defineComponent({ id: 'range-leaf', parameters: { x: field.number({ label: 'X', default: 0 }) }, component: () => null });
  const root = defineComponent({ id: 'range-root', parameters: { child: field.component({ label: 'Child', component: leaf, timing: { start: 1, duration: 2 } }) }, component: () => null });
  const schema = discoverComposition(defineComposition({ id: 'ranges', component: root, width: 100, height: 100, fps: 30, duration: 5 }));
  const document = core.createCompositionDocument(schema);
  const id = (document.instances[document.rootInstanceId].values.child as { $instance: string }).$instance;
  return { document, schema, id };
}
it('keeps range inputs stable while marker content and projection follow the complete document', () => {
  const { document, schema, id } = fixture(), calculate = vi.spyOn(core, 'compositionTimeRanges');
  const options = { document, schema, view: createTimelineState({ duration: 5, fps: 30, width: 100 }), locked: false };
  const hook = renderHook(props => useTimelineRanges(props), { initialProps: options });
  const ranges = hook.result.current.ranges;
  let next = document;
  for (const marker of [
    { id: 'note', timeSpace: 'project' as const, start: 2, label: 'Note', color: '#169cff' },
    { id: 'note', notes: 'Updated', color: '#ff0000' },
    { id: 'note', start: 3 },
    { id: 'note', target: { kind: 'instance' as const, instanceId: id }, anchor: { x: 20, y: 30 } },
  ]) {
    next = editCompositionMarkers(next, schema, { operation: 'upsert', markers: [marker], expectedRevision: next.revision });
    hook.rerender({ ...options, document: next });
    expect(hook.result.current.shown).toBe(next);
    expect(hook.result.current.ranges).toBe(ranges);
  }
  expect(calculate).toHaveBeenCalledOnce();
  expect(studioMarkerData(next, schema).markers[0]).toMatchObject({ notes: 'Updated', color: '#ff0000', anchor: { x: 20, y: 30 }, occurrences: [{ start: 3, end: 3 }] });
  // Undo, redo and a complete-state reload still reuse animation results.
  for (const snapshot of [document, next, structuredClone(next)]) {
    hook.rerender({ ...options, document: snapshot });
    expect(hook.result.current.ranges).toBe(ranges);
  }
  expect(calculate).toHaveBeenCalledOnce();
  const moved = core.editCompositionTiming(next, schema, { instanceId: id, timing: { start: 2, duration: 2 }, expectedRevision: next.revision });
  hook.rerender({ ...options, document: moved });
  expect(hook.result.current.ranges.get(id)?.start).toBe(2);
  expect(hook.result.current.ranges).not.toBe(ranges);
  hook.rerender({ ...options, document: moved, schema: structuredClone(schema) });
  expect(calculate).toHaveBeenCalledTimes(3);
});
