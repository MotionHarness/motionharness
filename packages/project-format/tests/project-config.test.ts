import {expect, it} from 'vitest';
import {validateProjectConfig} from '../src/project-config.js';

const pro = {version: 3, projectType: 'pro', runtimeVersion: 1, entry: 'src/project.ts'};

it('accepts the template a project came from and rejects incomplete records', () => {
  expect(validateProjectConfig({...pro, template: {templateId: 'tpl', versionId: 'ver', link: 'https://example.test/t', sha256: 'ab'.repeat(32)}})).toBe('pro');
  for (const template of ['tpl', {templateId: 'tpl', versionId: 'ver'}, {templateId: 'tpl', versionId: 'ver', link: ''},
    {templateId: 'tpl', versionId: 'ver', link: 'l', sha256: 'short'}, {templateId: 'tpl', versionId: 'ver', link: 'l', extra: 1}]) {
    expect(() => validateProjectConfig({...pro, template})).toThrow('template must record templateId, versionId and link');
  }
});
