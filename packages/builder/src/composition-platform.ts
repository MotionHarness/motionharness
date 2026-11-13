import { createRequire } from "node:module";
import {fileURLToPath} from "node:url";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { build } from "vite";
import { importPath } from './host-path.js';

/** One React/SDK module identity per host session, shared by every author build. */
export async function buildCompositionPlatform(options: { projectRoot: string; directory: string }): Promise<{ imports: Record<string, string> }> {
  const root = importPath(resolve(options.projectRoot)), require = createRequire(join(root, "package.json"));
  const modules = new Map<string, string>(), imports: Record<string, string> = {};
  for (const [specifier, name] of Object.entries({ react: "react", "react/jsx-runtime": "jsx", "react/jsx-dev-runtime": "jsx-dev", "react-dom": "dom", "react-dom/client": "client" })) {
    const path = importPath(require.resolve(specifier)), keys = Object.keys(require(specifier)).filter(key => /^[$A-Z_a-z][$\w]*$/.test(key) && key !== "default");
    modules.set(name, `import implementation from ${JSON.stringify(path)}; export default implementation; export const { ${keys.join(", ")} } = implementation;`);
    imports[specifier] = `/platform/${name}.js`;
  }
  modules.set('audio-tools',`export * from ${JSON.stringify(importPath(fileURLToPath(import.meta.resolve('@motionharness/core/composition-audio-media'))))};`);
  const sdk = join(root, "node_modules/@motionharness/sdk");
  const manifest = JSON.parse(await readFile(join(sdk, "package.json"), "utf8"));
  // Optional authoring renderers must not make a plain 2D project install 3D
  // dependencies. When available, publish the same R3F/Three module identities
  // to both the SDK adapter and authored components.
  const optionalEntries = manifest.mhOptionalEntries ?? {};
  const optionalModules = new Set<string>();
  let index = 0;
  for (const [subpath, entry] of Object.entries(manifest.exports) as [string, { import?: string }][]) {
    if (!entry.import) continue;
    const peers:string[] = optionalEntries[subpath] ?? [];
    if (peers.some(peer=>{try{require.resolve(peer);return false;}catch{return true;}})) continue;
    peers.forEach(peer=>optionalModules.add(peer));
    const path = resolve(sdk, entry.import);
    if (!path.startsWith(resolve(sdk) + sep)) throw new Error("SDK runtime export escapes its package");
    const name = `sdk-${index++}`;
    modules.set(name, `export * from ${JSON.stringify(importPath(path))};`);
    imports[subpath === "." ? manifest.name : manifest.name + subpath.slice(1)] = `/platform/${name}.js`;
  }
  for(const specifier of optionalModules){
    const name=`optional-${index++}`;
    modules.set(name,`export * from ${JSON.stringify(specifier)};`);
    imports[specifier]=`/platform/${name}.js`;
  }
  if (!imports["@motionharness/sdk"]) throw new Error("The installed SDK has no React authoring runtime");
  await build({ configFile: false, root, logLevel: "error", resolve: { dedupe: ["react", "react-dom", "@motionharness/sdk", ...optionalModules] },
    plugins: [{ name: "mh-platform", resolveId(id) { return id.startsWith("mh-platform:") ? "\0" + id : undefined; }, load(id) { return id.startsWith("\0mh-platform:") ? modules.get(id.slice("\0mh-platform:".length)) : undefined; } }],
    build: { outDir: importPath(options.directory), emptyOutDir: true, minify: false,
      rollupOptions: { preserveEntrySignatures: "strict", input: Object.fromEntries([...modules.keys()].map(name => [name, `mh-platform:${name}`])), output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js" } } },
  });
  return { imports };
}
