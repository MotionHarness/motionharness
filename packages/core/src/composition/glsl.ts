import type { GpuShaderPass } from '@motionharness/sdk';

/** The fullscreen vertex stage uses conventional bottom-left normalized UVs. */
export const fullscreenVertex = `#version 300 es
out vec2 vUV;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export function bindShaderUniforms(gl: WebGL2RenderingContext, program: WebGLProgram,
  values: GpuShaderPass['uniforms'], textures: Readonly<Record<string, WebGLTexture>>) {
  const active = new Map<string, WebGLActiveInfo>();
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const info = gl.getActiveUniform(program, i)!;
    active.set(info.name.replace(/\[0\]$/, ''), info);
  }
  // Optimized-out declarations are permitted, as in WebGL. Every active uniform
  // must be provided to avoid inheriting another instance's values from the cache.
  for (const [name, info] of active) {
    const location = gl.getUniformLocation(program, info.name);
    if (info.type === gl.SAMPLER_2D) {
      if (info.size !== 1 || !Object.hasOwn(textures, name)) throw new Error(`Sampler ${name}: bind one texture in textures.${name}`);
      continue;
    }
    if (!Object.hasOwn(values ?? {}, name)) throw new Error(`Uniform ${name}: supply uniforms.${name}; uniforms are not injected`);
    const value = values![name], data = Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value as ArrayLike<number>) : [typeof value === 'boolean' ? Number(value) : value as number];
    const types: [number, number, string, boolean?][] = [
      [gl.FLOAT,1,'uniform1fv'],[gl.FLOAT_VEC2,2,'uniform2fv'],[gl.FLOAT_VEC3,3,'uniform3fv'],[gl.FLOAT_VEC4,4,'uniform4fv'],
      [gl.INT,1,'uniform1iv'],[gl.INT_VEC2,2,'uniform2iv'],[gl.INT_VEC3,3,'uniform3iv'],[gl.INT_VEC4,4,'uniform4iv'],
      [gl.BOOL,1,'uniform1iv'],[gl.BOOL_VEC2,2,'uniform2iv'],[gl.BOOL_VEC3,3,'uniform3iv'],[gl.BOOL_VEC4,4,'uniform4iv'],
      [gl.UNSIGNED_INT,1,'uniform1uiv'],[gl.UNSIGNED_INT_VEC2,2,'uniform2uiv'],[gl.UNSIGNED_INT_VEC3,3,'uniform3uiv'],[gl.UNSIGNED_INT_VEC4,4,'uniform4uiv'],
      [gl.FLOAT_MAT2,4,'uniformMatrix2fv',true],[gl.FLOAT_MAT3,9,'uniformMatrix3fv',true],[gl.FLOAT_MAT4,16,'uniformMatrix4fv',true],
      [gl.FLOAT_MAT2x3,6,'uniformMatrix2x3fv',true],[gl.FLOAT_MAT2x4,8,'uniformMatrix2x4fv',true],
      [gl.FLOAT_MAT3x2,6,'uniformMatrix3x2fv',true],[gl.FLOAT_MAT3x4,12,'uniformMatrix3x4fv',true],
      [gl.FLOAT_MAT4x2,8,'uniformMatrix4x2fv',true],[gl.FLOAT_MAT4x3,12,'uniformMatrix4x3fv',true],
    ];
    const type = types.find(([id]) => id === info.type);
    if (!type) throw new Error(`Uniform ${name}: unsupported GLSL type ${info.type}`);
    const [, components, method, matrix] = type;
    if (data.length !== components * info.size || data.some(v => !Number.isFinite(v))) throw new Error(`Uniform ${name}: expected ${components * info.size} finite values`);
    if (method.endsWith('iv') && !method.endsWith('uiv') && data.some(v => !Number.isInteger(v) || v < -2147483648 || v > 2147483647) || method.endsWith('uiv') && data.some(v => !Number.isInteger(v) || v < 0 || v > 4294967295)) throw new Error(`Uniform ${name}: integer values are out of range`);
    const setter = (gl as unknown as Record<string, (...args: any[]) => void>)[method];
    if (matrix) setter.call(gl, location, false, data); else setter.call(gl, location, data);
  }
  let unit = 0;
  for (const [name, texture] of Object.entries(textures)) {
    const info = active.get(name);
    if (!info) continue;
    if (info.type !== gl.SAMPLER_2D || info.size !== 1) throw new Error(`Texture ${name}: shader must declare uniform sampler2D ${name}`);
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(gl.getUniformLocation(program, name), unit++);
  }
}
