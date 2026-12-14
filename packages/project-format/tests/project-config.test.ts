import {expect, it} from 'vitest';
import {validateProjectConfig, validateStandardParameters} from '../src/project-config.js';
import type {StandardConfig} from '../src/project-config.js';

const pro = {version: 3, projectType: 'pro', runtimeVersion: 1, entry: 'src/project.ts'};
const standard = {version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'src/scene.ts', width: 640, height: 360, duration: 4, fps: 30} as const;

it('accepts the template a project came from and rejects incomplete records', () => {
  expect(validateProjectConfig({...pro, template: {templateId: 'tpl', versionId: 'ver', link: 'https://example.test/t', sha256: 'ab'.repeat(32)}})).toBe('pro');
  for (const template of ['tpl', {templateId: 'tpl', versionId: 'ver'}, {templateId: 'tpl', versionId: 'ver', link: ''},
    {templateId: 'tpl', versionId: 'ver', link: 'l', sha256: 'short'}, {templateId: 'tpl', versionId: 'ver', link: 'l', extra: 1}]) {
    expect(() => validateProjectConfig({...pro, template})).toThrow('template must record templateId, versionId and link');
  }
});

it('keeps plain Standard configs valid and accepts full scalar and table parameter declarations', () => {
  expect(validateProjectConfig(standard)).toBe('standard');
  const parameterized: StandardConfig = {
    ...standard,
    parameters: {
      headline: {kind: 'text', default: 'Launch', group: 'Copy'},
      accent: {kind: 'color', label: 'Accent Color', default: '#3366ff', group: 'Theme'},
      speed: {kind: 'number', default: 1.5, min: 0.5, max: 3, step: 0.25, unit: 'x'},
      showBadge: {kind: 'boolean', label: 'Badge', default: true},
      layout: {kind: 'select', default: 'split', options: [{label: 'Split', value: 'split'}, {label: 'Center', value: 'center'}]},
      series: {
        kind: 'table',
        label: 'Data Series',
        group: 'Data',
        identity: 'id',
        minItems: 1,
        maxItems: 5,
        columns: {
          id: {kind: 'text', default: 'a'},
          value: {kind: 'number', default: 10, min: 0, max: 100},
          tint: {kind: 'color', default: 'rgb(10, 20, 30)'},
          enabled: {kind: 'boolean', default: true},
          tier: {kind: 'select', default: 'core', options: [{label: 'Core', value: 'core'}, {label: 'Pro', value: 'pro'}]},
        },
        default: [
          {id: 'q1', value: 25, tint: '#ff0000', enabled: true, tier: 'core'},
          {id: 'q2', value: 75, tint: '#00ff00', enabled: false, tier: 'pro'},
        ],
      },
    },
  };
  expect(validateProjectConfig(parameterized)).toBe('standard');
  validateStandardParameters(parameterized.parameters);
});

it('rejects malformed Standard parameters and wrapped table defaults', () => {
  for (const parameters of [
    [],
    {bad: {kind: 'asset', default: 'x'}},
    {bad: {kind: 'text', default: 'x', animatable: true}},
    {bad: {kind: 'number', default: 1, unit: ' '}},
    {' title': {kind: 'text', default: 'x'}},
    {title: {kind: 'text'}},
    {title: {kind: 'text', default: 123}},
    {title: {kind: 'text', default: 'ok', label: '   '}},
    {title: {kind: 'text', default: 'ok', group: ''}},
    {count: {kind: 'number', default: 10, min: 0, max: 5}},
    {count: {kind: 'number', default: 2, min: 5, max: 1}},
    {count: {kind: 'number', default: 2, step: 0}},
    {count: {kind: 'number', default: 2, unit: 42}},
    {tint: {kind: 'color', default: 'not-a-color'}},
    {mode: {kind: 'select', default: '', options: [{label: 'None', value: ''}]}},
    {mode: {kind: 'select', default: 'missing', options: [{label: 'A', value: 'a'}]}},
    {mode: {kind: 'select', default: 'a', options: [{label: 'A', value: 'a'}, {label: 'Dup', value: 'a'}]}},
    {rows: {kind: 'table', identity: 'flag', columns: {flag: {kind: 'boolean', default: true}}, default: [{flag: true}]}},
    {rows: {kind: 'table', identity: 'id', columns: {id: {kind: 'text', default: 'a'}}, default: [{id: 'r1', values: {id: 'a'}}]}},
    {rows: {kind: 'table', identity: 'id', columns: {id: {kind: 'text', default: 'a'}}, default: [{id: 'same'}, {id: 'same'}]}},
    {rows: {kind: 'table', identity: 'id', columns: {id: {kind: 'text', default: 'a'}}, default: [{id: '   '}]}},
    {rows: {kind: 'table', identity: 'id', columns: {id: {kind: 'text', default: 'a'}}, minItems: 2, default: [{id: 'only'}]}},
  ]) {
    expect(() => validateProjectConfig({...standard, parameters})).toThrow();
  }
});
