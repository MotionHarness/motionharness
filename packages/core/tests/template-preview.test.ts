import {describe, expect, it} from 'vitest';
import type {CompositionSchema} from '@motionharness/sdk';
import {createCompositionDocument, type CompositionDocument} from '../src/composition/document.js';
import {applyTemplateEdit, readPreviewRuntime, type ProTemplateRuntime} from '../src/template-preview.js';

const schema: CompositionSchema = {
  version: 1, id: 'template', rootComponentId: 'root', settings: {width: 800, height: 450, fps: 30, duration: 4},
  components: {root: {
    parameters: {text: {kind: 'text', label: 'Text', default: 'Default'}, hidden: {kind: 'number', label: 'Hidden', default: 3}, size: {kind: 'number', label: 'Size', default: 10}, result: {kind: 'number', label: 'Result', default: 0}, media: {kind: 'asset', label: 'Media', accept: 'image', default: {$asset: 'd'.repeat(64), kind: 'image', name: 'image.png'}, optional: true}},
    outputs: {result: {parameter: 'result', dependencies: ['size']}},
    controls: {customize: {label: 'Customize', placement: 'standard', parameters: ['text', 'size', 'result', 'media']}},
  }},
};

function fixture() {
  let serial = 0;
  const document = createCompositionDocument(schema, () => 'test-' + ++serial);
  const runtime: ProTemplateRuntime = {format: 'mh-template-runtime', version: 1, projectType: 'pro', sourceSha256: 'a'.repeat(64), toolchainDigest: 'sha256:' + 'b'.repeat(64), buildId: 'c'.repeat(64), settings: schema.settings, schema, document, entry: 'experience.html', frame: 'frame.html', cover: 'cover.png', styles: [], assets: []};
  const edit = (operations: unknown[], current: CompositionDocument = document) => ({instanceId: current.rootInstanceId, control: 'customize', time: 0.5, expectedRevision: current.revision, expectedBuildId: runtime.buildId, operations});
  return {document, runtime, edit};
}

describe('template parameter boundary', () => {
  it.each([undefined, null, 'text', ['text', 'text'], ['missing'], [1]])('rejects an invalid scope at the runtime boundary: %j', parameters => {
    const {runtime} = fixture();
    const input = structuredClone(runtime);
    Object.assign(input.schema.components.root.controls!.customize, {parameters});
    expect(() => readPreviewRuntime(input)).toThrow('scope');
  });

  it('uses shared edits and resets without changing the frozen document', () => {
    const {document, runtime, edit} = fixture();
    const changed = applyTemplateEdit(runtime, document, 0.5, edit([{type: 'edit', parameter: 'text', value: 'Changed', time: 0.5}]));
    expect(changed.instances[changed.rootInstanceId].values.text).toBe('Changed');
    expect(document.instances[document.rootInstanceId].values.text).toBe('Default');
    const reset = applyTemplateEdit(runtime, changed, 0.5, edit([{type: 'reset', parameters: [{instanceId: changed.rootInstanceId, parameter: 'text'}]}], changed));
    expect(reset.instances[reset.rootInstanceId].values.text).toBe('Default');
  });

  it.each(['hidden', 'result', 'media'])('rejects a noneditable shortcut target %s', parameter => {
    const {document, runtime, edit} = fixture();
    expect(() => applyTemplateEdit(runtime, document, 0.5, edit([{type: 'edit', parameter, value: 1}]))).toThrow();
  });

  it.each(['timing', 'geometry', 'effects', 'list', 'keyframe/set', 'settings'])('rejects the additional command %s', type => {
    const {document, runtime, edit} = fixture();
    expect(() => applyTemplateEdit(runtime, document, 0.5, edit([{type, parameter: 'size', value: 4}]))).toThrow('unavailable');
  });

  it('rejects stale revisions and per-operation channel or time overrides', () => {
    const {document, runtime, edit} = fixture();
    const valid = edit([{type: 'edit', parameter: 'text', value: 'Changed'}]);
    expect(() => applyTemplateEdit(runtime, document, 0.5, {...valid, expectedRevision: -1})).toThrow('old preview');
    expect(() => applyTemplateEdit(runtime, document, 0.5, edit([{type: 'edit', parameter: 'text', value: 'Changed', channel: 'time-remap'}]))).toThrow();
    expect(() => applyTemplateEdit(runtime, document, 0.5, edit([{type: 'edit', parameter: 'text', value: 'Changed', time: 2}]))).toThrow();
  });

  it('rejects the whole linked edit when any value fails kernel validation', () => {
    const {document, runtime, edit} = fixture();
    expect(() => applyTemplateEdit(runtime, document, 0.5, edit([{type: 'edit', parameter: 'text', value: 'Changed'}, {type: 'edit', parameter: 'size', value: 'wrong type'}]))).toThrow();
    expect(document.instances[document.rootInstanceId].values.text).toBe('Default');
  });
});
