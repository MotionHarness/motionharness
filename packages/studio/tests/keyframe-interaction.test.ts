import { expect, it } from 'vitest';
import { snapKeyframeDelta, navigationKeyframes, keyframeSnapTargets } from '../src/studio/keyframe-interaction.js';
import type { DisplayKeyframe } from '../src/studio/keyframe-index.js';
const key = (parameter: string, time: number, instanceId = 'layer'): DisplayKeyframe => ({ instanceId, parameter, channel:'parameter', keyframeId: `${instanceId}:${parameter}:${time}`, occurrenceId: `${parameter}:${time}`, localTime: time, time, value: time, easing:'linear' });

it('snaps every selected member by one delta and preserves spacing at boundaries', () => {
  expect(snapKeyframeDelta(.96, [1, 2], [3], 100, 5)).toBe(1);
  expect(snapKeyframeDelta(-1.98, [1, 2], [0], 100, 5)).toBe(-1);
  expect(snapKeyframeDelta(10, [1, 2], [5], 100, 5)).toBe(3);
  expect(snapKeyframeDelta(.96, [1, 2], [3], 100, 5, {bypass:true})).toBe(.96);
  expect(snapKeyframeDelta(.96, [1, 2], [3], 200, 5)).toBe(.96);
});
it('snaps to exact seconds before using the optional frame grid', () => {
  expect(snapKeyframeDelta(.951, [1], [1.953], 100, 5, {frames:30})).toBeCloseTo(.953);
  expect(snapKeyframeDelta(.951, [1], [], 100, 5, {frames:30})).toBeCloseTo(29/30);
  expect(snapKeyframeDelta(.951, [1], [1.953], 100, 5, {frames:30,bypass:true})).toBe(.951);
});
it('excludes every projection of the moved source from snap targets', () => {
  const selected = key('x', 1), repeat = {...selected,time:3,occurrenceId:'repeat'};
  const targets = keyframeSnapTargets([selected,repeat,key('y',2)], [selected], [], 4, 5);
  expect(targets).not.toContain(1);expect(targets).not.toContain(3);expect(targets).toEqual(expect.arrayContaining([0,2,4,5]));
});
it('navigation requires a selected track or layer and ignores out-of-project keys', () => {
  const keys = [key('x',3),key('y',2),key('x',1),key('x',4,'other'),key('x',6)];
  expect(navigationKeyframes(keys,[{instanceId:'layer',parameter:'x'}],[],5).map(k=>k.time)).toEqual([1,3]);
  expect(navigationKeyframes(keys,[],[],5)).toEqual([]);
  expect(navigationKeyframes(keys,[],['other'],5).map(k=>k.time)).toEqual([4]);
});
