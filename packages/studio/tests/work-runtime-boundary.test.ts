import { expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Studio reaches author code only through WorkRuntime (Pro) or StandardWorkRuntime (Standard); docs/design/template-studio.md §3. */
const implementations: Record<string, readonly string[]> = {
  'studio/work-runtime-direct.tsx': ['scene', 'frame', 'author', 'render'],
  'studio/work-scene-dom.ts': ['scene', 'frame'],
  'studio/CompositionPreview.tsx': ['render'],
  'studio/source-update.ts': ['module'],
  'view/runtime-direct.tsx': ['author'],
  'view/standard-runtime.ts': ['standard', 'module'],
  'standard/runtime-isolated.ts': ['standard'],
  'standard/export-preview.tsx': ['standard'],
  // Isolated runtime: only matches handshake sources and posts the port to its own sandboxed iframes.
  'studio/work-runtime-isolated.tsx': ['frame'],
};
const rules: { name: string; pattern: RegExp; hint: string }[] = [
  { name: 'scene', pattern: /viewport-dom|\bviewport(Parent|Contains|Elements|Bounds|Hits|PointerCapture)\b|\brelayViewportEvents\b/, hint: 'use WorkScene (useWorkScene / runtime.scene)' },
  { name: 'frame', pattern: /\bcontent(Window|Document)\b|__mhFrame|__mhStandard/, hint: 'use runtime.snapshot / runtime.scene / StandardWorkRuntime' },
  { name: 'author', pattern: /\b(createComponentControl|evaluateComponentAction|sampleCompositionOutputs|compositionDefinitions|createComputedEvaluator|evaluateComputedValues|createCompositionAudio)\b|\.definition\.(actions|controls|outputs)\b|\.outputs\??\.[\w$]+\??\.evaluate\b/, hint: 'use runtime.renderControl / evaluateAction / sampleOutputs / createAudio' },
  { name: 'render', pattern: /<(CompositionView|CompositionSurface|CompositionViewport)\b/, hint: 'render runtime.Viewport / runtime.SnapshotScene' },
  { name: 'module', pattern: /discovery\.js|project\.js/, hint: 'load author modules only in the direct runtime loaders' },
  { name: 'standard', pattern: /\b(createStandardViewport|createStandardPreview|createSandboxedStandardPreview|mountStandardPreview|mountStandardStudioRuntime)\b/, hint: 'use StandardWorkRuntime.createPreview / ExportPreview' },
];

function scan() {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const violations: string[] = [], files: string[] = [];
  function visit(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { visit(path); continue; }
      if (!/\.tsx?$/.test(entry.name)) continue;
      const file = relative(root, path).split('\\').join('/'), allowed = implementations[file] ?? [];
      files.push(file);
      readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
        for (const rule of rules) if (!allowed.includes(rule.name) && rule.pattern.test(line)) violations.push(`${file}:${index + 1} [${rule.name}] ${rule.hint}`);
      });
    }
  }
  visit(root);
  return { violations, files };
}

it('routes every Studio access to template code through the work runtime', () => {
  const { violations, files } = scan();
  expect(files).toEqual(expect.arrayContaining(['standard/index.ts', 'standard/workspace.tsx', 'standard/dialogs.tsx', 'studio/CompositionStudio.tsx']));
  for (const file of Object.keys(implementations)) expect(files).toContain(file);
  expect(violations).toEqual([]);
});

it('recognises the Standard author-code touchpoints it guards', () => {
  const caught = (line: string) => rules.filter(rule => rule.pattern.test(line)).map(rule => rule.name);
  expect(caught("import {createStandardPreview} from '@motionharness/core/standard-preview';")).toEqual(['standard']);
  expect(caught('const viewport=createStandardViewport(scene,base,state);')).toEqual(['standard']);
  expect(caught('import(/* @vite-ignore */ `${base}/build/${generation}/project.js`)')).toEqual(['module']);
  expect(caught('await frame.__mhStandard.prepareFrame(time);')).toEqual(['frame']);
  // Type-only use of the shared state shape is not author code.
  expect(caught("import type {StandardState} from '@motionharness/core/standard-viewport';")).toEqual([]);
});
