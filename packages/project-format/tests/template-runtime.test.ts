import {describe, expect, it} from 'vitest';
import {readTemplateRuntime, readTemplateRenderContext} from '../src/template-runtime.js';

const sourceSha256 = 'a'.repeat(64);
function fixture() {
  return {
    format: 'mh-template-runtime', version: 1, projectType: 'standard',
    sourceSha256, toolchainDigest: 'sha256:' + 'b'.repeat(64), buildId: 'c'.repeat(64),
    settings: {width: 800, height: 450, duration: 4, fps: 30},
    config: {version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'scene.js', width: 800, height: 450, duration: 4, fps: 30},
    entry: 'experience.html', frame: 'frame.html', cover: 'cover.png', styles: [], assets: [],
    files: ['experience.html', 'frame.html', 'cover.png'].map(path => ({path, bytes: 42, sha256: 'd'.repeat(64), mime: path.endsWith('.png') ? 'image/png' : 'text/html'})),
  };
}

describe('published template runtime', () => {
  it('accepts a complete runtime with the frozen source and toolchain', () => {
    const input = fixture();
    expect(readTemplateRuntime(input, {sourceSha256, toolchainDigest: input.toolchainDigest})).toEqual(input);
  });

  it('keeps saved Standard values separate from defaults', () => {
    const input = fixture();
    const config = {...input.config, parameters: {speed: {kind: 'number', default: 1}}};
    const document = {values: {speed: 2}, followDefaults: []};
    expect(readTemplateRuntime({...input, config, document})).toMatchObject({config, document});
    expect(() => readTemplateRuntime({...input, config, document: {values: {stale: 2}}})).toThrow('snapshot');
  });

  it('rejects missing entries, conflicting names, wrong MIME and provenance', () => {
    const missing = fixture(); missing.files.pop();
    expect(() => readTemplateRuntime(missing)).toThrow();
    const collision = fixture(); collision.files.push({...collision.files[0], path: 'EXPERIENCE.html'});
    expect(() => readTemplateRuntime(collision)).toThrow('Equivalent');
    const wrongMime = fixture(); wrongMime.files[0].mime = 'image/png';
    expect(() => readTemplateRuntime(wrongMime)).toThrow('MIME');
    expect(() => readTemplateRuntime(fixture(), {sourceSha256: 'f'.repeat(64)})).toThrow('provenance');
  });

  it('rejects paths that could escape a review capability prefix', () => {
    for (const path of ['../cover.png', '/cover.png', 'assets/%2e%2e/cover.png', 'assets\\cover.png']) {
      const input = fixture(); input.files[2].path = path;
      expect(() => readTemplateRuntime(input)).toThrow();
    }
  });

  it('binds each original identity and MIME to its declared file', () => {
    const input = {...fixture(), assets: [{reference: {$asset: 'e'.repeat(64), kind: 'image', name: 'image.png'}, file: 'cover.png', mime: 'image/png'}]};
    expect(() => readTemplateRuntime(input)).toThrow('asset identity');
    input.assets[0].reference.$asset = 'd'.repeat(64);
    expect(readTemplateRuntime(input).assets).toEqual(input.assets);
    input.assets.push(input.assets[0]);
    expect(() => readTemplateRuntime(input)).toThrow('asset identity');
  });

  it('rejects excessive dimensions and mutable toolchains', () => {
    const large = fixture(); large.settings.width = 8192; large.settings.height = 8192;
    expect(() => readTemplateRuntime(large)).toThrow('pixel budget');
    const mutable = fixture(); mutable.toolchainDigest = 'latest';
    expect(() => readTemplateRuntime(mutable)).toThrow('immutable');
  });

  it('keeps a saved Pro document and defers composition semantics to the editor kernel', () => {
    const input = {...fixture(), projectType: 'pro', schema: {version: 1, id: 'project'}, document: {revision: 7, settings: {width: 800, height: 450, duration: 4, fps: 30}, instances: {root: {values: {text: 'Saved title'}}}}};
    const parsed = readTemplateRuntime(input);
    expect(parsed.projectType).toBe('pro');
    if (parsed.projectType === 'pro') expect(parsed.document).toEqual(input.document);
  });

  it('allows render discovery before the final file inventory exists', () => {
    const {files: _, ...context} = fixture();
    expect(readTemplateRenderContext(context).projectType).toBe('standard');
    expect(() => readTemplateRuntime(context)).toThrow('inventory');
  });
});
