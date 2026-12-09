export const runtimeFiles = new Map([
  ['sdk-reference.mjs', 'sdk-reference.mjs'],
]);
export const allowedRuntimeFiles = new Set([...runtimeFiles.values(), 'sdk-candidate.tgz']);
