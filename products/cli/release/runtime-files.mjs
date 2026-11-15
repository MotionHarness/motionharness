// The JavaScript entry points and helpers shipped with the Rust host. Host algorithms,
// HTTP servers, CDP clients and legacy CLI dispatch are deliberately excluded.
export const runtimeFiles = new Map([
  ['build-tool.mjs', 'build-tool.mjs'],
  ['sdk-reference.mjs', 'sdk-reference.mjs'],
  ['browser-assets.mjs', 'browser-assets.mjs'],
  ['composition-studio.tsx', 'composition-studio.js'],
  ['studio-home.tsx', 'studio-home.js'],
  ['studio-home-client.ts', 'studio-home-client.js'],
  ['studio-community-client.ts', 'studio-community-client.js'],
  ['studio-home-publish.tsx', 'studio-home-publish.js'],
  ['studio-home.css', 'studio-home.css'],
  ['project-home-actions.tsx', 'project-home-actions.js'],
  ['project-recovery.ts', 'project-recovery.js'],
  ['software-update.tsx', 'software-update.js'],
  ['bridge-export.tsx', 'bridge-export.js'],
  ['composition-execution.tsx', 'composition-execution.js'],
  ['composition-export.tsx', 'composition-export.js'],
  ['composition-frame.tsx', 'composition-frame.js'],
  ['export-surface.tsx', 'export-surface.js'],
  ['export-runner.ts', 'export-runner.js'],
  ['standard/frame.ts', 'standard/frame.js'],
  ['standard/execution.ts', 'standard/execution.js'],
  ['standard/studio.ts', 'standard/studio.js'],
  ['standard/export.ts', 'standard/export.js'],
  ['standard/preview.ts', 'standard/preview.js'],

]);
export const allowedRuntimeFiles = new Set([...runtimeFiles.values(), 'sdk-candidate.tgz']);
