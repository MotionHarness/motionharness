#!/usr/bin/env node
// Transient compiler owned by the Rust daemon. stdout is the versioned result;
// this process never serves HTTP or owns project data, sessions, or browsers.
import { buildCompositionPlatform, buildReactComposition, buildStandardProject } from '@motionharness/builder';
import { fileURLToPath } from 'node:url';
import { relative } from 'node:path';
import { build } from 'vite';
import { existsSync, realpathSync } from 'node:fs';

console.log = (...values) => console.error(...values);
// Authors read build failures: plain text, source paths relative to the project
// snapshot and no compiler stack. Unknown failures keep their full detail.
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function describeBuildFailure(error, root) {
  if (!(error instanceof Error) || !root) return String(error?.stack ?? error);
  let text = error.message.replace(/\u001b\[[0-9;]*m/g, '');
  for (const base of new Set([root, ...(existsSync(root) ? [realpathSync(root)] : [])])) {
    const path = escape(base.replace(/^[\\/]+/, '')).replace(/\\\\|\//g, '[\\\\/]');
    text = text.replace(new RegExp(`(?:(?:\\.\\.[\\\\/])+|[\\\\/]|\\b[A-Za-z]:[\\\\/])${path}[\\\\/]`, 'g'), '');
    // Rolldown prints paths relative to this process when the snapshot is nearby.
    const nearby = escape(relative(process.cwd(), base)).replace(/\\\\|\//g, '[\\\\/]');
    if (nearby) text = text.replace(new RegExp(`(?:\\.[\\\\/])?${nearby}[\\\\/]`, 'g'), '');
  }
  return text.split('\n').filter(line => !/^\s+at\s/.test(line)).join('\n').trim();
}
const hostEntry = name => {
  const compiled = fileURLToPath(new URL(`./${name}.js`, import.meta.url));
  const source = fileURLToPath(new URL(`./${name}.ts`, import.meta.url));
  return existsSync(compiled) ? compiled : existsSync(source) ? source : fileURLToPath(new URL(`./${name}.tsx`, import.meta.url));
};
let response, request;
try {
  const chunks = []; let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Build request too large');
    chunks.push(chunk);
  }
  request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (request.version !== 1) throw new Error('Incompatible build tool protocol');
  if (request.communityConfigUrl !== undefined && typeof request.communityConfigUrl !== 'string') throw new Error('Invalid community config URL');
  const define = { __MH_COMMUNITY_CONFIG_URL__: JSON.stringify(request.communityConfigUrl ?? process.env.MH_COMMUNITY_CONFIG_URL ?? '') };
  let result;
  if (request.operation === 'platform') {
    result = await buildCompositionPlatform(request.options);
  } else if (request.operation === 'home') {
    await build({configFile:false, logLevel:'error', define:{'process.env.NODE_ENV':JSON.stringify('production')}, resolve:{dedupe:['react','react-dom']}, build:{
      outDir:request.options.directory, emptyOutDir:false,
      rolldownOptions:{output:{chunkFileNames:"chunks/[name]-[hash].js"}},
      lib:{entry:hostEntry('studio-home'), formats:['es'], fileName:()=>'studio-home.js', cssFileName:'studio-home'},
    }});
    result = {};
  } else if (request.operation === 'standard') {
    result = await buildStandardProject({ ...request.options, define, hostEntries: {
      ...Object.fromEntries(['studio','frame','execution','export','preview'].map(name => [name, hostEntry(`standard/${name}`)])),
      view: hostEntry('publication-player'),
    } });
  } else if (request.operation === 'composition') {
    const { captureProbe, ...options } = request.options;
    result = await buildReactComposition({ ...options, define, hostEntries: {
      studio: hostEntry('composition-studio'),
      frame: hostEntry('composition-frame'),
      view: hostEntry('publication-player'),
      'view-frame': hostEntry('composition-view-frame'),
      execution: hostEntry('composition-execution'), export: hostEntry('composition-export'),
      ...(captureProbe ? { capture: fileURLToPath(new URL('../tests/fixtures/composition-capture.tsx', import.meta.url)) } : {}),
    } });
  } else throw new Error('Unknown build operation');
  response = { version: 1, result };
} catch (error) {
  response = { version: 1, error: describeBuildFailure(error, request?.options?.projectRoot) };
}
response.nodeVersion = process.version;
await new Promise((resolve, reject) => process.stdout.write(JSON.stringify(response) + '\n', error => error ? reject(error) : resolve()));
