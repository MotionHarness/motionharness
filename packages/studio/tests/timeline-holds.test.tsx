// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { TimelineRowView, type TimelineRowActions } from '../src/components/timeline/TimelineRow.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { timelineRows, type TimelineRow } from '../src/studio/timeline-rows.js';

const schema = discoverComposition(defineComposition({
  id: 'holds', width: 100, height: 100, fps: 30, duration: 5,
  component: defineComponent({ id: 'held-layer', parameters: {
    x: field.number({ label: 'X', default: 0, animatable: true,
      defaultAnimation: { keyframes: [{ time: 1, value: 10 }] } }),
  }, component: () => null }),
}));

function fixture() {
  const document = createCompositionDocument(schema), id = document.rootInstanceId;
  document.version = 2;
  document.instances[id].timeRemap = { keyframes: [
    { id: 'a', time: 0, value: 0, easing: 'linear' },
    { id: 'b', time: 1, value: 1, easing: 'linear' },
    { id: 'c', time: 3, value: 1, easing: 'linear' },
    { id: 'd', time: 5, value: 3, easing: 'linear' },
  ] };
  return { document, id, rows: () => timelineRows(document, schema, new Set([id])) };
}

function rowView(row: TimelineRow, scroll = 0, width = 500, selectedKeys = new Set<string>(), ghost?: { ids: string[]; delta: number }) {
  const actions = { markerStart: vi.fn(), markerKey: vi.fn(), markerMenu: vi.fn(), laneStart: vi.fn() };
  const ports = { current: actions as unknown as TimelineRowActions };
  const ui = render(<TimelineRowView row={row} ports={ports} geometry={{ width, scroll, pixelsPerSecond: 100 }} grid={100}
    selectedKeys={selectedKeys} ghost={ghost} root camera={false} visible selected expanded={row.property} labelsOnly={false} locked={false}
    orderDisabled canMove={false} visibilityDisabled layerDragging={false} dropAllowed={false} dropScope={false} layerSettled={false} rangeDisabled
    rangeSelectionDisabled rangeDragging={false} keysDisabled={false} />, { wrapper: StudioThemeProvider });
  return { ...ui, actions };
}

afterEach(cleanup);

it('keeps linear keyframe diamonds while showing a held content-time interval only on the time-remap track', () => {
  const { document, rows } = fixture(), before = JSON.stringify(document), tracks = rows();
  const parameter = tracks.find(row => row.parameter === 'x')!;
  expect(parameter.markers[0].members[0].occurrenceEnd).toBe(3);
  const ordinary = rowView(parameter);
  expect(ordinary.container.querySelector('.studio-timeline-key > i')).toBeTruthy();
  expect(ordinary.container.querySelector('[data-keyframe-hold]')).toBeNull();
  expect(ordinary.container.querySelector('.studio-timeline-key > span')).toBeNull();
  expect(ordinary.container.querySelector('.studio-timeline-hold')).toBeNull();
  ordinary.unmount();

  const retime = tracks.find(row => row.property && row.markers[0].members[0].channel === 'time-remap')!;
  const { container, actions } = rowView(retime, 0, 500, new Set(['b']));
  const band = container.querySelector<HTMLElement>('.studio-timeline-hold')!;
  expect(band.style.left).toBe('100px'); expect(band.style.width).toBe('200px');
  expect(band.getAttribute('aria-label')).toBe('定格 · 1.000–3.000 s');
  const endpoints = [...container.querySelectorAll('[data-hold-boundary]')];
  expect(endpoints.map(node => node.getAttribute('data-keyframe-id'))).toEqual(['b', 'c']);
  expect(endpoints.every(node => !node.hasAttribute('data-keyframe-hold') && node.querySelector('i') && !node.querySelector('svg'))).toBe(true);
  expect(endpoints[0].getAttribute('title')).toBe('1.000 s · 定格区间端点');
  expect(endpoints[0].getAttribute('aria-pressed')).toBe('true');
  expect(container.querySelector('[data-keyframe-id="a"] > i')).toBeTruthy();
  fireEvent.pointerDown(endpoints[0], { button: 0 });
  fireEvent.keyDown(endpoints[0], { key: 'ArrowRight' });
  fireEvent.contextMenu(endpoints[0]);
  expect(actions.markerStart.mock.calls[0][2].members[0].keyframeId).toBe('b');
  expect(actions.markerKey.mock.calls[0][1].members[0].keyframeId).toBe('b');
  expect(actions.markerMenu.mock.calls[0][1].members[0].keyframeId).toBe('b');
  expect(JSON.stringify(document)).toBe(before);
});

it('uses the same square marker for explicit Hold interpolation on parameter and time-remap keys', () => {
  const { document, id, rows } = fixture();
  document.instances[id].tracks.x.keyframes[0].easing = 'step-end';
  document.instances[id].timeRemap = { keyframes: document.instances[id].timeRemap!.keyframes.map((key, index) => index === 0
    ? { ...key, easing: 'step-end' } : key) };
  const tracks = rows(), parameter = tracks.find(row => row.parameter === 'x')!;
  const ordinary = rowView(parameter);
  const key = ordinary.container.querySelector('[data-keyframe-hold]')!;
  expect(key.querySelector('i')).toBeTruthy();
  expect(key.getAttribute('title')).toBe('1.000 s · 冻结帧');
  expect(key.hasAttribute('data-hold-boundary')).toBe(false);
  expect(ordinary.container.querySelector('.studio-timeline-hold')).toBeNull();
  ordinary.unmount();
  const retime = rowView(tracks.find(row => row.property && row.markers[0].members[0].channel === 'time-remap')!);
  expect(retime.container.querySelector('[data-keyframe-id="a"]')?.hasAttribute('data-keyframe-hold')).toBe(true);
  expect(retime.container.querySelector('[data-keyframe-id="a"]')?.getAttribute('title')).toBe('0.000 s · 冻结帧 · 定格区间端点');
});

it('does not mark a collapsed mixed group as entirely held', () => {
  const { document, id, rows } = fixture();
  document.instances[id].tracks.x.keyframes[0].easing = 'step-end';
  const { container } = rowView(rows()[0]);
  const mixed = container.querySelector('[title="1.000 s"]')!;
  expect(mixed).toBeTruthy(); expect(mixed.hasAttribute('data-keyframe-hold')).toBe(false);
});

it('keeps a hold visible when both endpoint keys are outside the scrolled viewport', () => {
  const { rows } = fixture();
  const { container } = rowView(rows().find(row => row.holds?.length)!, 150, 100);
  const band = container.querySelector<HTMLElement>('.studio-timeline-hold')!;
  expect(band.style.left).toBe('0px'); expect(band.style.width).toBe('100px');
  expect(container.querySelector('.studio-timeline-key')).toBeNull();
});

it('resizes the displayed hold with a dragged time-remap endpoint', () => {
  const { rows } = fixture();
  const { container } = rowView(rows().find(row => row.holds?.length)!, 0, 500, new Set(['b']), { ids: ['b'], delta: .5 });
  const band = container.querySelector<HTMLElement>('.studio-timeline-hold')!;
  expect(band.style.left).toBe('150px'); expect(band.style.width).toBe('150px');
  expect(container.querySelector<HTMLElement>('[data-keyframe-id="b"]')!.style.left).toBe('150px');
});

it('shows holds even without a parameter key at the frozen content time, and omits collapsed layer tails', () => {
  const { document, id, rows } = fixture();
  document.instances[id].tracks.x.keyframes[0].time = .5;
  expect(rows().find(row => row.holds?.length)?.holds).toEqual([
    { start: 1, end: 3, startInclusive: true, endInclusive: true },
  ]);
  expect(timelineRows(document, schema, new Set()).every(row => !row.holds)).toBe(true);
});

it('does not label a moving exact curve slice as a hold merely because its endpoints match', () => {
  const { document, id, rows } = fixture();
  document.version = 3;
  document.instances[id].timeRemap = { keyframes: document.instances[id].timeRemap!.keyframes.map((key, index) => index === 1
    ? { ...key, curveSlice: { easing: 'quad-in', from: 0, to: 1, scale: 1 } } : key) };
  expect(rows().every(row => !row.holds?.length)).toBe(true);
});

it('projects a child hold through its parent clock and clips it to the child window', () => {
  const child = defineComponent({ id: 'child-hold', parameters: {}, component: () => null });
  const parent = defineComponent({ id: 'parent-clock', parameters: {
    child: field.component({ label: 'Child', component: child, timing: { start: 1, duration: 2.5 }, editableTiming: true }),
  }, component: () => null });
  const schema = discoverComposition(defineComposition({ id: 'nested-hold', component: parent, width: 100, height: 100, duration: 10, fps: 30 }));
  const document = createCompositionDocument(schema), root = document.rootInstanceId;
  const id = Object.keys(document.instances).find(id => id !== root)!;
  document.version = 2;
  document.instances[root].timeRemap = { keyframes: [
    { id: 'parent-a', time: 0, value: 0, easing: 'linear' }, { id: 'parent-b', time: 10, value: 5, easing: 'linear' },
  ] };
  document.instances[id].timeRemap = { keyframes: [
    { id: 'child-a', time: 0, value: 0, easing: 'linear' }, { id: 'child-b', time: 1, value: 1, easing: 'linear' },
    { id: 'child-c', time: 3, value: 1, easing: 'linear' },
  ] };
  const holds = timelineRows(document, schema, new Set([id])).find(row => row.holds?.length)!.holds!;
  expect(holds).toHaveLength(1);
  expect(holds[0].start).toBeCloseTo(4); expect(holds[0].end).toBeCloseTo(7);
  expect(holds[0].startInclusive).toBe(true); expect(holds[0].endInclusive).toBe(false);
});
