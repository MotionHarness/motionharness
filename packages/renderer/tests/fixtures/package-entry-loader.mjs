import { writeSync } from "node:fs";
import { fileURLToPath } from "node:url";

const visited = new Set();

export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context);
  if (resolved.url.startsWith("node:")) return resolved;
  if (/\/(?:packages\/(?:mh-kit|editor|studio)|node_modules\/@mh\/(?:kit|editor|studio)|products\/(?:web|cli))\//.test(resolved.url))
    throw new Error(`Renderer imported a product or editor implementation: ${resolved.url}`);
  if (!visited.has(resolved.url)) {
    visited.add(resolved.url);
    writeSync(2, `RENDERER_IMPORT ${fileURLToPath(resolved.url)}\n`);
  }
  return resolved;
}
