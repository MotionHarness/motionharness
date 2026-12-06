import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve, relative, join, basename } from "node:path";
import type { AssetReference } from "@motionharness/sdk";
import { identifyCompositionAsset } from "@motionharness/core/composition-assets";
import { build } from "vite";
import ts from "typescript";
import { compositionDiagnostics } from "./diagnostics.js";
import { importPath } from './host-path.js';

export interface ReactCompositionBuild {
  buildId: string;
  directory: string;
  styles: string[];
  /** Entry-owned host CSS (e.g. Studio chrome), kept separate from author composition styles. */
  hostStyles?: Record<string, string[]>;
  assets: { reference: AssetReference; file: string; mime: string }[];
}
/** A module a prebuilt host imports from the template build by URL, emitted as entry `entry`. */
export interface ExposedModule {
  specifier: string;
  entry: string;
  /** CommonJS modules are exposed as `default` (`module.exports`); ES modules with every export. */
  format: "commonjs" | "module";
  /** Bindings the host imports; `*` takes the whole namespace. */
  bindings: readonly string[];
}
/** Host entries whose values are prebuilt module paths relative to the output root. */
export const prebuiltHostPrefix = "mh-prebuilt-host:";
export function prebuiltHostImport(entry: string, path: string): string {
  const depth = entry.split("/").length - 1;
  return prebuiltHostPrefix + (depth ? "../".repeat(depth) : "./") + path;
}
/** Normal TSX compilation. The returned discovery module must be evaluated in a
 * controlled browser before the host accepts its contract or initializes data. */
export async function buildReactComposition(options: {
  projectRoot: string; entry: string; directory: string; hostEntries: Record<string, string>; externalRuntime?: string[]; performance?: boolean;
  /** Build-time constants provided by the host product. */
  define?: Record<string, string>;
  /** `hostEntries` values are prebuilt modules (paths relative to the output root), imported and never bundled. */
  prebuiltHosts?: boolean;
  /** Template modules the prebuilt hosts import; they must share identity with the author's code. */
  exposedModules?: readonly ExposedModule[];
}): Promise<ReactCompositionBuild> {
  const root = importPath(resolve(options.projectRoot));
  // Ship diagnostics for support; the Studio shortcut reveals them and sampling stays opt-in.
  const performanceEnabled = options.performance ?? true;
  const configPath = ts.findConfigFile(root, ts.sys.fileExists, "tsconfig.json");
  if (!configPath) throw new Error("A React composition requires tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, { noEmit: true });
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  if (diagnostics.length) throw new Error(await compositionDiagnostics(program, diagnostics, root));
  const hash = createHash("sha256");
  hash.update(`mh-perf:${performanceEnabled}\n`);
  async function sourceDigest(directory: string) {
    for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (["node_modules", ".git", ".mh", ".tmp"].includes(item.name)) continue;
      const file = join(directory, item.name);
      if (item.isDirectory()) await sourceDigest(file);
      else if (item.isFile() && item.name !== "document.json") {
        const bytes = await readFile(file);
        hash.update(JSON.stringify([importPath(relative(root, file)), bytes.length])); hash.update(bytes);
      }
    }
  }
  await sourceDigest(root);
  const buildId = hash.digest("hex");
  const discovery = "\0mh:discovery";
  const assets = new Map<string, { reference: AssetReference; file: string; mime: string }>();
  const entries = Object.entries(options.hostEntries);
  for (const [name] of entries) if (!/^[a-z][a-z0-9-]*$/.test(name) || name === "discovery") throw new Error(`Invalid host entry: ${name}`);
  const exposed = options.exposedModules ?? [];
  for (const module of exposed) if (!/^imports\/[a-z0-9-]+$/.test(module.entry)) throw new Error(`Invalid exposed module entry: ${module.entry}`);
  const output = await build({
    define: {
      ...options.define,
      __MH_PERF__: JSON.stringify(performanceEnabled),
    },
    configFile: false, root, base: "./", logLevel: "error", worker: { format: 'es' },
    resolve: { dedupe: ["react", "react-dom", "@motionharness/sdk", "three", "@react-three/fiber"] },
    plugins: [{
      name: "mh-prebuilt-hosts", enforce: "pre",
      resolveId(id) { return id.startsWith(prebuiltHostPrefix) ? { id: id.slice(prebuiltHostPrefix.length), external: true } : undefined; },
    }, {
      name: "mh-original-imports", enforce: "pre",
      async load(id) {
        if (!/\.(png|jpe?g|webp|svg|gif|avif|woff2?|ttf|otf|mp4|webm|wav|mp3|m4a|aac)$/i.test(id)) return;
        const bytes = await readFile(id), metadata = identifyCompositionAsset(bytes);
        const hash = createHash("sha256").update(bytes).digest("hex");
        const reference: AssetReference = { $asset: hash, kind: metadata.kind, name: basename(id) };
        const file = `originals/${hash}`;
        if (!assets.has(hash)) this.emitFile({ type: "asset", fileName: file, source: bytes });
        assets.set(hash, { reference, file, mime: metadata.mime });
        return `export default Object.freeze(${JSON.stringify(reference)});`;
      },
    }, {
      name: "mh-composition-entry",
      resolveId(id) { return id === "mh:discovery" ? discovery : entries.some(([name]) => id === `mh:host:${name}`) || exposed.some(module => id === `mh:expose:${module.entry}`) ? `\0${id}` : undefined; },
      load(id) {
        const module = exposed.find(module => id === `\0mh:expose:${module.entry}`);
        if (module) {
          const specifier = JSON.stringify(module.specifier);
          return module.format === "commonjs" ? `export { default } from ${specifier};`
            : `export * from ${specifier};${module.bindings.includes("default") ? ` export { default } from ${specifier};` : ""}`;
        }
        if (id === discovery) return `import composition from ${JSON.stringify(importPath(resolve(root, options.entry)))};
import { discoverComposition } from '@motionharness/sdk';
export { composition }; export const schema = discoverComposition(composition);
export const buildId = ${JSON.stringify(buildId)};`;
        const host = entries.find(([name]) => id === `\0mh:host:${name}`);
        if (host) return `import { composition, schema, buildId } from 'mh:discovery';
import { mountCompositionHost } from ${JSON.stringify(options.prebuiltHosts ? prebuiltHostImport(host[0], host[1]) : resolve(host[1]))};
globalThis.__mhMount = Promise.resolve().then(() => mountCompositionHost({ composition, schema, buildId }));
globalThis.__mhMount.catch(() => {});`;
      },
    }],
    build: {
      outDir: importPath(options.directory), emptyOutDir: true, minify: false, target: "es2022",
      rollupOptions: { preserveEntrySignatures: "strict", external: options.externalRuntime, input: { discovery: "mh:discovery", ...Object.fromEntries(entries.map(([name]) => [name, `mh:host:${name}`])), ...Object.fromEntries(exposed.map(module => [module.entry, `mh:expose:${module.entry}`])) },
        output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js", assetFileNames: "assets/[name]-[hash][extname]" } },
    },
  });
  // A missing ES export would only fail when the browser links the host; name it at build time.
  const chunks = (Array.isArray(output) ? output : [output]).flatMap(result => "output" in result ? result.output : []);
  for (const module of exposed) {
    const chunk = chunks.find(item => item.type === "chunk" && item.fileName === `${module.entry}.js`);
    if (!chunk || chunk.type !== "chunk") throw new Error(`Missing exposed module ${module.entry}`);
    const required = module.format === "commonjs" ? ["default"] : module.bindings.filter(name => name !== "*");
    const missing = required.filter(name => !chunk.exports.includes(name));
    if (missing.length) throw new Error(`The project's ${module.specifier} does not export ${missing.join(", ")}, which the MotionHarness hosts need. Update ${module.specifier} to the version this toolchain supports.`);
  }
  const allStyles: string[] = [];
  async function collectStyles(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await collectStyles(path);
      else if (entry.name.endsWith(".css")) allStyles.push(relative(options.directory, path).replaceAll("\\", "/"));
    }
  }
  await collectStyles(options.directory);
  const chunkMap = new Map(chunks.filter((item): item is Extract<typeof item, { type: "chunk" }> => item.type === "chunk").map(chunk => [chunk.fileName, chunk]));
  const reachableCss = (entryFile: string): Set<string> => {
    const visited = new Set<string>(), css = new Set<string>(), queue = [entryFile];
    while (queue.length) {
      const file = queue.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      const chunk = chunkMap.get(file);
      if (!chunk) continue;
      const metadata = (chunk as { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata;
      if (metadata?.importedCss) for (const style of metadata.importedCss) css.add(style.replaceAll("\\", "/"));
      for (const next of [...chunk.imports, ...chunk.dynamicImports]) queue.push(next);
    }
    return css;
  };
  const authorCss = reachableCss("discovery.js");
  const hostStyles: Record<string, string[]> = {};
  const hostOnlyCss = new Set<string>();
  for (const [name] of entries) {
    const exclusive = [...reachableCss(`${name}.js`)].filter(style => !authorCss.has(style)).sort();
    if (exclusive.length) {
      hostStyles[name] = exclusive;
      for (const style of exclusive) hostOnlyCss.add(style);
    }
  }
  const styles = allStyles.filter(style => !hostOnlyCss.has(style)).sort();
  return { buildId, directory: options.directory, styles, ...(Object.keys(hostStyles).length ? { hostStyles } : {}), assets: [...assets.values()] };
}
