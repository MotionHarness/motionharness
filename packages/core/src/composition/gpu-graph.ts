import type { GpuGraph, GpuGraphPass, GpuTextureReference } from '@motionharness/sdk';
const identifier = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) &&
  !['__proto__', 'constructor', 'prototype'].includes(name) && !name.startsWith('gl_') && !name.startsWith('mh_');
export function textureKey(reference: GpuTextureReference): string {
  if (!reference || typeof reference !== 'object' || Array.isArray(reference) || Object.keys(reference).length !== 1)
    throw new Error('GPU texture reference must identify one input or pass');
  const kind = Object.hasOwn(reference, 'input') ? 'input' : Object.hasOwn(reference, 'pass') ? 'pass' : undefined;
  const name = kind && (reference as unknown as Record<string, unknown>)[kind];
  if (!kind || typeof name !== 'string' || !identifier(name)) throw new Error('Invalid GPU texture reference');
  return `${kind}:${name}`;
}
/** Validate the entire graph, then schedule only output-reachable work. */
export function planGpuGraph(graph: GpuGraph, inputNames: readonly string[]) {
  if (!graph || !Array.isArray(graph.passes)) throw new Error('Invalid GPU graph');
  if(graph.passes.length>32)throw new Error('GPU graphs support at most 32 passes');
  for(const pass of graph.passes){
    if(!pass||typeof pass!=='object')throw new Error('Invalid GPU graph pass');
    if('fragmentShader' in pass){
      if('fragment' in pass||'input' in pass||'mix' in pass||'enabled' in pass)throw new Error(`GPU pass ${pass.id}: full shaders use explicit textures; remove shorthand input/fragment/mix/enabled`);
      if(typeof pass.fragmentShader!=='string'||!/^\s*#version 300 es\b/m.test(pass.fragmentShader)||pass.fragmentShader.length>65536)throw new Error(`GPU pass ${pass.id}: provide a complete GLSL ES 3.00 fragmentShader starting with #version 300 es`);
      if(pass.vertexShader!==undefined&&(typeof pass.vertexShader!=='string'||!/^\s*#version 300 es\b/m.test(pass.vertexShader)||pass.vertexShader.length>65536))throw new Error(`GPU pass ${pass.id}: vertexShader must be complete GLSL ES 3.00`);
      if(pass.alphaMode!==undefined&&!['straight','premultiplied'].includes(pass.alphaMode))throw new Error(`GPU pass ${pass.id}: invalid alphaMode`);
      if(pass.uniforms!==undefined&&(!pass.uniforms||typeof pass.uniforms!=='object'||Array.isArray(pass.uniforms)))throw new Error(`GPU pass ${pass.id}: invalid uniforms`);
      for(const [name,value] of Object.entries(pass.uniforms??{})){
        if(!identifier(name)||!(typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)||(Array.isArray(value)||value instanceof Float32Array||value instanceof Int32Array||value instanceof Uint32Array)&&value.length>0&&value.length<=4096&&Array.from(value).every(Number.isFinite)))throw new Error(`GPU pass ${pass.id}: invalid uniform ${name}`);
      }
    }else throw new Error(`GPU pass ${pass.id}: fragmentShader with complete GLSL ES 3.00 is required`);
  }
  if (inputNames.length > 64 || new Set(inputNames).size !== inputNames.length || inputNames.some(name => !identifier(name)))
    throw new Error('Invalid GPU graph input names (maximum 64)');
  const inputs = new Set(inputNames), passes = new Map<string, GpuGraphPass>();
  for (const pass of graph.passes) {
    if (typeof pass.id !== 'string' || !identifier(pass.id) || passes.has(pass.id)) throw new Error('Invalid or duplicate GPU pass ID');
    if (pass.size && ![pass.size.width, pass.size.height].every(value => Number.isFinite(value) && value > 0 && value <= 32767))
      throw new Error('Invalid GPU pass dimensions');
    if (pass.textures !== undefined && (!pass.textures || typeof pass.textures !== 'object' || Array.isArray(pass.textures)))
      throw new Error('Invalid GPU texture bindings');
    for (const name of Object.keys(pass.textures ?? {})) if (!identifier(name) || Object.hasOwn(pass.uniforms ?? {}, name))
      throw new Error(`Invalid/conflicting GPU sampler: ${name}`);
    passes.set(pass.id, pass);
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  function visit(reference: GpuTextureReference, schedule?: GpuGraphPass[], usedInputs?: Set<string>) {
    const key = textureKey(reference);
    if ('input' in reference) {
      if (!inputs.has(reference.input)) throw new Error(`Unknown GPU input: ${reference.input}`);
      usedInputs?.add(reference.input); return;
    }
    const pass = passes.get(reference.pass);
    if (!pass) throw new Error(`Unknown GPU pass: ${reference.pass}`);
    if (visiting.has(key)) throw new Error('GPU graph contains a cycle');
    if (visited.has(key)) return;
    visiting.add(key);

    for (const binding of Object.values(pass.textures ?? {})) visit(binding, schedule, usedInputs);
    visiting.delete(key); visited.add(key); schedule?.push(pass);
  }
  for (const pass of graph.passes) visit({ pass: pass.id });
  visit(graph.output); visited.clear();
  const ordered: GpuGraphPass[] = [], usedInputs = new Set<string>();
  visit(graph.output, ordered, usedInputs);
  return { passes: ordered, inputs: [...usedInputs] };
}
