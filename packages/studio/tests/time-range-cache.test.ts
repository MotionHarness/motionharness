import { expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, defineMediaComponent, discoverComposition, field } from '@motionharness/sdk';
import * as core from '@motionharness/core/composition';
import { compositionMutations } from '@motionharness/core/composition-commands';
import { studioTimeRanges } from '../src/studio/time-range-cache.js';
import { studioKeyframeIndex } from '../src/studio/keyframe-index.js';

function fixture() {
  const leaf = defineComponent({ id: 'range-leaf', parameters: { x: field.number({ label: 'X', default: 0, animatable: true, defaultAnimation: { keyframes: [{ time: 0, value: 0 }, { time: 1, value: 10 }] } }) }, component: () => null });
  const root = defineComponent({ id: 'range-root', parameters: { children: field.componentList({ label: 'Children', component: leaf, initialItems: [{}, {}], editableTiming: true, timing: { start: 1, duration: 2 } }) }, component: () => null });
  const schema = discoverComposition(defineComposition({ id: 'ranges', component: root, width: 100, height: 100, fps: 30, duration: 5 }));
  const document = core.createCompositionDocument(schema), id = (document.instances[document.rootInstanceId].values.children as { $instance: string }[])[0].$instance;
  return { document, schema, id };
}
it('shares known clock inputs across visual, keyframe, name and output-setting edits', () => {
  const { document, schema, id } = fixture(), ranges = studioTimeRanges(document, schema), index = studioKeyframeIndex(document, schema);
  const calculate = vi.spyOn(core, 'compositionTimeRanges');
  try {
    const next = structuredClone(document);
    next.revision++;
    next.instances[id].values.x = 42;
    next.instances[id].name = 'Renamed';
    next.instances[id].tracks.x.keyframes[1].value = 99;
    next.instances[id].tracks.x.loop = { start: 0, end: 1, mode: 'repeat' };
    next.settings.width = 200;
    next.settings.fps = 60;
    next.title = 'Another title';
    expect(studioTimeRanges(next, schema)).toBe(ranges);
    expect(studioTimeRanges(structuredClone(next), schema)).toBe(ranges);
    expect(studioKeyframeIndex(next, schema)).not.toBe(index);
    expect(studioKeyframeIndex(next, schema).sourceKeys.find(key => key.instanceId === id && key.localTime === 1)?.value).toBe(99);
    expect(calculate).not.toHaveBeenCalled();
    expect(ranges).toEqual(core.compositionTimeRanges(next, schema));
  } finally { calculate.mockRestore(); }
});
it('invalidates clocks, containment, duration and replacement contracts', () => {
  const { document, schema, id } = fixture(), ranges = studioTimeRanges(document, schema);
  const variants: core.CompositionDocument[] = [];
  const change = (edit: (next: core.CompositionDocument) => void) => { const next = structuredClone(document); edit(next); variants.push(next); };
  change(next => { next.instances[id].timing.start = 2; });
  change(next => { next.instances[id].timing.offset = .5; });
  change(next => { next.settings.duration = 8; });
  change(next => { next.instances[document.rootInstanceId].timeRemap = { keyframes: [{ id: 'a', time: 0, value: 5, easing: 'linear' }, { id: 'b', time: 5, value: 0, easing: 'linear' }] }; next.version = 2; });
  change(next => { (next.instances[next.rootInstanceId].values.children as { $instance: string }[]).reverse(); });
  for (const next of variants) {
    const cached = studioTimeRanges(next, schema);
    expect(cached).not.toBe(ranges);
    expect(cached).toEqual(core.compositionTimeRanges(next, schema));
    expect(studioTimeRanges(document, schema)).toBe(ranges);
  }
  const locked = structuredClone(schema);
  locked.components['range-root'].parameters.children.editableTiming = false;
  expect(studioTimeRanges(document, locked).get(id)?.editable).toBe(false);
  expect(studioTimeRanges(document, locked)).not.toBe(ranges);
});
it('updates ranges when valid layers, sounds and a camera are added or removed', () => {
  const { document, schema, id } = fixture();
  let previous = studioTimeRanges(document, schema);
  const check = (next: core.CompositionDocument) => {
    core.validateCompositionDocument(next, schema);
    const ranges = studioTimeRanges(next, schema);
    expect(ranges).not.toBe(previous);
    expect(ranges).toEqual(core.compositionTimeRanges(next, schema));
    previous = ranges;
    return next;
  };
  let next = check(core.editCompositionList(document, schema, { ownerId: document.rootInstanceId, parameter: 'children', operation: 'add', expectedRevision: document.revision }));
  expect(previous.size).toBe(4);
  next = check(core.editCompositionList(next, schema, { ownerId: next.rootInstanceId, parameter: 'children', operation: 'remove', instanceId: id, expectedRevision: next.revision }));
  expect(previous.has(id)).toBe(false);
  next = check(core.editCompositionAudio(next, schema, { operation: 'add', ownerId: next.rootInstanceId, asset: { $asset: 'a'.repeat(64), kind: 'audio', name: 'voice.wav' }, duration: 3, expectedRevision: next.revision }));
  const sound = next.instances[next.rootInstanceId].sounds![0].$instance;
  expect(previous.get(sound)).toMatchObject({ start: 0, end: 3, editable: true });
  next = check(core.editCompositionAudio(next, schema, { operation: 'remove', instanceId: sound, expectedRevision: next.revision }));
  expect(previous.has(sound)).toBe(false);
  next = check(compositionMutations.camera(next, schema, { operation: 'add', expectedRevision: next.revision }));
  const camera = next.cameraInstanceId!;
  expect(previous.has(camera)).toBe(true);
  check(compositionMutations.camera(next, schema, { operation: 'remove', expectedRevision: next.revision }));
  expect(previous.has(camera)).toBe(false);
});
it('inherits mapped video ranges for linked sounds and invalidates when they are unlinked', () => {
  const video = defineMediaComponent({ id: 'range-video', asset: { $asset: 'b'.repeat(64), kind: 'video', name: 'clip.mp4' } });
  const root = defineComponent({ id: 'range-video-root', parameters: { clip: field.component({ label: 'Clip', component: video, timing: { start: .4, duration: 2.4 } }) }, component: () => null });
  const schema = discoverComposition(defineComposition({ id: 'video-ranges', component: root, width: 100, height: 100, fps: 30, duration: 4 }));
  let document = core.createCompositionDocument(schema);
  const id = (document.instances[document.rootInstanceId].values.clip as { $instance: string }).$instance;
  for (const instanceId of [document.rootInstanceId, id]) {
    document = core.editCompositionTimeRemap(document, schema, { instanceId, remap: { keyframes: [{ time: 0, value: 0 }, { time: 4, value: 3 }] }, expectedRevision: document.revision });
  }
  const before = studioTimeRanges(document, schema);
  const linked = core.editCompositionAudio(document, schema, { operation: 'link-video', instanceId: id, expectedRevision: document.revision });
  const sound = linked.instances[id].sounds![0].$instance, ranges = studioTimeRanges(linked, schema);
  core.validateCompositionDocument(linked, schema);
  expect(ranges).not.toBe(before);
  expect(ranges).toEqual(core.compositionTimeRanges(linked, schema));
  expect(ranges.get(sound)).toEqual({ ...ranges.get(id), editable: false });
  const detached = core.editCompositionAudio(linked, schema, { operation: 'unlink-video', instanceId: sound, expectedRevision: linked.revision });
  expect(studioTimeRanges(detached, schema)).not.toBe(ranges);
  expect(studioTimeRanges(detached, schema)).toEqual(core.compositionTimeRanges(detached, schema));
});
